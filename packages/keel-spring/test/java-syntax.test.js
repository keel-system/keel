// El Java que emite `build` no lo compila nadie en esta suite: el resto de tests
// comparan CADENAS. Un template literal mal cerrado, una comilla que se come el
// resto del archivo o un import que se olvidó al añadir una clase producen código
// que pasa todos los `includes(...)` y no compila — y el fallo aparece muy lejos,
// cuando un agente ejecuta `./gradlew build` dentro del proyecto generado.
//
// Esto no sustituye a compilar (`npm run compile-check`, que sí lo hace de verdad
// con el JDK y la red): cubre las dos familias de error que el generador puede
// introducir por su forma de construir el código, y las cubre SIN JDK, en toda la
// matriz de fixtures y stacks, en segundos.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpDir } from './helpers/tmp.js';
import { loadService } from '@keel-system/keel-core';
import { scaffoldService } from '../src/scaffold/index.js';
import { FIXTURES_DIR, SPRING_SUBJECTS } from './helpers/workspace.js';

const fixturesDir = path.join(FIXTURES_DIR);

// Tipos de java.lang y de la propia sintaxis que nunca llevan import.
const IMPLICIT = new Set([
  'String', 'Object', 'Integer', 'Long', 'Double', 'Float', 'Short', 'Byte', 'Boolean',
  'Character', 'Number', 'Void', 'Class', 'Enum', 'Record', 'Math', 'System', 'Thread',
  'ThreadLocal', 'StringBuilder', 'StringBuffer', 'CharSequence', 'Comparable', 'Iterable',
  'Runnable', 'Throwable', 'AutoCloseable', 'Cloneable', 'Process', 'ProcessBuilder',
  // ProcessHandle es de java.lang desde Java 9, igual que Process: sin él, el arnés que comprueba
  // que la réplica murió de verdad se lee como un tipo sin import.
  'ProcessHandle',
  'StackTraceElement', 'Package', 'Module', 'Exception', 'Error', 'AssertionError',
  'RuntimeException', 'IllegalStateException', 'IllegalArgumentException',
  'UnsupportedOperationException', 'NullPointerException', 'ClassCastException',
  'NumberFormatException', 'InterruptedException', 'ArithmeticException', 'SecurityException',
  'IndexOutOfBoundsException', 'ArrayIndexOutOfBoundsException', 'ClassNotFoundException',
  'CloneNotSupportedException', 'ReflectiveOperationException', 'NoSuchMethodException', 'IllegalAccessException',
  'Override', 'Deprecated', 'SuppressWarnings', 'FunctionalInterface', 'SafeVarargs'
]);

/**
 * Quita comentarios y literales, sustituyéndolos por espacios para no mover offsets, y
 * dice si alguno se quedó sin cerrar. Es lo que hace verificable todo lo demás: sin
 * esto, una llave dentro de una cadena —que las hay, los cuerpos JSON del arnés— o el
 * `"""` de un text block desbalancearían el recuento y harían salir texto de dentro de
 * un literal como si fuera código.
 */
function stripLiteralsAndComments(source) {
  let out = '';
  let i = 0;
  let unterminated = null;
  const blank = (char) => (char === '\n' ? '\n' : ' ');
  while (i < source.length) {
    const two = source.slice(i, i + 2);
    if (two === '//') {
      while (i < source.length && source[i] !== '\n') out += ' ', i++;
      continue;
    }
    if (two === '/*') {
      while (i < source.length && source.slice(i, i + 2) !== '*/') out += blank(source[i]), i++;
      if (i >= source.length) unterminated ??= 'comentario de bloque sin cerrar';
      out += '  ';
      i += 2;
      continue;
    }
    // Text block: se abre y se cierra con tres comillas, y dentro las comillas sueltas
    // son texto. Tratarlo como una cadena normal desincroniza el resto del archivo.
    if (source.slice(i, i + 3) === '"""') {
      out += '   ';
      i += 3;
      while (i < source.length && source.slice(i, i + 3) !== '"""') out += blank(source[i]), i++;
      if (i >= source.length) unterminated ??= 'text block sin cerrar';
      out += '   ';
      i += 3;
      continue;
    }
    if (source[i] === '"' || source[i] === "'") {
      const quote = source[i];
      out += ' ';
      i++;
      while (i < source.length && source[i] !== quote && source[i] !== '\n') {
        if (source[i] === '\\') out += ' ', i++;
        if (i < source.length) out += blank(source[i]), i++;
      }
      if (i >= source.length || source[i] === '\n') {
        unterminated ??= `literal ${quote === '"' ? 'de cadena' : 'de carácter'} sin cerrar`;
      }
      out += ' ';
      i++;
      continue;
    }
    out += source[i];
    i++;
  }
  return { code: out, unterminated };
}

/** Balance de delimitadores sobre el código ya despojado de literales. */
function unbalanced(code) {
  const pairs = { '}': '{', ')': '(', ']': '[' };
  const stack = [];
  for (const char of code) {
    if (char === '{' || char === '(' || char === '[') stack.push(char);
    else if (pairs[char]) {
      if (stack.pop() !== pairs[char]) return `cierre '${char}' sin su apertura`;
    }
  }
  return stack.length > 0 ? `quedan ${stack.length} sin cerrar: ${stack.join('')}` : null;
}

// Tipos anidados de una interfaz que la clase IMPLEMENTA: están en su ámbito sin
// import, y saber cuáles hay exige el classpath (los de un framework no se pueden
// leer del código generado). La lista es explícita a propósito: añadir uno es un acto
// deliberado, no un agujero que crece solo.
const INHERITED_NESTED = new Set([
  'StoredRequest', // IdempotencyStore.StoredRequest, en su adaptador
  'ValueReceiver' // ValueExtractor.ValueReceiver, de Hibernate Validator
]);

/**
 * Tipos citados por nombre simple que el archivo no puede resolver. Es el error que
 * introduce quien añade una clase al generador y olvida el import: compila en su
 * cabeza y no en javac.
 */
function missingImports(source, resolvableTypes) {
  const { code } = stripLiteralsAndComments(source);
  const imported = new Set(
    [...source.matchAll(/^import\s+(?:static\s+)?([\w.]+);/gm)].map((m) => m[1].split('.').pop())
  );
  // Tipos que el propio archivo declara, anidados incluidos.
  const declared = new Set(
    [...code.matchAll(/\b(?:class|interface|enum|record|@interface)\s+(\w+)/g)].map((m) => m[1])
  );
  const missing = new Set();
  // Nombre en PascalCase que no venga precedido de un punto (eso es un miembro, no un
  // tipo: `Map.Entry` resuelve por `Map`). El guion bajo entra en el token a propósito,
  // para capturar `EVENT_TOPIC` entero y descartarlo como constante en vez de leer
  // `EVENT` como si fuera un tipo.
  for (const match of code.matchAll(/(^|[^.\w])([A-Z][A-Za-z0-9_]*)\b/g)) {
    const name = match[2];
    if (name.length === 1) continue; // parámetro genérico <T>
    if (/^[A-Z0-9_]+$/.test(name)) continue; // constante o valor de enum, no un tipo
    if (IMPLICIT.has(name) || INHERITED_NESTED.has(name)) continue;
    if (imported.has(name) || declared.has(name) || resolvableTypes.has(name)) continue;
    missing.add(name);
  }
  return [...missing];
}

/** Genera un proyecto (de una fixture o de un sujeto compartido, por su nombre) y devuelve todos sus .java con su paquete. */
function generatedJava(fixture, stack) {
  const subject = SPRING_SUBJECTS.find((design) => design.name === fixture);
  const { manifest, layers, errors } = loadService(path.join(fixturesDir, subject?.from ?? fixture));
  assert.deepEqual(errors, [], `${fixture}: la fixture no carga`);
  subject?.mutate(layers, manifest);
  const workspace = tmpDir('keel-syntax-');
  scaffoldService({ manifest, layers, workspace, force: true, stack });
  const files = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.java')) {
        const source = fs.readFileSync(full, 'utf8');
        files.push({
          path: path.relative(workspace, full).replace(/\\/g, '/'),
          source,
          package: source.match(/^package\s+([\w.]+);/m)?.[1] ?? '',
          types: [...source.matchAll(/\b(?:class|interface|enum|record)\s+(\w+)/g)].map((m) => m[1])
        });
      }
    }
  };
  walk(workspace);
  return files;
}

// La matriz: cada fixture con el stack que la hace interesante. Los tres brokers
// porque cada uno tiene su rama de `deliverMessage`, y la base documental porque
// tiene su propia rama de espejo y repositorios.
const MATRIX = [
  // Telemetría (`telemetry: otel`): el paquete infrastructure/telemetry, el mediator con sus
  // observaciones, el relay que publica dentro de la traza y la sobrecarga de CorrelationContext.
  // Tres filas porque son tres ramas del mismo Java: el relay RELACIONAL con Kafka; el
  // DOCUMENTAL con SNS/SQS —donde el sobre es la única vía de la traza— y los clientes HTTP
  // observados; y RabbitMQ, donde varias suscripciones comparten listener.
  ['stock-reservation', { broker: 'kafka', telemetry: 'otel' }],
  ['asset-vault', { broker: 'snssqs', telemetry: 'otel' }],
  ['stock-reservation', { broker: 'rabbitmq', telemetry: 'otel' }],
  // Cuarta fila, y la única que trae el aspecto del CORREO: `asset-vault` cubre los de storage y
  // caché, pero la capa `mail` solo la declara esta. Sin ella, MailObservationAspect no lo
  // tokenizaría nadie.
  ['notification-mailer', { broker: 'kafka', telemetry: 'otel' }],
  ['catalog-extended', { broker: 'kafka' }],
  ['catalog-extended', { broker: 'rabbitmq' }],
  ['catalog-extended', { broker: 'snssqs' }],
  ['metering-digest', { broker: 'kafka' }],
  // La silueta de la saga: compensación + las tres idempotencias, con la superficie
  // mínima para que un pipeline completo quepa en una corrida.
  ['stock-reservation', { broker: 'kafka' }],
  // Aquí hubo una fila con H2, el único motor del catálogo que no repartía candidatos, para
  // tokenizar la rama SIN @Lock del reclamo. H2 se retiró como motor —ver stack-catalog.js— y
  // los cinco que quedan reparten, así que esa rama ya no la produce ninguna combinación real:
  // la cubre claim.test.js con un motor sintético, que es su nivel correcto (protege al
  // SIGUIENTE motor que alguien añada, no a uno del catálogo).
  // Y con RabbitMQ, que es donde `stockEvents` se usa en los DOS sentidos sobre el mismo
  // broker: publicamos en él y nos suscribimos a él. Esa combinación renderiza la tabla
  // PHYSICAL_OF, la espera al drenaje del outbox y el vacío propio del broker — tres
  // secciones que en las filas de Kafka no las tokeniza nadie, y las tres se tocaron
  // arreglando lo que reportó una corrida en vivo.
  ['stock-reservation', { broker: 'rabbitmq' }],
  ['inspection-reports', {}],
  // La silueta documental TRANSVERSAL: seguridad, caché, storage, clientes salientes
  // e idempotencia de petición sobre Mongo. Dos brokers porque su listener y su relay
  // son los de la rama documental, que no comparten código con los de la relacional.
  ['asset-vault', { broker: 'kafka' }],
  ['asset-vault', { broker: 'snssqs' }],
  // Y con Cognito, que es la ÚNICA combinación que renderiza las dos variantes propias
  // de ese proveedor: el corte del prefijo de scope en el converter y el filtro de
  // audiencia que mira el scope en vez de `aud`. Sin esta fila, ese Java no lo tokeniza
  // nadie — y es Java emitido por plantilla, que es justo donde se cuela un paréntesis.
  ['asset-vault', { broker: 'kafka', auth: 'cognito' }],
  // Y las personas contra el emulador (incremento 4.3 de PLAN-PROVEEDOR-IDENTIDAD.md): la identidad en un claim que el
  // proveedor no da de serie y en el `sub`. El titular del alcance ya lo trae la fila de asset-vault.
  ['shop-api', { auth: 'cognito' }],
  ['conduit', { auth: 'cognito' }],
  ['product-catalog', {}],
  // La silueta del correo: la ÚNICA que renderiza la sección de buzón de
  // AbstractFlowIT, el adaptador SMTP, el motor de plantillas y el appendix de
  // índices condicionados. Sin esta fila, todo ese Java no lo tokeniza nadie.
  ['notification-mailer', { broker: 'kafka' }],
  // La silueta del barrido con las DOS clases de reclamo: `queued` es una COLA y
  // `running` está EN VUELO, así que la misma operación genera el reclamo del lote y el
  // RESCATE con su cota temporal. Es la única fila que tokeniza ese Java —el @Modifying
  // condicional sobre el reloj, su @Value y los tres helpers del arnés—, que hasta ahora
  // no lo compilaba nadie: lo respaldaban solo comparaciones de cadenas.
  // El barrido cuyo reclamo build NO puede generar: dos estados en vuelo a la vez. Es la única
  // fixture que emite la nota del stub sin reclamo y el check pendiente del gate, y la que
  // destapó que ese check salía verde sobre el árbol recién generado.
  ['payout-runs', {}],
  // La identidad del llamante sacada de un CLAIM (`sub`) en vez de la credencial de un cliente
  // máquina: la única fila que renderiza `tokenAs(sub, claims)` del arnés y su alta de personas
  // por la API de administración de Keycloak (corrida user-profile, 2026-10-01).
  ['profile-directory', { auth: 'keycloak' }],
  ['job-dispatch', {}],
  // Y el mismo diseño sobre los tres motores que hasta ahora no declaraban su forma del reloj
  // ni la del uuid. Cada uno cambia el TEXTO que viaja dentro de los literales del arnés
  // —`CAST(… AS datetimeoffset)`, `HEXTORAW(REPLACE(…`, `SYSUTCDATETIME()`—, y oracle cambia
  // además la ESTRUCTURA: su sentencia no va por el argv sino por un archivo, así que emite un
  // `dbSql(...)` con el envoltorio multilínea dentro de un literal Java. Ahí es donde se pierde
  // un escape —pasó: el envoltorio salió con saltos de línea crudos y el literal sin cerrar—, y
  // estas tres filas son lo único que lo tokeniza sin JDK.
  ['job-dispatch', { database: 'mariadb' }],
  ['job-dispatch', { database: 'sqlserver' }],
  ['job-dispatch', { database: 'oracle' }],
  // Y su hermana documental: el modelo de persistencia es otra rama entera —espejo,
  // repositorios, reclamo por `findAndModify` y un arnés que habla `mongosh` en vez de
  // `psql`—, y el `mongoEval` del rescate lleva sus comillas escapadas dentro de un
  // literal Java. Tres niveles de plantilla es justo donde se pierde un escape, y eso no
  // lo distingue ningún `includes(...)`.
  ['job-dispatch-mongo', {}],
  // La otra mitad del par de la GUARDA del correo. Con el modelo documental el reclamo cambia
  // de forma entera —`findAndModify` con su `Criteria` en vez del UPDATE condicional con su
  // JPQL— y hasta que existió esta fixture esa rama se generaba a ciegas: solo la miraban
  // asserts de cadenas sobre un modelo parcheado en memoria.
  ['notification-mailer-mongo', { broker: 'kafka' }],
  // El plazo de negocio (DSL 2.26): el cronómetro con las sentencias de keel-core dentro de literales Java (las de MySQL
  // con su alias de fila), el rechazo tardío del dominio y el almacén documental con sus pipelines de $$NOW.
  ['verification-codes', {}],
  ['verification-codes', { database: 'mysql' }],
  ['verification-codes-mongo', {}],
  // Y todos los sujetos compartidos (keel-core/test/helpers/subjects.js), con el stack por defecto: las formas que ninguna
  // fixture declara y que compilan los otros tres generadores. El enum en la condición del relevo de una hija (G32) o la
  // operación programada con salida (G33) los tokeniza aquí cada `npm test`; javac los compila con `compile-check <nombre>`.
  ...SPRING_SUBJECTS.map((subject) => [subject.name, {}])
];

// El comprobador se comprueba a sí mismo. Un linter que solo sale en verde no
// distingue "no hay errores" de "no mira": estas cuatro pruebas son la evidencia
// afirmativa que su propia convención exige para toda aserción negativa.

test('el comprobador detecta llaves sin cerrar', () => {
  const { code } = stripLiteralsAndComments('class A { void f() { if (x) { } }');
  assert.ok(unbalanced(code)?.includes('sin cerrar'));
});

test('el comprobador detecta una cadena sin cerrar', () => {
  const { unterminated } = stripLiteralsAndComments('class A { String s = "roto;\n}');
  assert.equal(unterminated, 'literal de cadena sin cerrar');
});

test('el comprobador detecta un tipo usado sin import', () => {
  const source = 'package p;\n\nclass A {\n    private Base64 encoder;\n}\n';
  assert.deepEqual(missingImports(source, new Set()), ['Base64']);
  const withImport = 'package p;\n\nimport java.util.Base64;\n\nclass A {\n    private Base64 encoder;\n}\n';
  assert.deepEqual(missingImports(withImport, new Set()), []);
});

test('un text block no desincroniza el análisis', () => {
  // El caso real que lo destapó: `"""` leído como cadena vacía + comilla suelta hacía
  // salir el contenido del bloque como si fuera código, y el archivo entero quedaba
  // desalineado a partir de ahí.
  const source = 'package p;\n\nclass A {\n    String s = """\n        {"Content-Type": "x"}\n        """;\n    int n = 1;\n}\n';
  const { code, unterminated } = stripLiteralsAndComments(source);
  assert.equal(unterminated, null);
  assert.equal(unbalanced(code), null);
  assert.deepEqual(missingImports(source, new Set()), []);
});

for (const [fixture, stack] of MATRIX) {
  const label = `${fixture}${stack.broker ? ` (${stack.broker})` : ''}${stack.database ? ` / ${stack.database}` : ''}${stack.auth ? ` + ${stack.auth}` : ''}`;

  test(`${label}: todo .java generado está estructuralmente balanceado`, () => {
    const problems = [];
    for (const file of generatedJava(fixture, stack)) {
      const { code, unterminated } = stripLiteralsAndComments(file.source);
      if (unterminated) problems.push(`${file.path}: ${unterminated}`);
      const balanceError = unbalanced(code);
      if (balanceError) problems.push(`${file.path}: ${balanceError}`);
    }
    assert.deepEqual(problems, [], `estructura rota:\n  ${problems.join('\n  ')}`);
  });

  test(`${label}: ningún .java generado cita un tipo sin import`, () => {
    const files = generatedJava(fixture, stack);
    // Tipos del propio proyecto. No se distingue por paquete a propósito: lo que este
    // check persigue es el tipo del JDK o del framework usado sin import (el error de
    // quien amplía el generador), no la higiene de imports entre paquetes propios —
    // que exigiría resolver herencia y tipos anidados sin tener el classpath.
    const projectTypes = new Set(files.flatMap((file) => file.types));
    const problems = [];
    for (const file of files) {
      const missing = missingImports(file.source, projectTypes);
      if (missing.length > 0) problems.push(`${file.path}: ${missing.join(', ')}`);
    }
    assert.deepEqual(problems, [], `tipos sin resolver:\n  ${problems.join('\n  ')}`);
  });
}
