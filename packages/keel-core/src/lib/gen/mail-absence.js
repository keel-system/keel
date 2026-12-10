// La ventana de `assertNoMailTo` en los cuatro arneses. Aparte de mail-probes.js porque necesita los recurrentes del
// cronómetro (timer-plan.js), y mail-probes.js lo importa el catálogo de infraestructura: importarlo de ahí cerraba un
// ciclo de módulos.

import { MAIL_AWAIT, mailAwaitSeconds } from './mail-probes.js';
import { timerSchedules } from './timer-plan.js';

/**
 * La ventana con la que el arnés afirma que NO salió un correo (`assertNoMailTo`). Sin cronómetro es el techo de
 * `mailAwaitSeconds`: si lo empuja un barrido, una ventana menor que su periodo saldría verde también cuando el correo
 * acaba saliendo. Con cronómetro y un arnés que sabe adelantar sus recurrentes (`firesTimer`, lo decide cada
 * generador), el helper ADELANTA antes los barridos del servicio (`kinds`) —es lo mismo que si su cron tocara ahora,
 * que puede pasar en cualquier momento— y basta la ventana corta, la de un envío sin barrido: si el correo tuviera que
 * salir, sale en ese tick (en dos rondas, por si son dos barridos encadenados). Medido en el control de mailer-guard-mongo (2026-12-10): con el techo, cada `assertNoMailTo`
 * dormía 75 s, también tras un 409 que no crea ningún envío.
 */
/**
 * Cada cuántos segundos adelanta los barridos `awaitMailTo` mientras espera la LLEGADA de un correo (los mismos `kinds`
 * que `mailAbsence`). Sin adelantarlos, esperaba al cron: FL-NTF-001-B tardaba 47 s en keel-dotnet frente a 10-13 en los
 * demás (control de mailer-guard-mongo, 2026-12-10). El techo de la espera no cambia: si el correo no llega, se ve igual.
 */
export const MAIL_ARRIVAL_ADVANCE_SECONDS = 5;

export function mailAbsence(model, { firesTimer = false } = {}) {
  const wait = mailAwaitSeconds(model);
  const kinds = wait.period != null && firesTimer ? timerSchedules(model).map((schedule) => schedule.kind) : [];
  // Dos rondas, a mitad de la ventana: un correo que pide dos barridos encadenados (uno encola, otro envía) también sale.
  return Object.freeze({ kinds, rounds: kinds.length > 0 ? 2 : 0, seconds: kinds.length > 0 ? MAIL_AWAIT.floorSeconds : wait.seconds });
}
