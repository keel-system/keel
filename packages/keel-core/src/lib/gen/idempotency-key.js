// La clave de idempotencia OBLIGATORIA (G52, corridas room-bookings del inc. 7 del plan de robustez, 2026-12-06). Neutral: la
// comparten los cuatro generadores y OBL-IDEM-KEY-REQUIRED de crossrefs.js.
//
// Con `keySource: client-key` la clave viaja en una cabecera que el contrato HTTP no puede hacer obligatoria por sí solo, y el
// diseño decide qué pasa sin ella declarando un error que la exija (OBL-IDEM-KEY-REQUIRED). Los generadores no lo leían: la nota
// del handler decía «sin cabecera, ejecuta sin deduplicar, no rechaces» aunque la operación declarara el error, y el lote con
// clave (D15), que decide en el borde, procesaba el lote sin ella. Los cuatro agentes lo arreglaron a mano.

import { operationError } from './declared-errors.js';

/** Los `code` que dicen «falta la clave». */
export const KEY_REQUIRED_CODE = /(^|_)(IDEMPOTENCY_KEY_REQUIRED|KEY_REQUIRED|MISSING_IDEMPOTENCY_KEY)$/;

/** La idempotencia por cabecera de una operación (la suya o la de su lote), o null. */
export function clientKeyIdempotency(operation) {
  const idempotency = operation?.idempotency ?? operation?.batch?.idempotency ?? null;
  return idempotency?.keySource === 'client-key' ? idempotency : null;
}

/**
 * El error que exige la clave en ESTA operación (`{ code, http, when, exceptionClass, … }` de `operationError`), o null: sin
 * clave por cabecera o sin un error suyo que la exija. `operation.errors` son los `code` que declara la operación.
 */
export function keyRequiredError(model, operation) {
  if (!clientKeyIdempotency(operation)) return null;
  const code = (operation.errors ?? []).map((error) => (typeof error === 'string' ? error : error?.code)).find((candidate) => KEY_REQUIRED_CODE.test(candidate ?? ''));
  return code ? operationError(model, operation.name, code) : null;
}

/**
 * Lo que el handler de una operación NORMAL hace cuando la petición llega sin la clave (la mitad de su nota de idempotencia):
 * con el error declarado, rechazar con él ANTES de ningún efecto; sin él, ejecutar sin deduplicar. `name(error)` es cómo nombra
 * el generador su clase o su centinela. El lote no pasa por aquí: lo exige su borde, porque el handler ve un elemento y no el lote.
 */
export function missingKeyNote(model, operation, name) {
  const error = keyRequiredError(model, operation);
  return error
    ? `vacío = el cliente no mandó la cabecera, y el diseño la exige: rechaza con ${name(error)} (${error.code}, ${error.http}) antes de ningún efecto`
    : 'vacío = el cliente no mandó la cabecera: ejecuta sin deduplicar, no rechaces (el diseño no declara un error que la exija)';
}

/**
 * ¿Rechaza el BORDE de esta operación una petición sin la clave antes de leer nada de ella? El lote con clave que la exige (G52):
 * su handler ve un elemento, así que la exige el borde, antes de leer la ruta y el cuerpo. Una petición de prueba sin la cabecera
 * no llega a ningún otro desenlace, y por eso no sirve de sujeto de la prueba de la API (G57, corrida room-bookings-go).
 */
export function edgeRequiresKey(model, operation) {
  return Boolean(operation?.batch) && Boolean(keyRequiredError(model, operation));
}
