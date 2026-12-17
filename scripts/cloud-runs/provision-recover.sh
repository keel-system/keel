#!/usr/bin/env bash
# Prepara y lanza UNA recuperación de keel-recover dentro de un sandbox de la nube, sin nadie delante: el legacy del
# banco, /keel-recover-run con el piloto automático, la generación y la paridad. Lo sube y lo ejecuta
# scripts/cloud-runs/recover-runs.js; no está pensado para lanzarlo a mano. Plan: PLAN-KEEL-RECOVER-FASE2.md, R4.
#
#   bash provision-recover.sh <legacy-id> [--model <id>] [--setup-only]
#
# Espera en ~/workspace, subidos por recover-runs.js:
#   keel-system.bundle    keel-system en el commit del host (git bundle de HEAD)
#   legacy.json           la entrada del legacy en docs/recover-bench/legacys.yaml (repo, commit, subdir, service, tech)
#   provision-sandbox.sh  solo para instalar la toolchain si el sandbox no nace de la plantilla `full`
#
# La medida es ciega: el agente no ve las hojas de respuestas ni nada del banco. De keel-system solo quedan los paquetes
# sin sus pruebas (se borran .git, docs/, fixtures/, los planes y los test/ de cada paquete), porque ahí están los
# diseños recuperados de estos mismos legacys (fixtures/designs/conduit) y sus corridas.
#
# Deja en ~/workspace:
#   agent-<n>-<fase>.jsonl / .err   cada sesión de `claude -p` (stream-json), en orden
#   phases.log                      la fase de `keel-recover status` antes de cada pasada
#   status.json                     el último `keel-recover status --json`
#   agent.start / .end / .exit      inicio, fin y código del recorrido entero
#   resources.log                   memoria y carga por minuto
#   recover.log                     la salida de este script
set -euo pipefail

LEGACY_ID="${1:?legacy-id}"
shift
MODEL="claude-sonnet-5-5"
SETUP_ONLY=0
while [ $# -gt 0 ]; do
  case "$1" in
    --model) MODEL="$2"; shift 2 ;;
    --setup-only) SETUP_ONLY=1; shift ;;
    *) echo "argumento desconocido: $1" >&2; exit 2 ;;
  esac
done

WORKSPACE="$HOME/workspace"
cd "$WORKSPACE"
exec > >(tee -a "$WORKSPACE/recover.log") 2>&1
step() { echo; echo "== $(date -u +%H:%M:%S) $*"; }

field() { jq -r ".$1 // empty" legacy.json; }
REPO="$(field repo)"
COMMIT="$(field commit)"
SUBDIR="$(field subdir)"
SERVICE="$(field service)"
TECH="$(field tech)"
echo "legacy $LEGACY_ID: $REPO @ $COMMIT${SUBDIR:+ ($SUBDIR)} → servicio $SERVICE, generador ${TECH:-ninguno}"

step "toolchain"
if command -v node >/dev/null && command -v java >/dev/null && command -v dotnet >/dev/null && command -v go >/dev/null; then
  echo "ya instalada (plantilla full)"
else
  # provision-sandbox.sh borra su propio log y a sí mismo al terminar: por eso este script escribe en recover.log
  bash provision-sandbox.sh full --toolchain-only
fi

step "keel-system (sin lo que delataría al legacy)"
if [ ! -d keel-system ]; then
  git init -q keel-system
  git -C keel-system fetch -q ../keel-system.bundle HEAD
  git -C keel-system checkout -q FETCH_HEAD
  git -C keel-system log --oneline -1
  # Los comentarios del código de los generadores citan aún algún diseño del banco: es el residuo conocido, y R5 lo
  # mide con los canarios de la hoja.
  (cd keel-system && rm -rf .git docs fixtures completed_plans guides scripts ./*.md packages/*/test packages/*/scripts packages/*/README.md)
fi
(cd keel-system && npm ci --no-audit --no-fund >/dev/null \
  && sudo npm link --workspace packages/keel-core --workspace packages/keel-recover \
       ${TECH:+--workspace packages/keel-$TECH} >/dev/null)

step "el legacy, al commit fijado"
if [ ! -d legacy-src ]; then
  git clone -q "$REPO" legacy-src
  git -C legacy-src checkout -q "$COMMIT"
fi
git -C legacy-src log --oneline -1
LEGACY_PATH="$WORKSPACE/legacy-src"

step "workspace de diseño"
mkdir -p ws
cd ws
[ -f AGENTS.md ] || keel init
# un legacy en un subdirectorio de su repo (shop-api: backend/) toma el commit y la CI y el compose de la raíz (RG-1)
[ -d "legacy/$SERVICE" ] || keel-recover init "$LEGACY_PATH" --name "$SERVICE" ${SUBDIR:+--subdir "$SUBDIR"}
git init -q 2>/dev/null || true
git add -A && git -c user.name=keel -c user.email=keel@localhost commit -qm "init: $LEGACY_ID" 2>/dev/null || true

if [ "$SETUP_ONLY" = 1 ]; then
  step "solo preparación: el recorrido no se lanza"
  keel-recover status "legacy/$SERVICE"
  exit 0
fi

step "muestreo de recursos (cada 60 s en resources.log)"
setsid nohup bash -c 'while true; do
  echo "$(date -u +%FT%TZ) $(free -m | awk "/^Mem:/{print \$3}") $(cut -d" " -f1 /proc/loadavg)"
  sleep 60
done' > "$WORKSPACE/resources.log" 2>/dev/null < /dev/null & disown

# El recorrido: /keel-recover-run se relanza mientras avance; la generación la lanza este driver (un subagente no
# puede anidar el pipeline del generador), en el proyecto y en una sesión propia. Para cuando la fase es `done`, cuando
# una pasada de /keel-recover-run no la cambia (una parada que solo resuelve un humano) o al agotar las pasadas.
cat > "$WORKSPACE/drive.sh" <<'DRIVE'
#!/usr/bin/env bash
set -uo pipefail
W="$HOME/workspace"
cd "$W/ws"
export KEEL_RECOVER_AUTOPILOT=recommended KEEL_RECOVER_TECH="$TECH" CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS=0
run_claude() { # <n> <fase> <prompt> [dir]
  local out="$W/agent-$1-$2"
  (cd "${4:-$W/ws}" && claude -p "$3" --dangerously-skip-permissions --model "$MODEL" \
    --output-format stream-json --verbose < /dev/null > "$out.jsonl" 2> "$out.err")
  echo "$(date -u +%FT%TZ) pasada $1 ($2): salida $?" >> "$W/phases.log"
}
phase_now() { keel-recover status "legacy/$SERVICE" --json > "$W/status.json" 2>/dev/null; jq -r '.phase // "?"' "$W/status.json"; }
last=""
same=0
generated=0
# Sin humano delante, el pipeline del generador para ante un escenario en rojo o un `blocker` y pregunta qué hacer: no
# escribe design-gaps.yaml y la paridad no llega (medido en realworld-node 0816: 51/52 y dos pasadas en `generate`).
# La segunda pasada no lo relanza: lo cierra tal como está, con los rojos registrados, para que la paridad mida.
CLOSE_GENERATION='Corrida de medida sin humano delante: no hay a quién preguntar. Cierra la generación TAL COMO ESTÁ, sin arreglar nada más ni relanzar subagentes: escribe INFORME-GENERACION.md (la matriz de score-scenarios.sh, cada escenario en rojo y cada blocker con su causa) y design-gaps.yaml (cada blocker o rojo que sea del diseño o del generador, como hallazgo), deja el despliegue del README si falta, no hagas commit si queda un rojo, y termina.'
for n in 1 2 3 4 5 6 7 8 9 10 11 12; do
  phase="$(phase_now)"
  echo "$(date -u +%FT%TZ) pasada $n: fase $phase" >> "$W/phases.log"
  # Dos pasadas seguidas sin mover la fase: lo que queda lo resuelve un humano (o la generación no cierra).
  if [ "$phase" = "$last" ]; then same=$((same + 1)); else same=0; fi
  if [ "$same" -ge 2 ]; then echo "la fase $phase no avanzó en dos pasadas: parada" >> "$W/phases.log"; break; fi
  case "$phase" in
    done) break ;;
    build)
      if [ -z "$TECH" ]; then echo "sin generador asignado: para en build" >> "$W/phases.log"; break; fi ;;
    generate)
      project="$W/ws/services/$SERVICE-$TECH"
      case "$TECH" in
        nest) (cd "$project" && npm install --no-audit --no-fund >/dev/null 2>&1) ;;
        dotnet) (cd "$project" && dotnet restore >/dev/null 2>&1) ;;
      esac
      generated=$((generated + 1))
      if [ "$generated" -eq 1 ]; then run_claude "$n" generate "/keel-generate-$TECH" "$project"
      elif [ "$generated" -eq 2 ]; then run_claude "$n" generate-close "$CLOSE_GENERATION" "$project"
      else echo "la generación no cerró ni con la pasada de cierre: parada" >> "$W/phases.log"; break; fi
      last="$phase"
      same=0
      continue ;;
  esac
  run_claude "$n" recover "/keel-recover-run legacy/$SERVICE"
  last="$phase"
done
phase_now > /dev/null
DRIVE

step "recorrido: /keel-recover-run con piloto automático (${TECH:-sin generador})"
date -u +%FT%TZ > "$WORKSPACE/agent.start"
setsid nohup env TECH="$TECH" MODEL="$MODEL" SERVICE="$SERVICE" bash -c "bash '$WORKSPACE/drive.sh'; \
  echo \$? > '$WORKSPACE/agent.exit'; date -u +%FT%TZ > '$WORKSPACE/agent.end'" > "$WORKSPACE/drive.log" 2>&1 < /dev/null & disown
sleep 5
if pgrep -f "[d]rive.sh" > /dev/null; then echo "recorrido en marcha"; else echo "el recorrido no arrancó" >&2; cat "$WORKSPACE/drive.log" >&2; exit 1; fi
