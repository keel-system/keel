// G75 (sonda product-catalog, 2026-12-09): el `code` que declara un check de la raíz lo produce la guarda del save.
// La nota del handler ya no dice «Error: lanzar/devolver <code>» para él, sino que no es del handler; y el TODO del
// método semántico pide validar la regla del diseño que no sea una invariante. Lo mismo en los cuatro generadores.

import fs from 'node:fs';
import { AWAITING_SINCE_MARKERS } from '@keel-system/keel-core/gen/awaiting-since';
import { GUARD_RACE_LOST, SWEEP_RACE_MARKERS } from '@keel-system/keel-core/gen/race-notes';
import { fixedReplyToFieldClause, fixedReplyToNote } from '@keel-system/keel-core/gen/mail-message';
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { loadService } from '@keel-system/keel-core';
import { factoryDutiesClause, guardedErrorNote, semanticRuleClause } from '@keel-system/keel-core/gen/entity-checks';
import { planService as planGo } from '../src/scaffold/index.js';
import { planService as planDotnet } from '../../keel-dotnet/src/scaffold/index.js';
import { planService as planNest } from '../../keel-nest/src/scaffold/index.js';
import { planService as planSpring } from '../../keel-spring/src/scaffold/index.js';
import { FIXTURES_DIR } from './helpers/workspace.js';

const GENERATORS = { 'keel-go': planGo, 'keel-dotnet': planDotnet, 'keel-nest': planNest, 'keel-spring': planSpring };
const { manifest, layers } = loadService(path.join(FIXTURES_DIR, 'product-catalog'));
const flat = (text) => text.split('\n').map((line) => line.replace(/^\s*(\/\/\/?|\*)\s?/, '').trim()).join(' ');

for (const [generator, plan] of Object.entries(GENERATORS)) {
  const files = plan({ manifest, layers, workspace: FIXTURES_DIR, stack: { database: 'postgresql' } }).files;
  const handler = flat(String(files.find((file) => /activate.?product.?command.?handler/i.test(file.path)).content));

  test(`${generator}: el error del check lo produce la guarda, no el handler`, () => {
    assert.ok(handler.includes(guardedErrorNote({ code: 'PRODUCT_PRICE_NOT_POSITIVE', http: 422, root: 'Product' })), 'falta la nota de la guarda para el code');
    assert.doesNotMatch(handler, /Error: (lanzar|devolver) [^()]*(\([^)]*\))? \(PRODUCT_PRICE_NOT_POSITIVE/, 'sigue mandando lanzarlo');
    // Un error que no es de la guarda sigue siendo del handler.
    assert.match(handler, /Error: (lanzar|devolver) [^()]*(\([^)]*\))? \(PRODUCT_NOT_FOUND/);
  });

  test(`${generator}: el TODO del método semántico no pide repetir la guarda`, () => {
    const entity = files.map((file) => flat(String(file.content ?? ''))).find((content) => content.includes('método semántico DRAFT → ACTIVE'));
    assert.ok(entity, 'no hay TODO del método semántico');
    assert.ok(entity.includes(semanticRuleClause({ guardsInvariants: true })));
  });
}

// G76: la nota de la guarda no depende del nombre de la operación. importCatalog (sin entidad en el nombre ni en su
// payload) recibe el repositorio de Product y lleva la misma nota que importProducts.
for (const [generator, plan] of Object.entries(GENERATORS)) {
  test(`${generator}: importCatalog lleva la nota de la guarda como importProducts`, () => {
    const files = plan({ manifest, layers, workspace: FIXTURES_DIR, stack: { database: 'postgresql' } }).files;
    for (const name of ['import.?catalog', 'import.?products']) {
      const handler = String(files.find((file) => new RegExp(`${name}.?command.?handler`, 'i').test(file.path)).content);
      assert.match(handler, /nsureInvariants\(\)/, `${name} sin la nota de la guarda`);
    }
  });
}

// G78: el TODO de la factory de una entidad con guarda no pide aplicar los invariantes (los comprueba el save).
for (const [generator, plan] of Object.entries(GENERATORS)) {
  test(`${generator}: el TODO de la factory de Product no pide repetir la guarda`, () => {
    const files = plan({ manifest, layers, workspace: FIXTURES_DIR, stack: { database: 'postgresql' } }).files;
    const entity = files.map((file) => flat(String(file.content ?? ''))).find((content) => /TODO \(agente\): (factory|constructor)/.test(content) && content.includes('Product'));
    assert.ok(entity.includes(factoryDutiesClause({ guardsInvariants: true })), 'falta la cláusula de la factory con guarda');
    assert.ok(!entity.includes('que aplique los invariantes'), 'sigue pidiendo aplicar los invariantes');
  });
}

// G79 (sonda profile-directory): los errores que produce build fuera de la guarda —el de la ventana de restauración,
// que lanza restore() del adaptador, y los de las constraints únicas— tampoco son «lanzar» en la nota del handler.
// G80: la nota del historial nombra la ausencia como la expresa el puerto de cada generador.
const profile = loadService(path.join(FIXTURES_DIR, 'profile-directory'));
const ABSENT = { 'keel-go': 'found en false', 'keel-dotnet': 'null', 'keel-nest': 'null', 'keel-spring': 'Optional vacío' };
for (const [generator, plan] of Object.entries(GENERATORS)) {
  const files = plan({ ...profile, workspace: FIXTURES_DIR, stack: { database: 'postgresql' } }).files;
  const handlerOf = (name) => flat(String(files.find((file) => new RegExp(`${name}.?command.?handler`, 'i').test(file.path)).content));

  test(`${generator}: restoreMyCard y saveMyCard no mandan lanzar lo que produce el adaptador o la constraint`, () => {
    const restore = handlerOf('restore.?my.?card');
    assert.match(restore, /Error: CARD_NOT_RESTORABLE \(HTTP 409\) no es del handler: lo lanza restore\(\) del adaptador/);
    for (const [code, constraint] of [['EMAIL_ALREADY_EXISTS', 'uk_contact_cards_email'], ['CARD_ALREADY_EXISTS', 'uk_contact_cards_natural']]) {
      for (const handler of [restore, handlerOf('save.?my.?card')]) {
        assert.match(handler, new RegExp(`Error: ${code} \\(HTTP 409\\) lo produce la constraint ${constraint} de ContactCard`));
        assert.doesNotMatch(handler, new RegExp(`Error: (lanzar|devolver) [^()]*(\\([^)]*\\))? \\(${code}`));
      }
    }
    // El no encontrado sí es del handler.
    assert.match(restore, /Error: (lanzar|devolver) [^()]*(\([^)]*\))? \(CARD_NOT_FOUND/);
  });

  test(`${generator}: la nota del historial dice la ausencia con la palabra de su puerto`, () => {
    const history = flat(String(files.find((file) => /get.?my.?card.?history.?query.?handler/i.test(file.path)).content));
    assert.ok(history.includes(`${ABSENT[generator]} si la raíz no existe`), `${generator}: no nombra su ausencia`);
    assert.match(history, /una página sin entradas no lo es/);
  });
}

// G81 (control de profile-directory): la nota de la restauración dice que la ausencia que devuelve restore() (otra
// petición la restauró entretanto) también es el no encontrado, con la palabra del puerto de cada generador.
for (const [generator, plan] of Object.entries(GENERATORS)) {
  test(`${generator}: la nota de restoreMyCard no deja descartar el resultado de restore()`, () => {
    const files = plan({ ...profile, workspace: FIXTURES_DIR, stack: { database: 'postgresql' } }).files;
    const restore = flat(String(files.find((file) => /restore.?my.?card.?command.?handler/i.test(file.path)).content));
    assert.ok(restore.includes(`devuelve ${ABSENT[generator]} (otra petición la restauró entretanto): no descartes su resultado`), `${generator}: la nota no nombra la ausencia de restore()`);
  });
}

// G83 (sonda stock-reservation): la carrera del barrido de reconciliación nombra el conflicto de versión, y dice que
// saltarlo vale solo en el barrido. La misma línea neutral (sweepRaceLine) en los cuatro.
const reservation = loadService(path.join(FIXTURES_DIR, 'stock-reservation'));
for (const [generator, plan] of Object.entries(GENERATORS)) {
  test(`${generator}: el barrido de reconciliación salta el conflicto de versión, y solo él`, () => {
    const files = plan({ ...reservation, workspace: FIXTURES_DIR, stack: { database: 'postgresql', broker: 'rabbitmq' } }).files;
    const sweep = flat(String(files.find((file) => /reconcile.?reservations.?command.?handler/i.test(file.path)).content));
    for (const marker of SWEEP_RACE_MARKERS) assert.ok(sweep.includes(marker), `${generator}: falta «${marker}»`);
  });
}

// G82 (sonda stock-reservation): la operación que encarga (confirmReservation) estampa la marca de espera de su
// reconciliación; la nota va en su handler, la misma en los cuatro.
for (const [generator, plan] of Object.entries(GENERATORS)) {
  test(`${generator}: el handler que encarga dice que estampe la marca de espera`, () => {
    const files = plan({ ...reservation, workspace: FIXTURES_DIR, stack: { database: 'postgresql', broker: 'rabbitmq' } }).files;
    const confirm = flat(String(files.find((file) => /confirm.?reservation.?command.?handler/i.test(file.path)).content));
    for (const marker of AWAITING_SINCE_MARKERS) assert.ok(confirm.includes(marker), `${generator}: falta «${marker}»`);
    assert.ok(confirm.includes('estampa reserveStockAwaitingSince'));
  });
}

// G85 (control de la sonda stock-reservation): el barrido se despacha sin transacción, así que su save abre la suya y
// traduce el conflicto al error del diseño. La nota lo nombra así, como la del rescate (G69); nombrar la excepción de la
// persistencia (Spring o la de infraestructura de keel-nest) dejaba una captura muerta.
const SWEEP_CONFLICT = {
  'keel-go': 'errors.Is(err, domain.ErrConcurrentModification)',
  'keel-dotnet': 'una ConflictException con Code == "CONCURRENT_MODIFICATION"',
  'keel-nest': "una ConflictException con code === 'CONCURRENT_MODIFICATION'",
  'keel-spring': 'una ConflictException con getCode() "CONCURRENT_MODIFICATION"'
};
for (const [generator, plan] of Object.entries(GENERATORS)) {
  test(`${generator}: el barrido nombra el conflicto como llega al handler, no la excepción de la persistencia`, () => {
    const files = plan({ ...reservation, workspace: FIXTURES_DIR, stack: { database: 'postgresql', broker: 'rabbitmq' } }).files;
    const sweep = flat(String(files.find((file) => /reconcile.?reservations.?command.?handler/i.test(file.path)).content));
    assert.ok(sweep.includes(`si el save pierde el bloqueo optimista (${SWEEP_CONFLICT[generator]})`), `${generator}: no nombra el conflicto traducido`);
    assert.doesNotMatch(sweep, /org\.springframework|OptimisticLockConflict|WriteConflictExhausted/);
  });
}

// G87: la guarda del estado con plazo solo mira sus salidas DECLARADAS (pending → awaitingStock); un destino que el
// lifecycle no declara (pending → confirmed) llega a la transición inválida, no al error de programación.
for (const [generator, plan] of Object.entries(GENERATORS)) {
  test(`${generator}: la guarda del plazo nombra la salida declarada, no «cualquier destino salvo el suyo»`, () => {
    const files = plan({ ...reservation, workspace: FIXTURES_DIR, stack: { database: 'postgresql', broker: 'rabbitmq' } }).files;
    const entity = files.map((file) => String(file.content ?? '')).find((content) => /usa transition(To|At)\(target, now, deadlines\)/i.test(content));
    assert.ok(entity, `${generator}: no hay guarda del plazo`);
    assert.match(entity, /target ={2,3} [\w.]*(AWAITING_STOCK|AwaitingStock)/, `${generator}: la guarda no nombra la salida declarada`);
    assert.doesNotMatch(entity, /target !={1,2} [\w.]*(EXPIRED|Expired)\b/, `${generator}: la guarda sigue diciendo «salvo el suyo»`);
  });
}

// G88: el campo generado del que cuenta un plazo con rechazo tardío nace con la hora del reloj inyectable; ni el TODO de
// la factory ni la declaración del campo proponen la hora del sistema.
const SYSTEM_NOW = /(createdAt|CreatedAt)\s*=\s*(Instant\.now\(\)|new Date\(\)|DateTimeOffset\.UtcNow|time\.Now\(\))/;
for (const [generator, plan] of Object.entries(GENERATORS)) {
  test(`${generator}: createdAt, el inicio del plazo, nace con el reloj inyectable`, () => {
    const files = plan({ ...reservation, workspace: FIXTURES_DIR, stack: { database: 'postgresql', broker: 'rabbitmq' } }).files;
    const domain = files.filter((file) => /reservation(_behavior)?\.(java|ts|cs|go)$/i.test(file.path) && /domain/i.test(file.path)).map((file) => String(file.content)).join('\n');
    assert.match(flat(domain), /nace con la hora del reloj inyectable/);
    assert.doesNotMatch(domain, SYSTEM_NOW, `${generator}: sigue proponiendo la hora del sistema`);
  });
}

// G89 (segundo control de stock-reservation): la operación que hace nacer la reserva recibe el reloj y la nota que le
// dice que se lo pase a la factory; el gate de plazos exige que lo lea. G90 (keel-spring): el campo del plazo no lleva
// @CreatedDate, que lo pisaba con la hora del sistema al persistir.
for (const [generator, plan] of Object.entries(GENERATORS)) {
  test(`${generator}: createReservation recibe el reloj y el gate de plazos lo exige`, () => {
    const files = plan({ ...reservation, workspace: FIXTURES_DIR, stack: { database: 'postgresql', broker: 'rabbitmq' } }).files;
    const create = String(files.find((file) => /create.?reservation.?command.?handler/i.test(file.path)).content);
    assert.match(flat(create), /Reloj al nacer: createdAt de Reservation es el inicio de un plazo/);
    assert.match(create, /Clock clock|TimeProvider timeProvider|clock: Clock|private readonly clock|clock\s+Clock|clock func\(\) time\.Time|clock: \(\) => Date/i, `${generator}: el handler no recibe el reloj`);
    const gate = String(files.find((file) => /check-deadlines\.sh$/.test(file.path)).content);
    assert.match(gate, /createReservation/);
  });
}
test('keel-spring: el inicio del plazo no lleva @CreatedDate', () => {
  const files = planSpring({ ...reservation, workspace: FIXTURES_DIR, stack: { database: 'postgresql', broker: 'rabbitmq' } }).files;
  const jpa = String(files.find((file) => /ReservationJpa\.java$/.test(file.path)).content);
  assert.doesNotMatch(jpa, /@CreatedDate\s+@Column\(name = "created_at"\)/);
});

// G92 (tercer control de stock-reservation): infra/check-deadlines.sh se emitía en los cuatro y solo el agente de calidad
// de keel-spring lo ejecutaba; la fila clock de G89 no la corrió nadie en nest, dotnet ni go. Los cuatro lo nombran y
// llevan su línea en el informe de cierre.
for (const tech of ['spring', 'nest', 'dotnet', 'go']) {
  test(`keel-${tech}: el agente de calidad ejecuta check-deadlines.sh y lo informa`, () => {
    const quality = fs.readFileSync(new URL(`../../keel-${tech}/assets/agents/keel-${tech}-quality.md`, import.meta.url), 'utf8');
    assert.match(quality, /bash infra\/check-deadlines\.sh/);
    assert.match(quality, /^deadlines: OK \| KO \| N\/A/m);
  });
}

// G91 (tercer control de stock-reservation, medido contra LocalStack 3.8): al parar la réplica, el arnés de los cuatro
// espera a que caduquen sus sondeos largos de SQS (orphanPollDrainMs); sin ello, el siguiente mensaje se quedaba 30 s en
// un sondeo huérfano. Solo con SNS/SQS.
for (const [generator, plan] of Object.entries(GENERATORS)) {
  test(`${generator}: el Stop de la réplica espera los sondeos huérfanos de SQS, y solo con SNS/SQS`, () => {
    const harness = (broker) =>
      plan({ ...reservation, workspace: FIXTURES_DIR, stack: { database: 'postgresql', broker } }).files.map((file) => String(file.content ?? '')).join('\n');
    assert.match(harness('snssqs'), /G91( y G134)?: los sondeos largos de SQS[\s\S]{0,320}11000/);
    assert.doesNotMatch(harness('rabbitmq'), /G91( y G134)?: los sondeos largos/);
  });
}

// G134 (control de stock-reservation, 2026-12-11, medido contra LocalStack 3.8): el servidor PRINCIPAL que muere con un
// sondeo largo abierto (al final del proceso de la prueba de humo, o en RestartServer) deja ese ReceiveMessage aparcado, y
// el primer flujo siguiente entregaba su mensaje dentro de la ventana: 36 s frente a 9-10 s. keel-dotnet y keel-go matan el
// proceso y esperan; keel-nest y keel-spring, sin fallo medido, no (decisión del usuario).
for (const generator of ['keel-dotnet', 'keel-go']) {
  test(`${generator}: parar el servidor principal espera los sondeos huérfanos de SQS, y solo con SNS/SQS`, () => {
    const harness = (broker) =>
      GENERATORS[generator]({ ...reservation, workspace: FIXTURES_DIR, stack: { database: 'postgresql', broker } }).files.map((file) => String(file.content ?? '')).join('\n');
    assert.match(harness('snssqs'), /G134/);
    assert.doesNotMatch(harness('rabbitmq'), /G134/);
  });
}

// G93 y G94 (sonda notification-mailer-mongo, 2026-12-09): la transición que aplica el reclamo de guarda del correo no
// pide método semántico, y los desenlaces de la idempotencia de petición y del bloqueo optimista no se mandan lanzar.
{
  const mailer = loadService(path.join(FIXTURES_DIR, 'notification-mailer-mongo'));
  for (const [generator, plan] of Object.entries(GENERATORS)) {
    const files = plan({ manifest: mailer.manifest, layers: mailer.layers, workspace: FIXTURES_DIR, stack: { database: 'mongodb' } }).files;
    const text = (pattern) => flat(String(files.find((file) => pattern.test(file.path))?.content ?? ''));

    test(`${generator}: QUEUED → SENDING la aplica el reclamo de guarda, sin método semántico (G93)`, () => {
      const all = files.map((file) => flat(String(file.content ?? ''))).join('\n');
      assert.doesNotMatch(all, /método semántico QUEUED → SENDING/);
      assert.match(all, /QUEUED → SENDING: la aplica el reclamo \w+ \(sendAcceptedNotification\)/i);
      assert.doesNotMatch(text(/send.?accepted.?notification.?command.?handler/i), /queued → sending\. La aplica el método semántico/i);
    });

    test(`${generator}: la identidad del emisor con resolvedBy se busca por la credencial, no 1:1 (G97)`, () => {
      const all = files.map((file) => flat(String(file.content ?? ''))).join('\n');
      assert.match(all, /Identidad del emisor: [^\n]*resolvedBy: Application\.credentialKeys/);
      assert.doesNotMatch(all, /Identidad del emisor: [^\n]*Se resuelve 1:1/);
    });

    test(`${generator}: con el Reply-To fijo, la nota y el mensaje dicen que lo pone el adaptador (G98)`, () => {
      const all = files.map((file) => flat(String(file.content ?? ''))).join('\n');
      const note = fixedReplyToNote(mailer.layers.mail ? { replyTo: mailer.layers.mail.replyTo } : null);
      assert.ok(text(/send.?accepted.?notification.?command.?handler/i).includes(note));
      // G105: es una frase aparte, no la cola de la anterior («…la skill keel-go-mail Reply-To: …»).
      // En la MISMA línea, detrás de una palabra: va pegada a la frase anterior (otra línea es otra nota).
      const raw = String(files.find((file) => /send.?accepted.?notification.?command.?handler/i.test(file.path))?.content ?? '');
      assert.ok(!/[\w-] Reply-To: /.test(raw), 'la nota del Reply-To va pegada a la frase anterior');
      assert.ok(all.includes(fixedReplyToFieldClause({ replyTo: { source: 'fixed' } }).trim()));
    });

    test(`${generator}: la factory de una entidad HIJA con la guarda de su raíz no pide repetirla (G106)`, () => {
      const child = files
        .filter((file) => /template.?variable/i.test(file.path))
        .map((file) => flat(String(file.content ?? '')))
        .find((content) => /TODO \(agente\): (factory|constructor)/.test(content));
      assert.ok(child, 'sin el TODO de la factory de TemplateVariable');
      assert.ok(child.includes(factoryDutiesClause({ guardsInvariants: true })), 'falta la cláusula de la factory con guarda');
      assert.ok(!child.includes('que aplique los invariantes'), 'sigue pidiendo aplicar los invariantes');
    });

    test(`${generator}: la carrera perdida del reclamo de guarda termina como digan las reglas (G95)`, () => {
      const all = files.map((file) => flat(String(file.content ?? ''))).join('\n');
      assert.ok(text(/send.?accepted.?notification.?command.?handler/i).includes(GUARD_RACE_LOST));
      assert.doesNotMatch(all, /carrera perdida[^.]*(tradúce|se traduce al error)/);
    });

    test(`${generator}: la idempotencia y el bloqueo optimista no se mandan lanzar (G94)`, () => {
      const request = text(/request.?notification.?command.?handler/i);
      const publish = text(/publish.?template.?command.?handler/i);
      for (const code of ['IDEMPOTENCY_KEY_IN_PROGRESS', 'IDEMPOTENCY_KEY_REUSED']) {
        assert.doesNotMatch(request, new RegExp(`Error: (lanzar|devolver) [^()]*(\\([^)]*\\))? \\(${code}`), code);
        assert.ok(request.includes(`Error: ${code} (HTTP 409)`), code);
      }
      assert.doesNotMatch(publish, /Error: (lanzar|devolver) [^()]*(\([^)]*\))? \(CONCURRENT_MODIFICATION/);
      assert.match(publish, /Error: CONCURRENT_MODIFICATION \(HTTP 409\) no es del handler: lo produce la persistencia/);
    });
  }
}

// G103 (control de mailer-guard-mongo, 2026-12-10): la clave de la caché del renderizador identifica la VERSIÓN de la
// plantilla con su inquilino, en el puerto de los cuatro y en sus skills de correo.
{
  const { TEMPLATE_CACHE_KEY_IDENTITY } = await import('@keel-system/keel-core/gen/mail-message');
  const mailer = loadService(path.join(FIXTURES_DIR, 'notification-mailer-mongo'));
  for (const [generator, plan] of Object.entries(GENERATORS)) {
    test(`${generator}: la clave de la caché de plantillas lleva el inquilino (G103)`, () => {
      const files = plan({ manifest: mailer.manifest, layers: mailer.layers, workspace: FIXTURES_DIR, stack: { database: 'mongodb' } }).files;
      const all = files.map((file) => flat(String(file.content ?? ''))).join('\n');
      assert.ok(all.includes(TEMPLATE_CACHE_KEY_IDENTITY), 'el puerto del renderizador no dice qué identifica la clave');
      assert.doesNotMatch(all, /\(clave y versión\)/);
      const skill = files.find((file) => /skills\/keel-\w+-mail\/SKILL\.md$/.test(file.path));
      assert.match(String(skill?.content ?? ''), /aplicación incluida/, 'la skill de correo no pide el inquilino en la clave');
    });
  }
}

// G101 (control de mailer-guard-mongo, 2026-12-10): sin error declarado para la clave natural de la guarda por
// payload-field, la nota de keel-spring nombra el canónico de la constraint en vez de mandar reportarlo como designGap.
test('keel-spring: la clave natural sin error declarado se nombra por su canónico, no como designGap (G101)', () => {
  const mailer = loadService(path.join(FIXTURES_DIR, 'notification-mailer-mongo'));
  const files = planSpring({ manifest: mailer.manifest, layers: mailer.layers, workspace: FIXTURES_DIR, stack: { database: 'mongodb' } }).files;
  const handler = flat(String(files.find((file) => /AcceptNotificationRequestCommandHandler\.java$/.test(file.path)).content));
  assert.ok(handler.includes('409 NOTIFICATION_APPLICATION_KEY_DEDUPE_KEY_ALREADY_EXISTS'));
  assert.doesNotMatch(handler, /repórtalo como designGap en vez de reutilizar/);
});

// G102 (control de mailer-guard-mongo, 2026-12-10): la ventana de la clave de idempotencia la da el comando, como su
// ámbito, y la nota la cita en vez de escribir el número: los cuatro agentes la copiaban como literal.
{
  const mailer = loadService(path.join(FIXTURES_DIR, 'notification-mailer-mongo'));
  for (const [generator, plan] of Object.entries(GENERATORS)) {
    test(`${generator}: la ventana de la clave de idempotencia la da el comando (G102)`, () => {
      const files = plan({ manifest: mailer.manifest, layers: mailer.layers, workspace: FIXTURES_DIR, stack: { database: 'mongodb' } }).files;
      const handler = flat(String(files.find((file) => /request.?notification.?command.?handler/i.test(file.path)).content));
      const message = files.find((file) => /request.?notification.?command(\.java|\.ts|\.cs|\.go)$/i.test(file.path))?.content;
      assert.match(handler, /idempotency_?ttl_?seconds\(\)/i, 'la nota no cita la ventana del comando');
      assert.match(String(message ?? ''), /idempotency_?ttl_?seconds\(\)/i, 'el comando no da la ventana');
    });
  }
}

// G104 (control de mailer-guard-mongo, 2026-12-10): el esquema de un value object compuesto lleva sus cotas en el
// contrato derivado; el constructor las hace cumplir siempre y el documento las callaba.
test('docs/openapi.yaml: el value object compuesto lleva sus cotas (G104)', () => {
  const mailer = loadService(path.join(FIXTURES_DIR, 'notification-mailer-mongo'));
  const openapi = String(planNest({ manifest: mailer.manifest, layers: mailer.layers, workspace: FIXTURES_DIR, stack: { database: 'mongodb' } }).files.find((file) => file.path === 'docs/openapi.yaml').content);
  const block = openapi.slice(openapi.indexOf('    TemplateVariableDeclaration:'), openapi.indexOf('    TemplateVariableDto:'));
  assert.match(block, /name:\n\s+type: string\n(\s+\S.*\n)*?\s+maxLength: 64/);
  assert.match(block, /description:\n\s+type: string\n\s+maxLength: 255/);
});

// G107 (control de mailer-guard-mongo, 2026-12-10): dos constraints en el mismo guardado (la clave y las credenciales de
// registerApplication) y una regla que ordena sus errores. Cuál salta primero lo decide el motor, así que la nota ya no
// dice «no hace falta comprobarlo antes»: nombra la rival y, porque la regla las ordena, manda comprobar antes.
{
  const mailer = loadService(path.join(FIXTURES_DIR, 'notification-mailer-mongo'));
  for (const [generator, plan] of Object.entries(GENERATORS)) {
    test(`${generator}: registerApplication nombra la rival y solo la ganadora se comprueba antes (G107, G108)`, () => {
      const files = plan({ manifest: mailer.manifest, layers: mailer.layers, workspace: FIXTURES_DIR, stack: { database: 'mongodb' } }).files;
      const handler = flat(String(files.find((file) => /register.?application.?command.?handler/i.test(file.path)).content));
      const noteOf = (code) => `Error:${handler.slice(handler.indexOf(`Error: ${code} (HTTP 409)`)).split('Error:')[1]}`;
      const winner = noteOf('APPLICATION_ALREADY_EXISTS');
      const loser = noteOf('CREDENTIAL_ALREADY_ASSIGNED');
      assert.ok(winner.includes('el mismo guardado puede violar también la de CREDENTIAL_ALREADY_ASSIGNED'), 'la ganadora no nombra la rival');
      assert.ok(loser.includes('el mismo guardado puede violar también la de APPLICATION_ALREADY_EXISTS'), 'la perdedora no nombra la rival');
      // G108: la regla cita solo a APPLICATION_ALREADY_EXISTS, así que esa gana y la otra no se comprueba antes.
      assert.ok(winner.includes('da la precedencia a APPLICATION_ALREADY_EXISTS: compruébalo ANTES de guardar'), 'la ganadora no manda comprobar antes');
      assert.ok(loser.includes('da la precedencia a APPLICATION_ALREADY_EXISTS, no a este'), 'la perdedora no dice que pierde');
      assert.ok(loser.includes('este no hace falta comprobarlo antes'), 'la perdedora sigue pidiendo comprobarla');
      assert.ok(!loser.includes('compruébalo ANTES de guardar'), 'la perdedora manda comprobarla antes');
    });
  }
}

// G109 (control de mailer-guard-mongo limpia, 2026-12-10): la nota de la idempotencia por cabecera mandaba reclamar la
// clave PRIMERO y la frase siguiente decía «con Save al final…», el orden antiguo. Ahora es una frase de keel-core.
{
  const mailer = loadService(path.join(FIXTURES_DIR, 'notification-mailer-mongo'));
  for (const [generator, plan] of Object.entries(GENERATORS)) {
    test(`${generator}: la idempotencia por cabecera da UNA razón para reclamar primero (G109)`, async () => {
      const { IDEMPOTENCY_CLAIM_FIRST_REASON } = await import('@keel-system/keel-core/gen/race-notes');
      const files = plan({ manifest: mailer.manifest, layers: mailer.layers, workspace: FIXTURES_DIR, stack: { database: 'mongodb' } }).files;
      const handler = flat(String(files.find((file) => /request.?notification.?command.?handler/i.test(file.path)).content));
      assert.ok(handler.includes(IDEMPOTENCY_CLAIM_FIRST_REASON), 'falta la razón neutral');
      assert.doesNotMatch(handler, /con save al final/i, 'sigue la frase del orden antiguo');
    });
  }
}

// G110 (control de mailer-guard-mongo limpia, 2026-12-10): la nota del envío parcial decidía el desenlace («SALIÓ para
// alguien: no lo trates como no salió») y tres agentes lo dieron por enviado y uno por fallido. El desenlace es de las
// reglas de la operación; la nota, la misma en los cuatro, solo dice dónde está el dato.
{
  const mailer = loadService(path.join(FIXTURES_DIR, 'notification-mailer-mongo'));
  for (const [generator, plan] of Object.entries(GENERATORS)) {
    test(`${generator}: el envío parcial remite a las reglas de la operación (G110)`, async () => {
      const { PARTIAL_DELIVERY_CLAUSE } = await import('@keel-system/keel-core/gen/mail-message');
      const files = plan({ manifest: mailer.manifest, layers: mailer.layers, workspace: FIXTURES_DIR, stack: { database: 'mongodb' } }).files;
      const handler = flat(String(files.find((file) => /send.?accepted.?notification.?command.?handler/i.test(file.path)).content));
      assert.ok(handler.includes(PARTIAL_DELIVERY_CLAUSE), 'falta la cláusula neutral del envío parcial');
      assert.doesNotMatch(handler, /SALIÓ para alguien/, 'sigue decidiendo el desenlace');
    });
  }
}

// G111 (control final de mailer-guard-mongo, 2026-12-10): la nota de correo de keel-go mandaba renderizar «asunto y
// cuerpos», y el diseño congela el asunto al aceptar (renderedSubject). Ninguna de las cuatro dicta qué partes se renderizan.
{
  const mailer = loadService(path.join(FIXTURES_DIR, 'notification-mailer-mongo'));
  for (const [generator, plan] of Object.entries(GENERATORS)) {
    test(`${generator}: la nota del envío no manda renderizar el asunto (G111)`, () => {
      const files = plan({ manifest: mailer.manifest, layers: mailer.layers, workspace: FIXTURES_DIR, stack: { database: 'mongodb' } }).files;
      const handler = flat(String(files.find((file) => /send.?accepted.?notification.?command.?handler/i.test(file.path)).content));
      assert.doesNotMatch(handler, /asunto y cuerpos con/i);
    });
  }
}
