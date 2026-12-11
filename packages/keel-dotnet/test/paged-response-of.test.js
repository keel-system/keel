// La respuesta paginada desde la página del dominio (control de lot-registry, 2026-12-10): la fábrica de PagedResponse
// y la nota del handler de un listado, como PagedResponse.from de keel-spring y NewPagedResponse de keel-go.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadService } from '@keel-system/keel-core';
import { planService } from '../src/scaffold/index.js';

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'fixtures', 'designs');

test('con repositorios, PagedResponse trae su fábrica sobre Page<T> y el handler de un listado la cita', () => {
  const { manifest, layers } = loadService(path.join(FIXTURES, 'product-catalog'));
  const { files } = planService({ manifest, layers, workspace: FIXTURES, acceptUnready: true });
  const paged = files.find((file) => file.path.endsWith('PagedResponse.cs'));
  assert.ok(paged, 'product-catalog pagina: tenía que salir PagedResponse');
  assert.match(paged.content, /public static PagedResponse<T> Of<TSource>\(Page<TSource> page, Func<TSource, T> convert\)/);
  assert.match(paged.content, /^using [\w.]+\.Domain\.Repository;$/m, 'Page<T> vive en el dominio');
  const handler = files.find((file) => file.path.endsWith('ListProductsQueryHandler.cs'));
  assert.ok(handler, 'product-catalog tiene listProducts');
  assert.match(handler.content, /Respuesta: `PagedResponse<\w+>\.Of\(página, <conversión>\)`/);
});
