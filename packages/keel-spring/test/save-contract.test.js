// El contrato del save() de una raíz cuando ABRE su propia transacción (src/scaffold/persistence-errors.js), que es lo
// que pasa en las operaciones despachadas sin transacción (los pagos). Corrida payment-spring (2026-11-28): el agente
// parcheó a mano los dos adaptadores porque
//   · el save asignaba la versión del dominio a la fila GESTIONADA recién leída, y Hibernate la ignora: una escritura
//     confirmada entre la lectura del handler y el guardado se pisaba sin conflicto;
//   · la violación de una clave natural le llegaba al handler como DataIntegrityViolationException de Spring.
//
// Aquí se afirma lo que build EMITE. Que el motor lo cumpla lo mide `claim-check` sobre payment-checkout (SC-1 a SC-6,
// src/lib/save-contract-probes.js), falsado con --sabotage=stale-version|raw-own-tx|translate-foreign-tx|raw-dispatch.
//
// Y el despacho (corrida payment-spring, 2026-11-30): una operación despachada sin transacción ambiente va en la que abre
// el mediator, su save no traduce (transacción ajena) y el conflicto salta en ese commit. El agente reescribió el
// CommandDispatcherAdapter para que PaymentOutcomeApplier recibiera el error del diseño; ahora lo traduce build.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpDir } from './helpers/tmp.js';
import { loadService } from '@keel-system/keel-core';
import { scaffoldService } from '../src/scaffold/index.js';
import { buildModel } from '../src/lib/model.js';
import { FIXTURES_DIR } from './helpers/workspace.js';
import { saveContractSubject, saveContractTestClass, SAVE_SABOTAGES } from '../src/lib/save-contract-probes.js';
import { PAYMENT_DOCUMENT_DESIGNS } from '../../keel-core/test/helpers/payment-designs.js';

function generate(fixture, { document = false, database = null } = {}) {
  const { manifest, layers, errors } = loadService(path.join(FIXTURES_DIR, fixture));
  assert.deepEqual(errors, []);
  if (document) PAYMENT_DOCUMENT_DESIGNS[0].mutate(layers, manifest);
  const workspace = tmpDir('keel-save-contract-');
  const stack = { database: database ?? (document ? 'mongodb' : 'postgresql'), ...(layers.payments ? { paymentGateway: 'stripe' } : {}) };
  scaffoldService({ manifest, layers, workspace, force: true, stack });
  const root = path.join(workspace, 'services', fs.readdirSync(path.join(workspace, 'services'))[0]);
  const all = fs.readdirSync(root, { recursive: true }).map((file) => file.split(path.sep).join('/'));
  const read = (suffix) => {
    const found = all.find((file) => file.endsWith(suffix));
    return found ? fs.readFileSync(path.join(root, found), 'utf8') : null;
  };
  return { read, manifest, layers, stack };
}

test('save relacional: traduce y compara la versión SOLO si abre su transacción', () => {
  const { read } = generate('payment-checkout');
  const adapter = read('/PaymentRepositoryImpl.java');
  // El método público decide y traduce; el guardado de siempre queda en store().
  assert.match(adapter, /boolean ownTransaction = PersistenceErrors\.opensItsTransaction\(\);\n\s+try \{\n\s+return store\(entity, ownTransaction\);\n\s+\} catch \(RuntimeException failure\) \{\n\s+throw ownTransaction \? PersistenceErrors\.asContractError\(failure\) : failure;/);
  assert.match(adapter, /private Payment store\(Payment entity, boolean ownTransaction\)/);
  // La versión leída contra la de la fila, antes de volcar el dominio sobre ella.
  assert.match(adapter, /if \(ownTransaction\) \{\n\s+PersistenceErrors\.expectVersion\(entity\.getLockVersion\(\), jpa\.getLockVersion\(\), PaymentJpa\.class, entity\.getId\(\)\);\n\s+\}\n\s+applyToJpa\(entity, jpa\);/);
  // La guarda del agregado sigue siendo lo primero del guardado (invariant-check la sabotea por esa forma).
  assert.match(adapter, /private Payment store\(Payment entity, boolean ownTransaction\) \{\n {8}\/\/ La guarda del agregado \(DSL 2\.31\)/);
});

test('save relacional de una raíz con save() sin flush: con la transacción propia vuelca dentro', () => {
  // notification-mailer: su raíz no proyecta auditoría ni lleva escritura condicional, así que guarda con save(). Con la
  // transacción propia el flush va DENTRO, o la violación salta en el commit del proxy, fuera del alcance de la
  // traducción, y el agregado que vuelve lleva la versión de antes (un conflicto falso en el siguiente save).
  const { read } = generate('notification-mailer');
  const adapter = read('/TemplateRepositoryImpl.java');
  assert.match(adapter, /\(ownTransaction \? templateJpaRepository\.saveAndFlush\(jpa\) : templateJpaRepository\.save\(jpa\)\)/);
});

test('PersistenceErrors: una sola tabla constraint → error, que lee también el ApiExceptionHandler', () => {
  const { read } = generate('payment-checkout');
  const errors = read('/infrastructure/persistence/PersistenceErrors.java');
  const handler = read('/ApiExceptionHandler.java');
  assert.ok(errors.includes('CONSTRAINT_TO_ERROR'));
  assert.ok(errors.includes('Map.entry("uk_payments_natural"'));
  assert.ok(!handler.includes('CONSTRAINT_TO_ERROR'), 'la tabla está dos veces');
  assert.ok(handler.includes('PersistenceErrors.translateConstraint(exception)'));
  // El conflicto de versión al error de concurrencia que el diseño declara, como en el borde.
  assert.match(errors, /if \(error instanceof ObjectOptimisticLockingFailureException\) \{\n[^\n]*\n\s+return new ConcurrentModificationError\(/);
  // Y la transacción propia: la creó el @Transactional del método, o no hay ninguna.
  assert.ok(errors.includes('TransactionAspectSupport.currentTransactionStatus().isNewTransaction()'));
  assert.ok(errors.includes('catch (NoTransactionException none) {\n            return true;'));
});

test('save documental: traduce con la transacción propia y no compara la versión a mano', () => {
  const { read } = generate('payment-checkout', { document: true });
  const adapter = read('/PaymentRepositoryImpl.java');
  assert.ok(adapter.includes('throw ownTransaction ? PersistenceErrors.asContractError(failure) : failure;'));
  // El documento se construye desde el dominio: Spring Data guarda con la versión que trae.
  assert.ok(!adapter.includes('expectVersion'));
  const errors = read('/infrastructure/persistence/PersistenceErrors.java');
  assert.ok(errors.includes('if (error instanceof OptimisticLockingFailureException) {'));
});

test('la sonda del contrato: payment-checkout es sujeto y cada sabotaje encuentra su texto en lo emitido', () => {
  const { read, manifest, layers, stack } = generate('payment-checkout');
  const model = buildModel({ manifest, layers, stack });
  const subject = saveContractSubject(model);
  assert.ok(subject, 'payment-checkout dejó de ser sujeto del contrato del save');
  assert.equal(subject.entity.name, 'Payment');
  const errors = read('/infrastructure/persistence/PersistenceErrors.java');
  for (const [id, [find]] of Object.entries(SAVE_SABOTAGES)) {
    if (id === 'undeclared-conflict') continue;
    assert.ok(errors.includes(find), `sabotaje ${id}: ya no casa con lo emitido`);
  }
  const probe = saveContractTestClass(model, subject, { pkg: 'x.savecheck', resolve: () => 'x', document: false, datasource: { properties: [] } });
  for (const id of ['sc1_', 'sc2_', 'sc3_', 'sc4_', 'sc5_', 'sc6_']) assert.ok(probe.includes(`void ${id}`), id);
});

// G69 (corrida job-dispatch-cycles del 2026-12-08): sin error de concurrencia declarado, el conflicto de versión del save que
// abre su transacción llegaba a application como la excepción de Spring, que application no puede nombrar; el rescate de un
// barrido no podía distinguir la carrera de cualquier otro fallo. Ahora es la ConflictException con el code canónico, en
// las dos ramas, y job-dispatch-cycles es sujeto de las sondas SC (claim-check, `--sabotage=undeclared-conflict`).
test('sin error de concurrencia declarado, el save que abre su transacción da la ConflictException canónica', () => {
  for (const document of [false, true]) {
    const fixture = document ? 'job-dispatch-mongo' : 'job-dispatch-cycles';
    const { read, manifest, layers, stack } = generate(fixture, { database: document ? 'mongodb' : 'postgresql' });
    const errors = read('/infrastructure/persistence/PersistenceErrors.java');
    assert.ok(errors.includes(SAVE_SABOTAGES['undeclared-conflict'][0]), `${fixture}: ${SAVE_SABOTAGES['undeclared-conflict'][0]}`);
    assert.match(errors, document ? /if \(error instanceof OptimisticLockingFailureException\) \{\n\s+\/\/ El diseño no declara/ : /if \(error instanceof ObjectOptimisticLockingFailureException\) \{\n\s+\/\/ El diseño no declara/);
    assert.match(errors, /import [\w.]+\.domain\.errors\.ConflictException;/);
    if (!document) {
      const subject = saveContractSubject(buildModel({ manifest, layers, stack }));
      assert.equal(subject?.concurrencyError, 'ConflictException');
      assert.equal(subject.declaredConcurrency, false);
    }
  }
});

test('el despacho traduce el fallo del commit que abre, en las dos ramas', () => {
  for (const document of [false, true]) {
    const { read } = generate('payment-checkout', { document });
    const errors = read('/infrastructure/persistence/PersistenceErrors.java');
    // Solo sin transacción ambiente, y con la excepción de versión de `dao` (la de spring-orm no está en documental).
    assert.match(errors, /public static <T> T dispatched\(Supplier<T> call\) \{\n\s+if \(TransactionSynchronizationManager\.isActualTransactionActive\(\)\) \{\n\s+return call\.get\(\);/);
    assert.ok(errors.includes('catch (OptimisticLockingFailureException | DataIntegrityViolationException failure) {\n            throw asContractError(failure);'));
    assert.ok(errors.includes('import org.springframework.dao.OptimisticLockingFailureException;'));
    const adapter = read('/CommandDispatcherAdapter.java');
    assert.equal((adapter.match(/PersistenceErrors\.dispatched\(/g) ?? []).length, 4, `${document ? 'documental' : 'relacional'}: las cuatro variantes traducen`);
    assert.match(adapter, /import [\w.]+\.infrastructure\.persistence\.PersistenceErrors;/);
  }
});
