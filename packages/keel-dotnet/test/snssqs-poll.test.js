// G84 (sonda stock-reservation, 2026-12-09): el bucle de sondeo de SQS solo reintentaba cuatro tipos de excepción del
// SDK; una IOException cruda del socket tras el corte de LocalStack escapaba del filtro y la tarea del consumidor de
// StockCountAdjusted moría sin log (FL-CNT-001 y -B en rojo en la primera puntuación). El bucle reintenta cualquier
// fallo mientras no se pida parar, como el consumo de Kafka del mismo generador y los sondeos de keel-nest y keel-go.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { loadService } from '@keel-system/keel-core';
import { planService } from '../src/scaffold/index.js';
import { FIXTURES_DIR } from './helpers/workspace.js';

const fileOf = (fixture, broker, suffix) => {
  const { manifest, layers } = loadService(path.join(FIXTURES_DIR, fixture));
  const { files } = planService({ manifest, layers, workspace: FIXTURES_DIR, stack: { database: 'postgresql', broker } });
  return files.find((file) => file.path.endsWith(suffix)).content;
};

/** El cuerpo del método `Poll` del consumidor de SQS: desde su firma hasta el siguiente método. */
function pollLoop(source) {
  const start = source.search(/private async Task Poll\(/);
  assert.ok(start > 0, 'SnsSqsConnection ya no tiene el método Poll que esta prueba recorta');
  const end = source.indexOf('\n    /// ', start);
  return source.slice(start, end > start ? end : undefined);
}

test('el sondeo de SQS reintenta cualquier fallo mientras no se pida parar, no solo los del SDK', () => {
  const loop = pollLoop(fileOf('stock-reservation', 'snssqs', 'SnsSqs/SnsSqsConnection.cs'));
  assert.match(loop, /catch \(Exception error\) when \(!stopping\.IsCancellationRequested\)/, 'el catch de reconexión no es el amplio');
  assert.doesNotMatch(loop, /catch \(Exception error\) when \(error is /, 'el catch de reconexión filtra por tipo: una IOException mataría al consumidor');
});

test('el consumo de Kafka del mismo generador ya lo hacía así (la forma de referencia)', () => {
  const kafka = fileOf('stock-reservation', 'kafka', 'Kafka/KafkaConnection.cs');
  assert.match(kafka, /catch \(Exception error\) when \(!stopping\.IsCancellationRequested\)/);
});
