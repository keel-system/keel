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
  // El lote, la primera operación con ruta, como importRooms en room-bookings: así la prueba emitida de la API lo tendría
  // delante al elegir el sujeto del cuerpo malformado (G57, corrida room-bookings-go, 2026-12-07).
  const { importProducts, ...rest } = layers['use-cases'].operations;
  layers['use-cases'].operations = { importProducts, ...rest };
}

export const KEY_REQUIRED_DESIGNS = [{ name: 'catalog-key-required', from: 'product-catalog', mutate: requireKey }];
