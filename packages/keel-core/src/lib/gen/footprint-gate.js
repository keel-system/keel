// La puerta de la HUELLA: lo que build escribió COMPLETO no lo reescribe el agente sin decirlo.
//
// De G15 a G35, una clase entera de huecos del generador (la C del plan de robustez) salió igual: al
// agente le faltaba una pieza, la escribió él en un archivo que build había dejado completo —un
// módulo de build, una sonda del arnés, el emisor de correo— y lo contó en el informe como una
// «decisión propia» (G19, G34), o no lo contó. Solo se veía comparando a mano el árbol con lo que
// emite `planService`, fuera del repo y después de la corrida.
//
// La puerta lo hace dentro del pipeline. build deja dos archivos en `infra/`:
//   · `footprint.sha256`: la huella de cada archivo SELLADO, los que escribió sin un `TODO (agente)`
//     y que el generador no declara ampliables (`AGENT_EXTENSIBLE` de cada generador: el README, el
//     puerto de un repositorio y su adaptador, donde las convenciones mandan añadir);
//   · `check-footprint.sh`: compara esas huellas con el árbol y sale en ROJO con un archivo sellado
//     cambiado o borrado que no esté declarado en `generator-gaps.yaml`.
// El agente de calidad la ejecuta antes de cerrar: un hueco del generador o se declara o la puerta
// queda roja, y `check` del generador imprime lo declarado, como los `designGaps`.
//
// Lo AMPLIABLE no lo juzga la puerta (sin la versión de build no se sabe si solo se añadió); lo juzga
// la auditoría de la corrida (`corrida-metrics.js audit`, que regenera con `planService`).
//
// Las huellas se calculan sin los `\r`: un clon con autocrlf no puede poner la puerta en rojo.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';

/** La marca con la que build deja un hueco para el agente dentro de un archivo (los cuatro generadores). */
export const AGENT_HOLE = 'TODO (agente)';

export const FOOTPRINT_LIST = 'infra/footprint.sha256';
export const FOOTPRINT_SCRIPT = 'infra/check-footprint.sh';
export const GENERATOR_GAPS_FILE = 'generator-gaps.yaml';

/** Lo que todo generador declara ampliable: el README, donde la skill manda registrar las decisiones y el despliegue. */
export const COMMON_EXTENSIBLE = [{ pattern: /^README\.md$/, why: 'la skill manda registrar ahí las decisiones y la guía de despliegue' }];

/**
 * Cómo escribe `generator-gaps.yaml` el agente: lo citan la skill y el agente de calidad de los cuatro. Lo ata a
 * `readGeneratorGaps` `test/footprint-gate.test.js`.
 */
export const GENERATOR_GAPS_FORM =
  '`generator` (el de `keel-generated.json`) y `gaps`, una lista cuyas entradas llevan `file` (la ruta, tal como sale en ' +
  '`infra/footprint.sha256`), `missing` (qué le faltaba a lo que escribió build) y `change` (qué cambiaste), los tres obligatorios';

/** La huella de un texto tal como la compara `check-footprint.sh`: sha256 sin los `\r`. */
export function footprintDigest(text) {
  return crypto.createHash('sha256').update(Buffer.from(text.replace(/\r/g, ''), 'utf8')).digest('hex');
}

/** Si una ruta es ampliable para el generador: la regla que la cubre, o null. */
export function extensibleRule(relative, extensible) {
  return extensible.find((rule) => rule.pattern.test(relative)) ?? null;
}

/**
 * Los archivos sellados de un plan: los de texto sin `TODO (agente)`, ni ampliables, ni con una vista (los reescribe una
 * herramienta del flujo, como `go mod tidy`; su huella la lleva el manifiesto). Ordenados por ruta.
 */
export function sealedFiles(files, { extensible = [], views = null } = {}) {
  return files
    .filter((entry) => typeof entry.content === 'string')
    .map((entry) => ({ ...entry, path: entry.path.split(/[\\/]/).join('/') }))
    .filter((entry) => entry.path !== FOOTPRINT_LIST)
    .filter((entry) => !entry.content.includes(AGENT_HOLE))
    .filter((entry) => !extensibleRule(entry.path, [...COMMON_EXTENSIBLE, ...extensible]))
    .filter((entry) => !views?.[entry.path])
    .sort((a, b) => a.path.localeCompare(b.path));
}

/**
 * Las dos entradas de la puerta, para añadir AL FINAL de lo que emite `planService`: el script entra en la lista (es
 * sellado) y la lista no se lista a sí misma.
 */
export function footprintFiles(files, { extensible = [], views = null } = {}) {
  const script = { path: FOOTPRINT_SCRIPT, content: footprintScript(), executable: true };
  const sealed = sealedFiles([...files, script], { extensible, views });
  const list =
    '# La huella de lo que build escribió COMPLETO: sin un hueco para el agente ni ampliable. La lee infra/check-footprint.sh.\n' +
    '# No la edites: un archivo de aquí que tuviste que cambiar se declara en generator-gaps.yaml.\n' +
    sealed.map((entry) => `${footprintDigest(entry.content)}  ${entry.path}\n`).join('');
  return [script, { path: FOOTPRINT_LIST, content: list }];
}

export function footprintScript() {
  return `#!/usr/bin/env bash
# La puerta de la HUELLA. Cada archivo de ${FOOTPRINT_LIST} lo escribió build COMPLETO (sin un hueco marcado
# y sin ser ampliable): si su huella ya no es la de build, alguien lo cambió. Eso solo es legítimo como hueco
# del GENERADOR, y entonces se declara en ${GENERATOR_GAPS_FILE} (generator, y por archivo file, missing y
# change) para que vuelva a quien mantiene el generador. Sin declarar, la puerta sale en ROJO.
#
#   0  ningún archivo sellado cambió, o todos los cambiados están declarados
#   1  hay un archivo sellado cambiado o borrado sin declarar
#   2  falta ${FOOTPRINT_LIST} (un proyecto anterior a la puerta: build lo regenera)
#
# Las huellas se calculan sin los \\r, como las calcula build: un clon con autocrlf no la pone en rojo.
set -uo pipefail
cd "$(dirname "$0")/.." || exit 2

LIST=${FOOTPRINT_LIST}
GAPS=${GENERATOR_GAPS_FILE}
if [ ! -f "$LIST" ]; then
  echo "check-footprint: no existe $LIST (lo escribe build)."
  exit 2
fi

if command -v sha256sum >/dev/null 2>&1; then
  SHA="sha256sum"
else
  SHA="shasum -a 256"
fi
digest_of() { tr -d '\\r' < "$1" | $SHA | cut -d' ' -f1; }

# Una sola pasada de sha256sum sobre todos los que existen (un fork por archivo tarda decenas de segundos en
# Git Bash); solo el que no casa con los bytes tal cual se vuelve a medir sin los \\r.
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
awk '!/^#/ && NF == 2 { print $2 }' "$LIST" | while read -r file; do
  if [ -f "$file" ]; then printf '%s\\n' "$file"; fi
done > "$work/present"
: > "$work/raw"
if [ -s "$work/present" ]; then
  # El '*' de modo binario que pone sha256sum en Windows no es parte de la ruta.
  if ! xargs $SHA < "$work/present" > "$work/raw.out"; then
    echo "check-footprint: no se pudieron calcular las huellas ($SHA)."
    exit 2
  fi
  sed -E 's/^([0-9a-f]{64}) [ *]/\\1 /' "$work/raw.out" > "$work/raw"
fi

# Por archivo listado: nada si casa tal cual; si no, «borrado» o «revisar» con la huella de build.
awk 'FILENAME == ARGV[1] { raw[$2] = $1; next }
     /^#/ || NF != 2 { next }
     { sealed++ }
     !($2 in raw) { print "borrado", $2, $1; next }
     raw[$2] != $1 { print "revisar", $2, $1 }
     END { print "total", sealed + 0, "-" > "/dev/stderr" }' "$work/raw" "$LIST" > "$work/suspects" 2> "$work/total"
sealed=$(awk '{ print $2 }' "$work/total")

declared=""
if [ -f "$GAPS" ]; then
  declared=$(sed -nE "s/^[[:space:]]*(-[[:space:]]+)?file:[[:space:]]*['\\"]?([^'\\"#]+[^'\\"#[:space:]])['\\"]?[[:space:]]*(#.*)?$/\\2/p" "$GAPS" || true)
fi
is_declared() { [ -n "$declared" ] && printf '%s\\n' "$declared" | grep -qxF -- "$1"; }

undeclared=0
declared_hits=0
while read -r state file digest; do
  if [ "$state" = "revisar" ]; then
    [ "$(digest_of "$file")" = "$digest" ] && continue
    state="cambiado"
  fi
  if is_declared "$file"; then
    declared_hits=$((declared_hits + 1))
    echo "  declarado   $state  $file"
  else
    undeclared=$((undeclared + 1))
    echo "  SIN DECLARAR $state  $file"
  fi
done < "$work/suspects"

if [ -n "$declared" ]; then
  while read -r file; do
    [ -z "$file" ] && continue
    if ! awk -v f="$file" '$2 == f { found = 1 } END { exit !found }' "$LIST"; then
      echo "  aviso: $GAPS declara $file, que no es un archivo sellado de build"
    fi
  done <<< "$declared"
fi

if [ "$undeclared" -gt 0 ]; then
  echo "RESULTADO: KO — $undeclared archivo(s) sellado(s) de build cambiado(s) sin declarar en $GAPS (de $sealed)."
  echo "  Cada uno es un hueco del GENERADOR o un cambio que sobra: declaralo (file, missing, change) o deshazlo."
  exit 1
fi
echo "RESULTADO: OK — $sealed archivos sellados; $declared_hits cambiado(s), declarado(s) en $GAPS."
exit 0
`;
}

/**
 * Los huecos del generador que declaró la última generación del proyecto `services/<servicio>-<projectSuffix>/`.
 * Tolerante como `readDesignGaps`: lo que aporta es contexto, y un YAML roto se dice y se sigue.
 */
export function readGeneratorGaps(workspace, manifest, projectSuffix) {
  const empty = { entries: [], generator: null, error: null };
  const service = manifest?.service?.name;
  if (!service) return empty;
  return readGeneratorGapsFile(path.join(workspace, 'services', `${service}-${projectSuffix}`));
}

/** Lo mismo, desde el directorio del proyecto. */
export function readGeneratorGapsFile(projectDir) {
  const empty = { entries: [], generator: null, error: null };
  const file = path.join(projectDir, GENERATOR_GAPS_FILE);
  if (!fs.existsSync(file)) return empty;
  let doc;
  try {
    doc = YAML.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    return { ...empty, error: `${GENERATOR_GAPS_FILE}: YAML inválido — ${error.message}` };
  }
  if (!doc || !Array.isArray(doc.gaps)) return empty;
  const incomplete = doc.gaps.filter((gap) => !gap?.file || !gap?.missing || !gap?.change);
  return {
    entries: doc.gaps,
    generator: doc.generator ?? null,
    error: incomplete.length > 0 ? `${GENERATOR_GAPS_FILE}: ${incomplete.length} entrada(s) sin file, missing o change` : null
  };
}

/**
 * Lo que la skill de cada generador dice en el informe de generación sobre `generator-gaps.yaml`: lo escribe quien pasa
 * la puerta de la huella (el agente de calidad), y el cierre lo cuenta sin convertirlo en una decisión del proyecto.
 */
export function generatorGapsReportNote(generatorName) {
  return (
    `Si la puerta de la huella (\`infra/check-footprint.sh\`) dejó \`${GENERATOR_GAPS_FILE}\`, cada entrada va también al ` +
    'informe como hueco del GENERADOR, con su archivo: nunca como una decisión de este proyecto. ' +
    `\`${generatorName} check\` lo imprime desde el workspace, junto a los \`designGaps\`.`
  );
}
