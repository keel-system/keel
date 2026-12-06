// G39 (corrida de control notifications-spring del plan de robustez, 2026-12-05): una query paginada de una raíz
// relacional que se queda SIN finder de build deja la búsqueda al agente, y su forma natural es una Specification. El
// repositorio JPA solo extendía `JpaSpecificationExecutor` con finders de build, así que el agente cambió la línea
// `extends` de un archivo de build. Sujeto: `mailer-agent-search` (keel-core/test/helpers/agent-search-designs.js), que
// compilan los cuatro; el javac lo pasa `compile-check mailer-agent-search`.

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { loadService } from '@keel-system/keel-core';
import { AGENT_SEARCH_DESIGNS } from '../../keel-core/test/helpers/agent-search-designs.js';
import { planService } from '../src/scaffold/index.js';
import { FIXTURES_DIR } from './helpers/workspace.js';

function jpaRepository(mutate) {
  const { manifest, layers } = loadService(path.join(FIXTURES_DIR, 'notification-mailer'));
  if (mutate) mutate(layers);
  const { files } = planService({ manifest, layers, workspace: FIXTURES_DIR, stack: { database: 'postgresql', broker: 'rabbitmq' }, acceptUnready: true });
  const file = files.find((candidate) => candidate.path.endsWith('/persistence/repositories/NotificationJpaRepository.java'));
  assert.ok(file, 'no se emitió NotificationJpaRepository.java');
  return file.content;
}

test('la raíz con una búsqueda sin finder de build extiende JpaSpecificationExecutor (G39)', () => {
  const [{ mutate }] = AGENT_SEARCH_DESIGNS;
  const repository = jpaRepository(mutate);
  assert.match(repository, /extends JpaRepository<NotificationJpa, UUID>, JpaSpecificationExecutor<NotificationJpa>/);
  assert.match(repository, /^import org\.springframework\.data\.jpa\.repository\.JpaSpecificationExecutor;$/m);
});

test('sin esa búsqueda, la raíz no gana JpaSpecificationExecutor (el control)', () => {
  assert.doesNotMatch(jpaRepository(null), /JpaSpecificationExecutor/);
});
