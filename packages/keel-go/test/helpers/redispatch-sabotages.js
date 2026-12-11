// Los sabotajes del helper que vuelve a despachar ante el conflicto de versión (G136, REDISPATCH_SABOTAGES de keel-core):
// cada uno rompe el Go emitido conservando que compile y nombra los subtests de TestRedispatchOnConflict que tienen que
// salir en rojo, y solo esos. Los ejecuta go-check sobre stock-reservation (REDISPATCH_SUBJECT).
import { REDISPATCH_SABOTAGES } from '@keel-system/keel-core/gen/race-notes';

export const REDISPATCH_SUBJECT = 'stock-reservation';
export const REDISPATCH_FILE = 'internal/infrastructure/messaging/redispatch.go';

const EDITS = {
  'rd-no-redispatch': ['attempt < DispatchAttempts && IsVersionConflict(err)', 'attempt < 1 && IsVersionConflict(err)'],
  'rd-any-error': ['attempt < DispatchAttempts && IsVersionConflict(err)', 'attempt < DispatchAttempts && err != nil']
};

export const REDISPATCH_GO_SABOTAGES = REDISPATCH_SABOTAGES.map((sabotage) => ({
  ...sabotage,
  find: EDITS[sabotage.id][0],
  replace: EDITS[sabotage.id][1],
  fails: sabotage.falls.map((id) => `TestRedispatchOnConflict/${id}`)
}));

/** El Go emitido con el sabotaje aplicado, o null si ya no se aplica. */
export function applyRedispatchSabotage(sabotage, text) {
  return text.includes(sabotage.find) ? text.replace(sabotage.find, sabotage.replace) : null;
}
