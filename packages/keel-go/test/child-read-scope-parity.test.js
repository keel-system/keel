// G55 del inc. 7 de PLAN-ROBUSTEZ-GENERADORES.md, en los cuatro generadores sobre los sujetos inbox-child-scoped[-mongo]
// (keel-core/test/helpers/child-read-scope-designs.js): la lectura acotada de una HIJA del agregado. Las cuatro notas
// mandaban a un `loadScoped` de la hija que no existe (no es raíz) y decían que el adaptador filtraba. Ahora la hija se carga
// por el puerto de su raíz con `findBy<Hija>Id` y la compara el handler (keel-core/src/lib/gen/read-scope.js).
//
// Aquí, sin red: la nota nombra el buscador de la raíz y la pregunta al scope, ningún generador cita un loadScoped de la
// hija, y el puerto de la raíz tiene el buscador también sin el plazo de G46 (que es quien lo traía). Lo COMPILAN las redes
// de tipos de los cuatro sobre los sujetos.

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { loadService } from '@keel-system/keel-core';
import { planService as planGo } from '../src/scaffold/index.js';
import { planService as planDotnet } from '../../keel-dotnet/src/scaffold/index.js';
import { planService as planNest } from '../../keel-nest/src/scaffold/index.js';
import { planService as planSpring } from '../../keel-spring/src/scaffold/index.js';
import { CHILD_READ_SCOPE_DESIGNS } from '../../keel-core/test/helpers/child-read-scope-designs.js';
import { FIXTURES_DIR } from './helpers/workspace.js';

// Por generador: el handler de la lectura, la llamada al buscador de la raíz, la pregunta al scope y el puerto de la raíz.
const GENERATORS = {
  'keel-go': {
    plan: planGo,
    handler: /get_verification_code_query_handler\.go$/,
    call: 'h.inboxRepository.FindByVerificationCodeID(ctx, query.VerificationCodeID)',
    admits: 'query.ReadScope.Admits(',
    port: /internal\/domain\/inbox_repository\.go$/,
    finder: 'FindByVerificationCodeID(ctx context.Context, verificationCodeID uuid.UUID) (*Inbox, bool, error)'
  },
  'keel-dotnet': {
    plan: planDotnet,
    handler: /GetVerificationCodeQueryHandler\.cs$/,
    call: 'inboxRepository.FindByVerificationCodeId(query.VerificationCodeId, cancellationToken)',
    admits: 'query.ReadScope.Admits(',
    port: /Repository\/IInboxRepository\.cs$/,
    finder: 'Task<Inbox?> FindByVerificationCodeId(Guid verificationCodeId'
  },
  'keel-nest': {
    plan: planNest,
    handler: /get-verification-code-query-handler\.ts$/,
    call: 'this.inboxRepository.findByVerificationCodeId(query.verificationCodeId)',
    admits: 'ReadScope.admits(query.readScope,',
    port: /domain\/repository\/inbox-repository\.ts$/,
    finder: 'abstract findByVerificationCodeId(verificationCodeId: string): Promise<Inbox | null>;'
  },
  'keel-spring': {
    plan: planSpring,
    handler: /GetVerificationCodeQueryHandler\.java$/,
    call: 'inboxRepository.findByVerificationCodeId(query.verificationCodeId())',
    admits: 'query.readScope().admits(',
    port: /domain\/repository\/InboxRepository\.java$/,
    finder: 'Optional<Inbox> findByVerificationCodeId(UUID verificationCodeId);'
  }
};

const flat = (text) => text.replace(/\s*(\/\/\/?|\*)\s*/g, ' ').replace(/\s+/g, ' ');
const text = (file) => (typeof file?.content === 'string' ? file.content : '');

function planOf(plan, design, extra = () => {}) {
  const service = loadService(path.join(FIXTURES_DIR, design.from));
  const layers = structuredClone(service.layers);
  design.mutate(layers);
  extra(layers);
  const document = layers.persistence?.default?.model === 'document';
  return plan({ manifest: service.manifest, layers, workspace: FIXTURES_DIR, stack: { database: document ? 'mongodb' : 'postgresql' }, acceptUnready: true }).files;
}

// Sin el plazo de la hija (G46), que ya traía el buscador: así solo lo pide la lectura acotada.
const withoutDeadline = (layers) => {
  delete layers.domain.entities.VerificationCode.lifecycle.deadlines;
};

for (const [generator, spec] of Object.entries(GENERATORS)) {
  for (const design of CHILD_READ_SCOPE_DESIGNS) {
    test(`${generator} (${design.name}): la lectura acotada de una hija carga la raíz por el id de la hija y la compara el handler (G55)`, () => {
      const files = planOf(spec.plan, design);
      const note = flat(text(files.find((file) => spec.handler.test(file.path))));
      assert.match(note, /Lectura acotada \(security\.ownership\.VerificationCode\.reads\) de una hija: VerificationCode no es raíz/, `${generator}: la nota no dice que es una hija`);
      assert.ok(note.includes(spec.call), `${generator}: la nota no nombra el buscador de la raíz (${spec.call})`);
      assert.ok(note.includes(spec.admits), `${generator}: la nota no dice cómo preguntar al scope`);
      assert.match(note, /responde NOT_CODE_HOLDER \(403\)/);
      assert.ok(!/[Ll]oad[Ss]coped/.test(note), `${generator}: la nota sigue mandando a un loadScoped de la hija`);
      assert.ok(!files.some((file) => /verification-?code-?repository|VerificationCodeRepository|verification_code_repository/i.test(file.path)), `${generator}: emite un puerto para la hija`);
    });
  }

  test(`${generator}: el puerto de la raíz busca por el id de la hija también sin el plazo de G46`, () => {
    const files = planOf(spec.plan, CHILD_READ_SCOPE_DESIGNS[0], withoutDeadline);
    const port = text(files.find((file) => spec.port.test(file.path)));
    assert.ok(port.includes(spec.finder), `${generator}: el puerto de Inbox no tiene ${spec.finder}`);
  });
}
