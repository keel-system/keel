#!/usr/bin/env bash
# Prepara y lanza UNA corrida de Keel dentro de un sandbox de la nube (Docker Sandboxes).
# Lo sube y lo ejecuta scripts/cloud-runs/cloud-runs.js; no está pensado para lanzarlo a mano.
#
#   bash provision-sandbox.sh <tech> <service> [--model <id>] [--setup-only]
#   bash provision-sandbox.sh <tech> --toolchain-only     (para guardar una plantilla: solo la toolchain)
#   bash provision-sandbox.sh full --toolchain-only [--warm-caches]
#        las cuatro toolchains, para la plantilla de las redes (nets.js); --warm-caches además calienta las cachés
#        (npm, Gradle, NuGet, módulos de Go, imágenes de la infra) con una pasada corta de cada red de tipos sobre
#        ~/workspace/keel-system.tgz, y luego borra el árbol y deja las cachés
#
# Lo ya instalado no se reinstala: en un sandbox creado desde una plantilla la toolchain se salta.
#
# Espera en ~/workspace, subidos por cloud-runs.js:
#   keel-system.bundle   los generadores, en el commit del host (git bundle de HEAD)
#   design.tgz           schema/, specs/<service>/ y docs/<service>/ del workspace de diseño
#   keel-stack.json      el stack de la corrida
#
# Deja en ~/workspace:
#   agent.jsonl / .err    lo que hace el agente (stream-json de `claude -p`)
#   agent.start / .end    inicio y fin en UTC; agent.exit, su código de salida
#   resources.log         una muestra por minuto: memoria usada (MB) y carga, para dimensionar
#   provision.log         la salida de este script
set -euo pipefail

TECH="${1:?tech: nest | spring | dotnet | go}"
shift
SERVICE=""
# Sonnet 5.5 por defecto (decisión del usuario, 2026-12-09), también si alguien llama a este script a mano: sin --model,
# `claude -p` usaría el modelo por defecto de la cuenta, que puede ser Opus. cloud-runs.js lo pasa siempre.
MODEL="claude-sonnet-5-5"
SETUP_ONLY=0
TOOLCHAIN_ONLY=0
WARM_CACHES=0
while [ $# -gt 0 ]; do
  case "$1" in
    --model) MODEL="$2"; shift 2 ;;
    --setup-only) SETUP_ONLY=1; shift ;;
    --toolchain-only) TOOLCHAIN_ONLY=1; shift ;;
    --warm-caches) WARM_CACHES=1; shift ;;
    -*) echo "argumento desconocido: $1" >&2; exit 2 ;;
    *) SERVICE="$1"; shift ;;
  esac
done
if [ "$TOOLCHAIN_ONLY" = 0 ] && [ -z "$SERVICE" ]; then
  echo "falta el servicio" >&2; exit 2
fi

WORKSPACE="$HOME/workspace"
cd "$WORKSPACE"
exec > >(tee -a "$WORKSPACE/provision.log") 2>&1
step() { echo; echo "== $(date -u +%H:%M:%S) $*"; }

# Versiones: las que fija cada generador (keel-nest NODE_VERSION, keel-spring JAVA_VERSION,
# keel-dotnet DOTNET_SDK_BAND con rollForward latestFeature, keel-go GO_TOOLCHAIN).
# cloud-runs.js las lee de aquí para nombrar las plantillas: cambiar una deja vieja la plantilla.
NODE_VERSION=v24.23.0
JAVA_MAJOR=25
DOTNET_CHANNEL=10.0
GO_VERSION=go1.27.4
PERSISTENT_ENV=/etc/sandbox-persistent.sh

step "git"
git config --global user.name keel
git config --global user.email keel@sandbox.local
git config --global init.defaultBranch main

# El Docker de la microVM: los scripts del proyecto lo eligen con esta variable. Como DEFAULT: el archivo lo carga
# CADA bash (BASH_ENV), y un `export CONTAINER_RUNTIME=docker` a secas pisaba el valor de quien lanza el bash (la
# prueba de init-keycloak.sh pone un stub de kcadm por esta variable: medido el 2026-12-08, 6 rojos falsos).
grep -q CONTAINER_RUNTIME "$PERSISTENT_ENV" 2>/dev/null \
  || echo 'export CONTAINER_RUNTIME="${CONTAINER_RUNTIME:-docker}"' | sudo tee -a "$PERSISTENT_ENV" >/dev/null
export CONTAINER_RUNTIME=docker

step "Node $NODE_VERSION (lo necesitan las CLIs de Keel en los cuatro)"
if ! node -v 2>/dev/null | grep -q "^${NODE_VERSION%%.*}"; then
  # .tar.gz y no .tar.xz: la imagen no trae xz.
  curl -fsSL "https://nodejs.org/dist/$NODE_VERSION/node-$NODE_VERSION-linux-x64.tar.gz" -o /tmp/node.tgz
  sudo tar -xzf /tmp/node.tgz -C /usr/local --strip-components=1
fi
node -v

install_java() {
  if ! java -version 2>&1 | grep -q "\"$JAVA_MAJOR"; then
    curl -fsSL "https://api.adoptium.net/v3/binary/latest/$JAVA_MAJOR/ga/linux/x64/jdk/hotspot/normal/eclipse" -o /tmp/jdk.tgz
    sudo mkdir -p /opt/jdk && sudo tar -xzf /tmp/jdk.tgz -C /opt/jdk --strip-components=1
    echo 'export JAVA_HOME=/opt/jdk; export PATH=$JAVA_HOME/bin:$PATH' | sudo tee -a "$PERSISTENT_ENV" >/dev/null
  fi
  export JAVA_HOME=/opt/jdk PATH=/opt/jdk/bin:$PATH
  # El sandbox inspecciona el HTTPS con su propia autoridad (PROXY_CA_CERT_B64). El sistema la
  # tiene; el JDK trae su propio almacén y sin ella Gradle falla con PKIX.
  if [ -n "${PROXY_CA_CERT_B64:-}" ] && ! keytool -list -cacerts -storepass changeit -alias sbx-proxy >/dev/null 2>&1; then
    echo "$PROXY_CA_CERT_B64" | base64 -d > /tmp/sbx-proxy-ca.pem
    sudo /opt/jdk/bin/keytool -importcert -noprompt -cacerts -storepass changeit -alias sbx-proxy -file /tmp/sbx-proxy-ca.pem >/dev/null
  fi
  java -version 2>&1 | head -1
}

install_dotnet() {
  # La imagen no trae ICU y .NET aborta sin ella. No se usa el modo invariante: cambiaría
  # la comparación y el formato de texto que miden las pruebas.
  if ! ls /usr/lib/x86_64-linux-gnu/libicuuc.so.* >/dev/null 2>&1; then
    sudo apt-get update -qq >/dev/null
    ICU_PACKAGE=$(apt-cache search --names-only '^libicu[0-9]+$' | awk '{print $1}' | sort -V | tail -1)
    sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "$ICU_PACKAGE" >/dev/null
  fi
  if ! command -v dotnet >/dev/null; then
    curl -fsSL https://dot.net/v1/dotnet-install.sh -o /tmp/dotnet-install.sh
    sudo bash /tmp/dotnet-install.sh --channel "$DOTNET_CHANNEL" --install-dir /opt/dotnet
    sudo ln -sf /opt/dotnet/dotnet /usr/local/bin/dotnet
    echo 'export DOTNET_ROOT=/opt/dotnet; export DOTNET_CLI_TELEMETRY_OPTOUT=1; export PATH=$PATH:$HOME/.dotnet/tools' \
      | sudo tee -a "$PERSISTENT_ENV" >/dev/null
  fi
  export DOTNET_ROOT=/opt/dotnet DOTNET_CLI_TELEMETRY_OPTOUT=1
  dotnet --version
}

install_go() {
  if ! go version 2>/dev/null | grep -q "$GO_VERSION"; then
    curl -fsSL "https://go.dev/dl/$GO_VERSION.linux-amd64.tar.gz" -o /tmp/go.tgz
    sudo rm -rf /usr/local/go && sudo tar -xzf /tmp/go.tgz -C /usr/local
    echo 'export PATH=/usr/local/go/bin:$HOME/go/bin:$PATH' | sudo tee -a "$PERSISTENT_ENV" >/dev/null
  fi
  export PATH=/usr/local/go/bin:$HOME/go/bin:$PATH
  go version
}

step "toolchain de keel-$TECH"
case "$TECH" in
  nest) ;;
  spring) install_java ;;
  dotnet) install_dotnet ;;
  go) install_go ;;
  full) install_java; install_dotnet; install_go ;;
  *) echo "tech desconocida: $TECH" >&2; exit 2 ;;
esac

# Las imágenes de Docker NO se precargan: el Docker del sandbox nace vacío aunque la plantilla se guardara con ellas
# (medido el 2026-12-08: `docker images` vacío en un sandbox nuevo desde la plantilla). Cada red descarga las suyas.
if [ "$WARM_CACHES" = 1 ]; then
  step "cachés calientes: árbol de keel-system"
  rm -rf keel-system && mkdir keel-system && tar -xzf keel-system.tgz -C keel-system
  (cd keel-system && npm ci --no-audit --no-fund >/dev/null)
  # Una pasada corta de cada red de tipos: descarga Gradle y sus dependencias, NuGet, los módulos y las
  # herramientas de Go y los paquetes de npm del proyecto Nest. Un fallo no impide guardar la plantilla: solo
  # deja esa caché más fría.
  warm() { step "cachés calientes: $*"; (cd keel-system && "$@") > /tmp/warm.log 2>&1 || { echo "AVISO: falló ($*), cola:"; tail -5 /tmp/warm.log; }; }
  warm node packages/keel-spring/scripts/compile-check.js
  warm node packages/keel-nest/scripts/ts-check.js --only=notification-mailer
  warm node packages/keel-dotnet/scripts/cs-check.js --fixtures --only=notification-mailer
  warm node packages/keel-go/scripts/go-check.js
  rm -rf keel-system keel-system.tgz /tmp/warm.log
  docker container prune -f >/dev/null 2>&1 || true
fi

if [ "$TOOLCHAIN_ONLY" = 1 ]; then
  step "limpieza antes de guardar la plantilla"
  # La plantilla copia el disco entero. ~/.claude/.credentials.json NO se borra: solo lleva
  # marcadores (26 caracteres) que el proxy del sandbox sustituye por el token real en cada
  # llamada, y un sandbox creado desde la plantilla no lo vuelve a escribir (medido: sin él,
  # Claude responde «Not logged in»). Ningún secreto real se escribe en disco.
  sudo rm -rf /tmp/node.tgz /tmp/jdk.tgz /tmp/go.tgz /tmp/dotnet-install.sh /tmp/sbx-proxy-ca.pem \
    /var/lib/apt/lists/* 2>/dev/null || true
  # La caché de npm se queda en la plantilla de las redes: es lo que vuelve rápido su `npm ci`.
  [ "$WARM_CACHES" = 1 ] || rm -rf "$HOME/.npm/_cacache"
  rm -f "$WORKSPACE/provision.log" "$WORKSPACE/$(basename "$0")"
  echo "toolchain lista"
  exit 0
fi

step "keel-system (generadores)"
if [ ! -d keel-system ]; then
  git init -q keel-system
  git -C keel-system fetch -q ../keel-system.bundle HEAD
  git -C keel-system checkout -q FETCH_HEAD
fi
git -C keel-system log --oneline -1
(cd keel-system && npm ci --no-audit --no-fund >/dev/null \
  && sudo npm link --workspace packages/keel-core --workspace "packages/keel-$TECH" >/dev/null)

step "diseño"
rm -rf design && mkdir -p design && tar -xzf design.tgz -C design
cd design
keel validate --ready "specs/$SERVICE"

step "build con el stack sembrado"
PROJECT="services/$SERVICE-$TECH"
mkdir -p "$PROJECT"
cp "$WORKSPACE/keel-stack.json" "$PROJECT/keel-stack.json"
"keel-$TECH" build "specs/$SERVICE"
cd "$PROJECT"
git init -q && git add -A && git commit -qm "build: keel-$TECH sobre $SERVICE (sandbox en la nube)"
echo "proyecto: $PWD ($(git rev-parse --short HEAD))"
if [ "$TECH" = nest ]; then npm install --no-audit --no-fund >/dev/null; fi

# El mongod embebido del perfil `test` de keel-spring documental: el proxy del sandbox corta fastdl.mongodb.org (y el
# binario que pide flapdoodle no arranca en Debian 13: va el de Debian 12, ver lib/embedded-mongo.js), así que
# cloud-runs.js lo sube y aquí se deja donde flapdoodle lo busca (lib/embedded-mongo.js). Sin él, contextLoads falla.
if [ -f "$WORKSPACE/embedmongo-archive.tgz" ] && [ -f "$WORKSPACE/embedmongo.path" ]; then
  step "mongod embebido de flapdoodle (precargado)"
  target="$HOME/.embedmongo/$(cat "$WORKSPACE/embedmongo.path")"
  mkdir -p "$(dirname "$target")"
  mv "$WORKSPACE/embedmongo-archive.tgz" "$target"
  echo "$target"
fi

if [ "$SETUP_ONLY" = 1 ]; then
  step "solo preparación: el agente no se lanza"
  exit 0
fi

step "muestreo de recursos (cada 60 s en resources.log)"
setsid nohup bash -c 'while true; do
  echo "$(date -u +%FT%TZ) $(free -m | awk "/^Mem:/{print \$3}") $(cut -d" " -f1 /proc/loadavg)"
  sleep 60
done' > "$WORKSPACE/resources.log" 2>/dev/null < /dev/null & disown

step "agente: /keel-generate-$TECH"
date -u +%FT%TZ > "$WORKSPACE/agent.start"
MODEL_ARGS=(--model "$MODEL")
# setsid + nohup: el agente sobrevive al cierre de la sesión de `sbx exec` que lo lanzó.
# CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS=0: si el orquestador cierra su turno con un subagente aún en segundo plano (el de
# calidad, esperando su informe), `claude -p` lo mataba a los 10 min y la corrida terminaba sin informe final ni
# generator-gaps.yaml (go y dotnet de notification-mailer-mongo, 2026-12-09). Así espera a que termine.
setsid nohup bash -c "CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS=0 claude -p '/keel-generate-$TECH' --dangerously-skip-permissions ${MODEL_ARGS[*]} \
    --output-format stream-json --verbose < /dev/null > '$WORKSPACE/agent.jsonl' 2> '$WORKSPACE/agent.err'; \
  echo \$? > '$WORKSPACE/agent.exit'; date -u +%FT%TZ > '$WORKSPACE/agent.end'" > /dev/null 2>&1 < /dev/null & disown
sleep 5
if pgrep -f "claude -p" > /dev/null; then
  echo "agente en marcha"
else
  echo "el agente no arrancó" >&2; cat "$WORKSPACE/agent.err" >&2; exit 1
fi
