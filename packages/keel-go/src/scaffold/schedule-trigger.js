// G53 del inc. 7 de PLAN-ROBUSTEZ-GENERADORES.md: el DISPARO MANUAL de un barrido en keel-go. La API no ve el cronómetro
// (frontera hexagonal de render.js), así que el endpoint lo pide por un puerto de dominio que implementa el TimerStore del
// almacén y llega por las Dependencies. Módulo hoja: lo importan timer.js, use-cases.js, server.js y endpoints.js, que se
// importan entre sí.

import { manualTriggers } from '@keel-system/keel-core/gen/timer-plan';

/** G53: el puerto del disparo manual de un barrido, en las Dependencies (la API no ve el cronómetro). */
export const SCHEDULE_TRIGGER = Object.freeze({ field: 'ScheduleTrigger', port: 'domain.ScheduleTrigger' });

/** ¿Tiene el diseño algún barrido con disparo manual (keel-core, `manualTriggers`)? */
export const usesManualTriggers = (model) => manualTriggers(model).length > 0;

export const SCHEDULE_TRIGGER_BODY = `
// ScheduleTrigger adelanta el tick de un barrido sobre el cronómetro: el disparo manual de una operación con schedule y
// endpoint (G53). Su recurrente vence ya y lo ejecuta UNA réplica; no toca una fila arrendada (corre una pasada, aquí o en
// otra réplica: no se arranca otra), aparcada ni ya vencida. Lo implementa el cronómetro del almacén.
type ScheduleTrigger interface {
	// Trigger dice si adelantó el tick (false: ya corría, estaba aparcado o ya vencía).
	Trigger(ctx context.Context, kind string) (bool, error)
}
`;
