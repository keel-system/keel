// Qué hace el handler de un barrido con un fallo al guardar una fila RESCATADA (G69, corrida job-dispatch-cycles del
// 2026-12-08).
//
// La nota decía «un fallo en una fila NO corta el lote: cada save va en su try, y un conflicto de versión es la carrera
// con quien saca la fila del estado a la vez: sigue con la siguiente», sin decir cómo se llama esa carrera en el lenguaje
// del proyecto ni qué hacer con los demás fallos. Los cuatro agentes del lote lo resolvieron distinto: spring capturaba
// RuntimeException entera (en keel-spring la carrera ni siquiera llegaba como error del dominio), nest todo con un warn,
// dotnet todo sin log y go cortaba el lote ante cualquier otro error. Una caída de la base en el rescate dejaba la fila
// arrendada otro plazo sin rastro.
//
// Lo NEUTRAL: el code de la carrera (el que el diseño declare o el canónico) y la regla. Cada generador pone cómo se
// reconoce ese error en su lenguaje y con qué se registra un fallo desde un handler.
import { FRAMEWORK_ERRORS } from '../framework-errors.js';
import { declaredConcurrencyError } from './constraint-errors.js';

/** El error con que llega al handler la carrera del rescate: el que declara el diseño, o el canónico. */
export function rescueConflict(model) {
  const declared = declaredConcurrencyError(model);
  return { declared, code: declared?.code ?? FRAMEWORK_ERRORS.concurrency.code };
}

/**
 * La regla del rescate ante un fallo al guardar una fila, con `conflict` (cómo se reconoce la carrera en el lenguaje del
 * generador) y `logWith` (con qué se registra desde un handler).
 */
export function rescueFailureNote({ code, conflict, logWith }) {
  return (
    'Un fallo en una fila NO corta el lote: cada fila se transiciona y se guarda por separado. ' +
    `La carrera con quien saca la fila del estado a la vez es el conflicto de versión, el error ${code} (${conflict}): ` +
    'la ganó el otro, así que sigue con la siguiente sin registrarlo como fallo. ' +
    `Cualquier OTRO fallo (la base caída, una invariante rota) tampoco corta el lote, pero se REGISTRA con el id de la fila (${logWith}) ` +
    'antes de seguir: tragárselo deja la fila arrendada otro plazo sin rastro, y cortar el lote deja sin rescatar las demás. ' +
    'No captures el tipo base de todos los errores como si fuera la carrera.'
  );
}

/** Lo que la nota de cada generador tiene que decir siempre: la prueba de paridad lo busca en los cuatro. */
export const RESCUE_FAILURE_MARKERS = ['Un fallo en una fila NO corta el lote', 'se REGISTRA con el id de la fila', 'No captures el tipo base'];
