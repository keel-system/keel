// `contendVersion(entidad, id, entrega)` del arnés de keel-nest (G136 de extremo a extremo): fuerza que la escritura de
// la entrega choque por versión. Lo neutral (el guion, la sonda NOWAIT, a qué raíces aplica, la CLI que entra como root
// en MySQL y los plazos) es de keel-core/gen/version-contention.js, el mismo de los otros tres arneses. Aquí solo la
// sesión: el guion viaja por stdin (`exec -i`), así que ni comillas ni `$keel$` pasan por un shell.

import { DATABASES } from '@keel-system/keel-core/gen/infra-catalog';
import {
  CONTENTION_ENGINES,
  CONTENTION_HELD_TIMEOUT_MS,
  CONTENTION_NOT_HELD,
  CONTENTION_WAIT_SECONDS,
  contentionCliArgv,
  contentionScript,
  contentionTargets,
  heldProbe
} from '@keel-system/keel-core/gen/version-contention';
import { tsString } from './render.js';

/** La sección de flow.ts; '' si el diseño no tiene una raíz versionada relacional que escriba una suscripción. */
export function contentionSection(model) {
  const engine = model.stack?.database;
  const entry = DATABASES[engine];
  const targets = contentionTargets(model);
  if (!entry?.cliQueryArgv || !entry.uuidLiteral || !CONTENTION_ENGINES.includes(engine) || targets.length === 0) return '';
  const dbName = model.service.name.replaceAll('-', '_');
  const arms = targets
    .map(
      (target) => `    case ${tsString(target.entity)}:
      return [${tsString(contentionScript(engine, target))}, ${tsString(heldProbe(engine, target))}];`
    )
    .join('\n');
  const known = targets.map((target) => target.entity).join(', ');
  return `
const CONTENTION_ARGV: readonly string[] = ${JSON.stringify(contentionCliArgv(engine, entry, dbName))};

function contentionScripts(entity: string): readonly [string, string] {
  switch (entity) {
${arms}
    default:
      throw new Error(\`No hay contención de versión para la entidad '\${entity}'. Las que la tienen: ${known}\`);
  }
}

/** ¿Tiene alguien la fila bloqueada? La sonda la pide con NOWAIT: si falla, está bloqueada. */
async function contentionHeld(script: string): Promise<boolean> {
  try {
    await runAsync(containerRuntime(), ['exec', '-i', DB_CONTAINER, ...CONTENTION_ARGV], '', script);
    return false;
  } catch {
    return true;
  }
}

/**
 * Fuerza que la escritura que hace \`delivery\` sobre la fila \`id\` de \`entity\` CHOQUE por versión con otra escritura: una
 * sesión aparte bloquea la fila, \`delivery\` entrega el mensaje (el listener lee la versión y se queda esperando en su
 * UPDATE), y cuando alguien espera la fila la sesión sube la versión y confirma. El listener se queda sin fila: es el
 * conflicto que su redespacho tiene que resolver. Vuelve cuando la sesión confirmó; lo que haga después el listener se
 * afirma con las esperas de siempre.
 *
 * Falla si nadie llega a esperar la fila en ${CONTENTION_WAIT_SECONDS} s: el mensaje no escribió esa fila (otra entidad, otro
 * id) y el escenario habría salido verde sin chocar.
 *
 *   await contendVersion('${targets[0].entity}', id, () => deliver…(…));
 *
 * Entidades con este helper en este diseño: ${known}.
 */
export async function contendVersion(entity: string, id: string, delivery: () => unknown): Promise<void> {
  if (!/^[0-9a-fA-F-]{36}$/.test(id)) throw new Error(\`No es un id: '\${id}'\`);
  const [script, held] = contentionScripts(entity);
  const literal = ${tsString(entry.uuidLiteral.prefix)} + id + ${tsString(entry.uuidLiteral.suffix)};
  let settled = false;
  const session = runAsync(containerRuntime(), ['exec', '-i', DB_CONTAINER, ...CONTENTION_ARGV], '', script.replaceAll(':entityId', literal).replaceAll(':waitSeconds', '${CONTENTION_WAIT_SECONDS}')).then(
    () => null,
    (error: unknown) => (error instanceof Error ? error : new Error(String(error)))
  );
  void session.then(() => (settled = true));
  const until = Date.now() + ${CONTENTION_HELD_TIMEOUT_MS};
  while (!(await contentionHeld(held.replaceAll(':entityId', literal)))) {
    if (settled || Date.now() > until) {
      const failure = await session;
      throw new Error(\`contendVersion: \${entity} \${id}: ${CONTENTION_NOT_HELD}\${failure ? \` — \${failure.message}\` : ''}\`);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  await delivery();
  const failure = await session;
  if (failure) throw new Error(\`contendVersion: \${entity} \${id}: \${failure.message}\`);
}
`;
}
