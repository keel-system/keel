// Las PALANCAS del arnés de flujos sobre la base y el relay de correo (G31, corrida notifications-dotnet, 2026-12-03):
// `stopDatabase`/`startDatabase` y `stopMailRelay`/`startMailRelay` en flow.ts, los mismos que el AbstractFlowIT de
// keel-spring y el FlowTest de keel-dotnet. Son la palanca de los escenarios de ALMACÉN INDISPONIBLE (un listener agota sus
// reintentos y el mensaje acaba en el descarte) y de RELAY CAÍDO (el envío falla sin respuesta: el error de entrega, no el
// rechazo, que es `relayRejectsRecipients`). Sin ellas el agente paraba los contenedores a mano.
//
// Se calcan de `stopStorage` (storage.js): parar no es caído y arrancar no es listo, así que cada una ESPERA al sondeo. El
// escenario que las llama las restaura en un `finally`; `restoreInfrastructure()` las levanta igualmente al empezar el
// flujo siguiente si un fallo lo impidió. Aquí no hay marca en memoria: Vitest puede aislar los módulos por archivo, así
// que la restauración PREGUNTA (¿contesta la base?, ¿contesta el buzón?) en vez de recordar.

import { databaseContainer, mailContainer } from '@keel-system/keel-core/gen/infra-catalog';
import { tsString } from './render.js';
import { usesRelational, usesDocument } from './persistence-entities.js';
import { usesMail } from './mail.js';

const HINT = tsString('¿Está la infraestructura arriba (bash infra/up.sh)?');

/** ¿Hay base de prueba que parar? (relacional con CLI o documental: la de los dos es `<servicio>-db`). */
export function usesDatabaseLever(model, { relationalProbe, documentProbe }) {
  return Boolean((usesRelational(model) && relationalProbe) || (usesDocument(model) && documentProbe));
}

/** ¿Hay relay de correo que parar? */
export function usesMailRelayLever(model) {
  return usesMail(model);
}

/** Lo que flow.ts importa del buzón para su sondeo, o ''. */
export function infraLeverImports(model) {
  return usesMailRelayLever(model) ? `\nimport { mailAnswers } from './mail.js';` : '';
}

/** La sección de flow.ts: las palancas y `restoreInfrastructure()`. Vacía sin base ni correo. */
export function infraLeverSection(model, probes) {
  const database = usesDatabaseLever(model, probes);
  const mail = usesMailRelayLever(model);
  if (!database && !mail) return '';
  const parts = [];
  if (database) {
    // El sondeo, por el MISMO camino que el resto del arnés (db o mongoEval): con la base parada el exec falla. En MongoDB
    // se espera además a que el replica set tenga primario: sin él, la primera escritura del servicio fallaría.
    const probe = usesRelational(model) ? "await db('SELECT 1');\n    return true;" : "return (await mongoEval('db.hello().isWritablePrimary')).trim() === 'true';";
    parts.push(`
const DATABASE_CONTAINER = ${tsString(databaseContainer(model.service.name))};
const DATABASE_READY_TIMEOUT_MS = 120_000;

/**
 * Detiene la base de prueba: la palanca de los escenarios de ALMACÉN INDISPONIBLE. Con ella parada, la escritura del
 * servicio falla por infraestructura —un listener agota sus reintentos y el mensaje acaba en el descarte, una operación
 * responde el error que el diseño declare—. Los datos sobreviven (el volumen no se toca) y el pool reconecta solo. Los
 * Then sobre el estado van después de \`startDatabase()\`, que el escenario llama en un \`finally\`.
 */
export async function stopDatabase(): Promise<void> {
  run(containerRuntime(), ['stop', DATABASE_CONTAINER], ${HINT});
  await awaitDatabase(false);
}

/** Levanta la base y ESPERA a que acepte sentencias: arrancado no es listo. */
export async function startDatabase(): Promise<void> {
  run(containerRuntime(), ['start', DATABASE_CONTAINER], ${HINT});
  await awaitDatabase(true);
}

async function awaitDatabase(up: boolean): Promise<void> {
  const until = Date.now() + DATABASE_READY_TIMEOUT_MS;
  while (Date.now() < until) {
    if ((await databaseAccepts()) === up) return;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(\`La base de prueba no \${up ? 'volvió a aceptar sentencias' : 'dejó de aceptarlas'} en \${DATABASE_READY_TIMEOUT_MS / 1000} s\`);
}

/** Sondeo de disponibilidad: aquí el fallo es la respuesta, no un error. */
async function databaseAccepts(): Promise<boolean> {
  try {
    ${probe}
  } catch {
    return false;
  }
}
`);
  }
  if (mail) {
    parts.push(`
const MAIL_RELAY_CONTAINER = ${tsString(mailContainer(model.service.name))};
const MAIL_RELAY_READY_TIMEOUT_MS = 60_000;

/**
 * Detiene el relay de correo: a partir de aquí el servicio no puede ni CONECTAR con él, así que un envío falla sin
 * respuesta del relay —el error de entrega, no el rechazo—. Para el rechazo está \`relayRejectsRecipients()\`, que deja
 * el relay en pie contestando que no. Con el relay parado tampoco responde el buzón: los Then sobre el correo van
 * después de \`startMailRelay()\`, que el escenario llama en un \`finally\`. Al volver, el buzón arranca VACÍO y con el
 * chaos apagado: lo que llegue después es lo que se envió después.
 */
export async function stopMailRelay(): Promise<void> {
  run(containerRuntime(), ['stop', MAIL_RELAY_CONTAINER], ${HINT});
  await awaitMailRelay(false);
}

/** Levanta el relay y ESPERA a que sirva: arrancado no es listo. */
export async function startMailRelay(): Promise<void> {
  run(containerRuntime(), ['start', MAIL_RELAY_CONTAINER], ${HINT});
  await awaitMailRelay(true);
}

async function awaitMailRelay(up: boolean): Promise<void> {
  const until = Date.now() + MAIL_RELAY_READY_TIMEOUT_MS;
  while (Date.now() < until) {
    if ((await mailAnswers()) === up) return;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(\`El relay de correo no \${up ? 'volvió a servir' : 'dejó de servir'} en \${MAIL_RELAY_READY_TIMEOUT_MS / 1000} s\`);
}
`);
  }
  const restores = [
    ...(database ? ['  if (!(await databaseAccepts())) await startDatabase();'] : []),
    ...(mail ? ['  if (!(await mailAnswers())) await startMailRelay();'] : [])
  ];
  parts.push(`
/**
 * Levanta lo que un escenario dejó parado sin llegar a su \`finally\`, y solo eso. Pregunta en vez de recordar: Vitest
 * puede aislar los módulos por archivo, y una marca en memoria no llegaría al flujo siguiente.
 */
async function restoreInfrastructure(): Promise<void> {
${restores.join('\n')}
}
`);
  return parts.join('');
}

/** La llamada del beforeAll de useFlow(), antes de arrancar el servidor (que necesita la base arriba), o ''. */
export function restoreInfrastructureCall(model, probes) {
  const levers = [...(usesDatabaseLever(model, probes) ? ['stopDatabase'] : []), ...(usesMailRelayLever(model) ? ['stopMailRelay'] : [])];
  return levers.length > 0
    ? `
      // Lo que un flujo anterior dejó parado (${levers.join(', ')}) sin llegar a su finally.
      await restoreInfrastructure();`
    : '';
}
