// Una operación PROGRAMADA (`schedule`) que declara `output`: ninguna fixture la tenía (las doce con `schedule` devuelven
// void). En keel-nest el disparador del reloj declaraba `Promise<void>` y devolvía el `dispatch`, que con salida es
// `Promise<Output>`: no compilaba (TS2322; corrida notifications-nest, 2026-12-04, G33). El resultado de un tick no lo
// lee nadie: el disparador lo descarta.

function withScheduledOutput(layers) {
  const operation = layers['use-cases'].operations.dispatchJobs;
  operation.output = {
    fields: {
      dispatched: { type: 'int', required: true, description: 'Trabajos despachados en esta pasada.' }
    }
  };
}

export const SCHEDULED_OUTPUT_DESIGNS = [{ name: 'jobs-scheduled-output', from: 'job-dispatch', mutate: withScheduledOutput }];
