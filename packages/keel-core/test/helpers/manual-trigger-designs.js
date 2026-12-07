// El DISPARO MANUAL de un barrido (G53, corridas room-bookings del inc. 7 del plan de robustez, 2026-12-06): una operación
// con `schedule` y además endpoint. Sobre el cronómetro, el endpoint adelanta el tick en vez de despachar la operación
// (keel-core/src/lib/gen/timer-plan.js, `manualTriggers`). Ninguna fixture declaraba las dos puertas a la vez. El sujeto es
// el barrido de job-dispatch con su endpoint, en las dos ramas de persistencia.

function exposeDispatch(layers) {
  // Un barrido interno no se expone: para tener endpoint deja de serlo, como syncCalendarEvents de room-bookings.
  delete layers['use-cases'].operations.dispatchJobs.internal;
  layers.api.endpoints.dispatchJobs = { method: 'POST', path: '/jobs/dispatch-runs', successStatus: 204 };
}

export const MANUAL_TRIGGER_DESIGNS = [
  { name: 'dispatch-manual-trigger', from: 'job-dispatch', mutate: exposeDispatch },
  { name: 'dispatch-manual-trigger-mongo', from: 'job-dispatch-mongo', mutate: exposeDispatch }
];
