// La clave de idempotencia OBLIGATORIA (G52, corridas room-bookings del inc. 7 del plan de robustez, 2026-12-06): el diseño
// declara IDEMPOTENCY_KEY_REQUIRED y los generadores no lo leían. El lote con clave (D15) procesaba el lote sin la cabecera y la
// nota del handler de una operación normal decía «no rechaces». Ninguna fixture declaraba el error. El sujeto es el lote con
// clave de product-catalog (importProducts, por elemento) con el error en el lote y en una operación normal (createProduct).

import { BATCH_KEY_DESIGNS } from './batch-designs.js';

const KEY_REQUIRED = { code: 'IDEMPOTENCY_KEY_REQUIRED', when: 'La petición no trae la cabecera Idempotency-Key.', http: 400 };

function requireKey(layers) {
  BATCH_KEY_DESIGNS.find((design) => design.name === 'catalog-batch-keyed').mutate(layers);
  for (const name of ['importProducts', 'createProduct']) {
    const operation = layers['use-cases'].operations[name];
    operation.errors = [...(operation.errors ?? []), { ...KEY_REQUIRED }];
  }
}

export const KEY_REQUIRED_DESIGNS = [{ name: 'catalog-key-required', from: 'product-catalog', mutate: requireKey }];
