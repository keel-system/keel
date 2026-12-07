#!/usr/bin/env node
// Conformidad EN VIVO del buzón de correo que emite `build`.
//
// Hermano de broker-check.js, con el mismo razonamiento detrás. El arnés consulta
// el buzón por HTTP con rutas, parámetros de búsqueda y nombres de campo que salen
// de `@keel-system/keel-core/src/lib/gen/mail-probes.js`, y nada de eso se ejecuta en `npm test`: la suite
// compara cadenas y `compile-check` compila, pero entre «compila» y «un escenario
// del pipeline lo prueba» no hay ninguna red. Un `query=` que la imagen no acepta,
// un campo que se llama `Subject` y no `subject`, una búsqueda que devuelve el
// resumen donde el Then espera el cuerpo: todo eso pasa los `includes(...)` y solo
// se ve contra un Mailpit de verdad, al precio de una corrida entera.
//
// **No arranca la aplicación**, a propósito y por la misma razón que broker-check:
// el `main` recién generado no compila (build deja TODOs para el agente). Lo que sí
// es 100 % de `build` es la lectura del buzón, y es exactamente donde vive el fallo.
// Para ejercitarla sin la app, el runner habla SMTP crudo por un socket: son cinco
// líneas de protocolo y evita añadir una dependencia al paquete.
//
// Los comandos y las rutas NO se escriben aquí: salen de `@keel-system/keel-core/src/lib/gen/mail-probes.js`,
// el mismo módulo del que el arnés renderiza su Java y del que el catálogo saca su
// sondeo y su purga. Un runner con rutas propias comprobaría que Mailpit responde,
// no que el generador acierta.
//
// Y el adaptador y el renderizador EMITIDOS, ejecutados con una prueba JUnit escrita en el proyecto (JDK y Gradle): MK-* los
// marcadores con una llave detrás o escapados (MARKER_CASES de keel-core) y MID-* el Message-ID propio, leído del buzón.
// Tres sabotajes, y con ellos el verde es que caigan EXACTAMENTE sus casos: `marker-brace`, `marker-escape` y `message-id`.
//
//   node packages/keel-spring/scripts/mail-check.js [fixture] [--keep] [--sabotage=<id>]
//   npm run mail-check --workspace packages/keel-spring
//
// Salidas: 0 todo OK · 1 hay fallos · 2 la infraestructura no levantó (sin veredicto).

import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadService } from '@keel-system/keel-core';
import { MARKER_CASES, MARKER_VARIABLES } from '@keel-system/keel-core/gen/mail-message';
import { TM_CASES, TM_SABOTAGES, TM_VARIABLES } from '@keel-system/keel-core/gen/template-markers';
import { MARKER_DESIGNS } from '../../keel-core/test/helpers/marker-designs.js';
import { scaffoldService } from '../src/scaffold/index.js';
import { tmpDir } from '../test/helpers/tmp.js';
import {
  HTTP_PORT,
  SMTP_PORT,
  SEARCH_PREFIX,
  SEARCH_LIMIT,
  searchSuffix,
  ROUTES,
  FIELDS,
  CHAOS_REJECT_CODE,
  CHAOS_REJECT_RECIPIENTS,
  CHAOS_OFF,
  REJECTED_DOMAIN
} from '@keel-system/keel-core/gen/mail-probes';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixturesDir = path.join(here, '..', '..', '..', 'fixtures', 'designs');

const args = process.argv.slice(2);
// Un sujeto de la gramática cerrada de marcadores (DSL 2.33, `mailer-markers`) se genera desde su fixture con el parche: el
// renderizador es MarkerTemplateRenderer y los casos del renderizador son los TM-* de keel-core.
const requested = args.find((arg) => !arg.startsWith('--')) ?? 'notification-mailer';
const markerDesign = MARKER_DESIGNS.find((design) => design.name === requested) ?? null;
const fixture = markerDesign?.from ?? requested;
const keep = args.includes('--keep');

// [archivo, texto, sustituto, casos que tienen que caer]. Conservan la forma: el proyecto sigue compilando.
const SABOTAGES = {
  'marker-brace': ['HandlebarsTemplateRenderer.java', '"]~}} }"', '"]}}}"', ['MK-1', 'MK-2', 'MK-3']],
  // El renderizador vuelve a reescribir un marcador escapado (\{{x}}): el correo dice {{[x]}}.
  'marker-escape': ['HandlebarsTemplateRenderer.java', String.raw`"(?<![{\\\\])`, String.raw`"(?<!\\{)`, ['MK-5', 'MK-6']],
  'message-id': ['SmtpMailSender.java', 'if (message.messageId() != null) {', 'if ("nadie".equals(message.messageId())) {', ['MID-1', 'MID-2']],
  // La gramática cerrada de marcadores (TM_SABOTAGES de keel-core), sobre el sujeto mailer-markers.
  // El patrón tal como lo escribe el Java emitido (JSON.stringify duplica las barras).
  'markers-tab': ['MarkerTemplateRenderer.java', String.raw`"\\{\\{ *(`, String.raw`"\\{\\{[ \t]*(`, TM_SABOTAGES['markers-tab'].breaks],
  // El valor insertado se vuelve a leer: el render se llama otra vez sobre su propio resultado.
  'markers-two-pass': [
    'MarkerTemplateRenderer.java',
    '        return out.toString();\n    }\n\n    @Override\n    public void compile',
    '        String once = out.toString();\n        return cacheKey == null ? once : render(part, null, once, variables);\n    }\n\n    @Override\n    public void compile',
    TM_SABOTAGES['markers-two-pass'].breaks
  ],
  'markers-no-escape': ['MarkerTemplateRenderer.java', 'if (part == Part.HTML) escapeHtml(text, out);', 'if (false) escapeHtml(text, out);', TM_SABOTAGES['markers-no-escape'].breaks]
};
const sabotage = args.find((arg) => arg.startsWith('--sabotage='))?.split('=')[1] ?? null;
if (sabotage && !SABOTAGES[sabotage]) {
  console.error(`Sabotaje desconocido: ${sabotage}. Los hay: ${Object.keys(SABOTAGES).join(', ')}.`);
  process.exit(2);
}

const API = `http://localhost:${HTTP_PORT}/api/v1`;

// ─── Procesos y compose (misma resolución que los scripts generados) ─────────

function run(command, commandArgs, options = {}) {
  const result = spawnSync(command, commandArgs, { encoding: 'utf8', ...options });
  return { status: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function resolveRuntime() {
  const preferred = process.env.CONTAINER_RUNTIME;
  for (const runtime of preferred ? [preferred] : ['docker', 'podman']) {
    if (run(runtime, ['--version']).status !== 0) continue;
    const frontends =
      runtime === 'podman'
        ? [
            { command: 'podman', prefix: ['compose'] },
            { command: 'podman-compose', prefix: [] }
          ]
        : [{ command: 'docker', prefix: ['compose'] }];
    return { runtime, frontends };
  }
  return null;
}

function composeUp(frontends, projectDir) {
  const failures = [];
  for (const frontend of frontends) {
    const result = run(frontend.command, [...frontend.prefix, '-f', 'infra/docker-compose.yaml', 'up', '-d', 'mailpit'], {
      cwd: projectDir
    });
    if (result.status === 0) return { frontend, log: result.stdout + result.stderr };
    failures.push(`${frontend.command}: ${(result.stderr || result.stdout).trim().split('\n').slice(-2).join(' ')}`);
  }
  return { frontend: null, log: failures.join('\n') };
}

// Sello del veredicto: cuándo se emitió y sobre QUÉ árbol. Sin él, un artefacto rojo de un
// borrador anterior es indistinguible de un veredicto recién emitido — que es exactamente lo que
// pasó con `mongo-check.json` el 2026-09-01: el rojo era de la versión de hace tres minutos.
function verdictStamp() {
  const head = run('git', ['rev-parse', '--short', 'HEAD']);
  const dirty = run('git', ['status', '--porcelain']);
  return {
    generatedAt: new Date().toISOString(),
    head: head.status === 0 ? head.stdout.trim() : null,
    dirty: dirty.status === 0 ? dirty.stdout.trim().length > 0 : null
  };
}

function composeDown(frontend, projectDir) {
  run(frontend.command, [...frontend.prefix, '-f', 'infra/docker-compose.yaml', 'down', '-v'], { cwd: projectDir });
}

// ─── SMTP crudo ──────────────────────────────────────────────────────────────
//
// Lo mínimo para que Mailpit acepte un mensaje: sin AUTH ni STARTTLS, que es como
// lo configura el fragmento `local`. Si esto dejara de funcionar, lo que estaría
// mal es la configuración del contenedor, no el runner — y ese también es un
// resultado útil.

function sendMail({ from, to, subject, html, text }) {
  // Uno o varios destinatarios: el rechazo SELECTIVO necesita los dos en la MISMA transacción.
  const recipients = Array.isArray(to) ? to : [to];
  return new Promise((resolve, reject) => {
    const boundary = 'keelcheck0000';
    const body = [
      `From: ${from}`,
      `To: ${recipients.join(', ')}`,
      `Subject: ${subject}`,
      'MIME-Version: 1.0',
      `Content-Type: multipart/alternative; boundary="${boundary}"`,
      '',
      `--${boundary}`,
      'Content-Type: text/plain; charset=UTF-8',
      '',
      text,
      `--${boundary}`,
      'Content-Type: text/html; charset=UTF-8',
      '',
      html,
      `--${boundary}--`,
      ''
    ].join('\r\n');

    const script = [
      'EHLO keel-check',
      `MAIL FROM:<${from}>`,
      ...recipients.map((recipient) => `RCPT TO:<${recipient}>`),
      'DATA',
      `${body}\r\n.`,
      'QUIT'
    ];

    const socket = net.createConnection({ host: 'localhost', port: SMTP_PORT });
    socket.setEncoding('utf8');
    socket.setTimeout(15000);
    let step = -1; // -1 = esperando el saludo del servidor
    let log = '';

    socket.on('data', (chunk) => {
      log += chunk;
      // El servidor puede mandar varias líneas por respuesta; solo la última sin
      // guion tras el código la cierra. Sin esta comprobación, el EHLO multilínea
      // haría avanzar el guion cuatro veces y el diálogo se desincronizaría.
      if (!/^\d{3} [^\n]*\r?\n$/m.test(chunk.split(/\r?\n/).filter(Boolean).slice(-1)[0] + '\n')) {
        const last = chunk.trimEnd().split(/\r?\n/).pop();
        if (/^\d{3}-/.test(last)) return;
      }
      step += 1;
      if (step >= script.length) return;
      socket.write(`${script[step]}\r\n`);
    });
    socket.on('timeout', () => {
      socket.destroy();
      reject(new Error(`SMTP sin respuesta en 15 s. Diálogo:\n${log}`));
    });
    socket.on('error', reject);
    socket.on('close', () => resolve(log));
  });
}

// ─── La API, por las MISMAS rutas que renderiza el arnés ─────────────────────

async function api(pathname) {
  const response = await fetch(API + pathname);
  if (!response.ok) throw new Error(`HTTP ${response.status} en ${pathname}: ${await response.text()}`);
  return response.json();
}

async function search(address, limit) {
  return api(SEARCH_PREFIX + encodeURIComponent(`to:${address}`) + searchSuffix(limit));
}

/**
 * Lee un campo por la MISMA ruta que el arnés pasa a JsonPath, sin traerse la
 * librería. El comodín tiene que seguir aplicando los segmentos que van detrás
 * (`$.messages[*].ID` son los ids, no los mensajes): un lector que se pare en el
 * comodín devuelve objetos donde se esperaban cadenas, y los escenarios que solo
 * miran la longitud pasan igual — es decir, el error se esconde justo donde más
 * daño hace.
 */
function read(json, jsonPath) {
  const segments = jsonPath.replace(/^\$\.?/, '').split('.');
  let current = json;
  for (let i = 0; i < segments.length; i += 1) {
    if (current == null) return undefined;
    const segment = segments[i];
    if (segment.endsWith('[*]')) {
      const items = current[segment.slice(0, -3)] ?? [];
      const rest = segments.slice(i + 1);
      return rest.length === 0 ? [...items] : items.map((item) => read(item, rest.join('.')));
    }
    const indexed = segment.match(/^(\w+)\[(\d+)\]$/);
    current = indexed ? (current[indexed[1]] ?? [])[Number(indexed[2])] : current[segment];
  }
  return current;
}

/** El mismo PUT que hacen relayRejectsRecipients()/relayAccepts() del arnés. */
async function chaos(json) {
  const response = await fetch(API + ROUTES.chaos(), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: json
  });
  if (!response.ok) throw new Error(`HTTP ${response.status} en ${ROUTES.chaos()}: ${await response.text()}`);
  return response.json();
}

async function purge() {
  const response = await fetch(API + ROUTES.messages(), { method: 'DELETE' });
  if (!response.ok) throw new Error(`No se pudo purgar el buzón: HTTP ${response.status}`);
}

async function waitForApi() {
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    try {
      await api(ROUTES.info());
      return true;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
  return false;
}

// ─── Escenarios ──────────────────────────────────────────────────────────────
//
// Cada uno ataca una clase de fallo que ningún test de cadenas puede ver.

// Lo que rompe al pasar por SMTP y por una URL: acentos, comillas y un signo que
// hay que codificar en el término de búsqueda.
const TRICKY_SUBJECT = 'Tu pedido A-1042 está confirmado — "gracias"';
const TRICKY_HTML = '<h1>Gracias por tu compra, Ana</h1><p>Total: 89,90 €</p>';
const TRICKY_TEXT = 'Gracias por tu compra, Ana.\r\nTotal: 89,90 €';
const ADDRESS = 'cliente+etiqueta@ejemplo.com';
const VOLUME_ADDRESS = 'volumen@ejemplo.com';
const OTHER_ADDRESS = 'otro@ejemplo.com';
const SENDER = 'pedidos@tutienda.com';
const REJECTED_ADDRESS = 'rebota@cliente.example';

async function scenarios() {
  const results = [];
  const check = async (id, title, fn) => {
    try {
      await fn();
      results.push({ id, title, ok: true, detail: '' });
      console.log(`  OK   ${id} ${title}`);
    } catch (error) {
      results.push({ id, title, ok: false, detail: error.message });
      console.log(`  KO   ${id} ${title} — ${error.message}`);
    }
  };

  await check('MAIL-1', 'la API responde y el buzón arranca vacío', async () => {
    await purge();
    const found = await search(ADDRESS);
    const ids = read(found, FIELDS.searchIds) ?? [];
    if (ids.length !== 0) throw new Error(`el buzón no está vacío tras purgar: ${ids.length} mensaje(s)`);
  });

  await check('MAIL-2', 'un mensaje entregado por SMTP aparece en la búsqueda por destinatario', async () => {
    await sendMail({ from: SENDER, to: ADDRESS, subject: TRICKY_SUBJECT, html: TRICKY_HTML, text: TRICKY_TEXT });
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      const ids = read(await search(ADDRESS), FIELDS.searchIds) ?? [];
      if (ids.length === 1) return;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    throw new Error('el mensaje no apareció en 10 s: la búsqueda del arnés no lo encontraría');
  });

  // La razón de ser de la segunda llamada del arnés: el listado NO trae el cuerpo.
  // Si esto fallara, todo Then sobre el contenido del correo estaría afirmando
  // sobre un resumen, y pasaría en verde con el correo equivocado.
  await check('MAIL-3', 'el detalle trae el asunto y las DOS partes del cuerpo, byte a byte', async () => {
    const ids = read(await search(ADDRESS), FIELDS.searchIds);
    const message = await api(ROUTES.message(ids[0]));
    const subject = read(message, FIELDS.subject);
    if (subject !== TRICKY_SUBJECT) throw new Error(`asunto alterado: ${JSON.stringify(subject)}`);
    const html = read(message, FIELDS.html) ?? '';
    if (!html.includes('89,90 €')) throw new Error(`el HTML no vuelve intacto: ${JSON.stringify(html.slice(0, 80))}`);
    const text = read(message, FIELDS.text) ?? '';
    if (!text.includes('89,90 €')) throw new Error(`la parte de texto no vuelve intacta: ${JSON.stringify(text.slice(0, 80))}`);
    if (html === text) throw new Error('HTML y texto llegan iguales: el multipart/alternative no se separó');
  });

  await check('MAIL-4', 'el remitente se lee por la ruta que usa el arnés', async () => {
    const ids = read(await search(ADDRESS), FIELDS.searchIds);
    const message = await api(ROUTES.message(ids[0]));
    const from = read(message, FIELDS.from);
    if (from !== SENDER) throw new Error(`remitente esperado ${SENDER}, leído ${JSON.stringify(from)}`);
  });

  // El Then de «no se duplicó». Sin esto, un segundo envío que la búsqueda no
  // contara dejaría pasar en verde el escenario de idempotencia sin probar nada.
  await check('MAIL-5', 'dos envíos al mismo destinatario se cuentan como dos', async () => {
    await sendMail({ from: SENDER, to: ADDRESS, subject: 'Segundo', html: '<p>2</p>', text: '2' });
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      const ids = read(await search(ADDRESS), FIELDS.searchIds) ?? [];
      if (ids.length === 2) return;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    throw new Error('la búsqueda no cuenta dos: el escenario de idempotencia no distinguiría uno de dos correos');
  });

  // El filtro tiene que discriminar de verdad. Un `search` que ignorase el término
  // devolvería el buzón entero y `assertNoMailTo` fallaría siempre — o peor, un
  // filtro demasiado laxo lo haría pasar siempre.
  await check('MAIL-6', 'la búsqueda discrimina por destinatario', async () => {
    const otros = read(await search('nadie@ejemplo.com'), FIELDS.searchIds) ?? [];
    if (otros.length !== 0) throw new Error(`la búsqueda devuelve ${otros.length} mensaje(s) de otro destinatario`);
  });

  // El techo de la búsqueda. `limit` recorta la LISTA de mensajes, y el arnés cuenta
  // por esa lista: sin mirar el conteo real, `mailCount` satura en el límite y
  // `awaitMailTo` no se puede satisfacer por encima de él por muchos correos que
  // entregue el servidor. Pasó tal cual en una corrida real, con un escenario de
  // volumen fallando con un conteo plano que ningún fix de aplicación podía superar.
  //
  // Se comprueba el MECANISMO con un límite explícito pequeño, no con 200 sockets: lo
  // que puede estar mal es la aritmética (leer el total y volver a pedir con él) y el
  // campo del que sale ese total, no la cifra concreta del techo.
  await check('MAIL-8', 'el conteo de la búsqueda es el de los que CASAN, no el del buzón entero', async () => {
    await purge();
    for (let i = 1; i <= 3; i += 1) {
      await sendMail({ from: SENDER, to: VOLUME_ADDRESS, subject: `Volumen ${i}`, html: `<p>${i}</p>`, text: `${i}` });
    }
    for (let i = 1; i <= 2; i += 1) {
      await sendMail({ from: SENDER, to: OTHER_ADDRESS, subject: `Otro ${i}`, html: `<p>${i}</p>`, text: `${i}` });
    }
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      const found = await search(VOLUME_ADDRESS);
      if ((read(found, FIELDS.searchIds) ?? []).length === 3) {
        const total = read(found, FIELDS.searchTotal);
        if (total !== 3) {
          throw new Error(
            `${FIELDS.searchTotal} vale ${JSON.stringify(total)} con 3 mensajes que casan y 5 en el buzón: ` +
              'no es el conteo de la búsqueda, así que repaginar con él pediría de más o de menos'
          );
        }
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    throw new Error('no llegaron los 3 mensajes de volumen en 10 s');
  });

  await check('MAIL-9', 'por encima del límite, el total permite repaginar y recuperarlos todos', async () => {
    const recortada = await search(VOLUME_ADDRESS, 2);
    const ids = read(recortada, FIELDS.searchIds) ?? [];
    if (ids.length !== 2) {
      throw new Error(`limit=2 devolvió ${ids.length} ids: el parámetro que el arnés emite no recorta la lista`);
    }
    const total = read(recortada, FIELDS.searchTotal);
    if (total !== 3) throw new Error(`el total de una respuesta recortada vale ${JSON.stringify(total)}, no 3`);
    // Exactamente lo que hace mailIdsTo cuando el total supera su techo.
    const completa = await search(VOLUME_ADDRESS, total);
    const todos = read(completa, FIELDS.searchIds) ?? [];
    if (todos.length !== 3) {
      throw new Error(`repaginar con limit=${total} devolvió ${todos.length} ids: el techo sigue ahí`);
    }
    if (SEARCH_LIMIT < 200) {
      throw new Error(`SEARCH_LIMIT=${SEARCH_LIMIT}: el techo por defecto quedó por debajo de una tanda de despacho`);
    }
  });

  await check('MAIL-10', `con el rechazo activo, el relay responde ${CHAOS_REJECT_CODE} al destinatario y no guarda nada`, async () => {
    // La primitiva del estado `failed` (hallazgo 5 de R9). Si la imagen no arrancó con chaos,
    // el PUT responde 400 y este caso lo dice; si el cuerpo no tiene la forma que la imagen
    // entiende, el relay sigue aceptando y el caso cae por el diálogo SMTP.
    await purge();
    await chaos(CHAOS_REJECT_RECIPIENTS);
    try {
      const log = await sendMail({ from: SENDER, to: REJECTED_ADDRESS, subject: 'rechazado', html: '<p>x</p>', text: 'x' });
      if (!new RegExp(`^${CHAOS_REJECT_CODE} `, 'm').test(log)) {
        throw new Error(`el RCPT no se rechazó con ${CHAOS_REJECT_CODE}. Diálogo:\n${log}`);
      }
      const ids = read(await search(REJECTED_ADDRESS), FIELDS.searchIds) ?? [];
      if (ids.length !== 0) throw new Error(`el relay rechazó pero guardó ${ids.length} mensaje(s)`);
    } finally {
      await chaos(CHAOS_OFF);
    }
  });

  await check('MAIL-11', 'apagado el rechazo, el relay vuelve a aceptar', async () => {
    // Sin esto, un flujo que activó el rechazo contaminaría a todos los siguientes: es lo que
    // hacen relayAccepts() y la purga de reset-db.sh, con el mismo cuerpo.
    await chaos(CHAOS_OFF);
    await sendMail({ from: SENDER, to: REJECTED_ADDRESS, subject: 'aceptado', html: '<p>y</p>', text: 'y' });
    const deadline = Date.now() + 10000;
    let ids = [];
    while (Date.now() < deadline && ids.length === 0) {
      ids = read(await search(REJECTED_ADDRESS), FIELDS.searchIds) ?? [];
      if (ids.length === 0) await new Promise((resolve) => setTimeout(resolve, 300));
    }
    if (ids.length !== 1) throw new Error(`esperaba 1 mensaje tras apagar el rechazo y hay ${ids.length}`);
  });

  await check('MAIL-12', `un destinatario de ${REJECTED_DOMAIN} se rechaza ÉL SOLO y el resto del envío llega`, async () => {
    // El rechazo SELECTIVO (corrida notifications, FL-DSP-021): lo que el chaos —todo o nada— no
    // da. Si el compose no lleva MP_SMTP_ALLOWED_RECIPIENTS, o la regex no casa como RE2, o casa
    // de más, este caso lo dice: el rechazado entra, o el aceptado no.
    await purge();
    await chaos(CHAOS_OFF);
    const rejected = `luis@${REJECTED_DOMAIN}`;
    const log = await sendMail({ from: SENDER, to: [OTHER_ADDRESS, rejected], subject: 'parcial', html: '<p>p</p>', text: 'p' });
    const replies = log.split(/\r?\n/).filter((line) => /^\d{3} /.test(line));
    // Saludo, EHLO, MAIL FROM y luego un RCPT por destinatario, en orden.
    const [okRcpt, rejectedRcpt] = replies.slice(3, 5);
    if (!/^250 /.test(okRcpt ?? '')) throw new Error(`el destinatario válido no se aceptó. Diálogo:\n${log}`);
    if (!/^5\d\d /.test(rejectedRcpt ?? '')) throw new Error(`${rejected} no se rechazó con un 5xx. Diálogo:\n${log}`);
    const deadline = Date.now() + 10000;
    let ids = [];
    while (Date.now() < deadline && ids.length === 0) {
      ids = read(await search(OTHER_ADDRESS), FIELDS.searchIds) ?? [];
      if (ids.length === 0) await new Promise((resolve) => setTimeout(resolve, 300));
    }
    if (ids.length !== 1) throw new Error(`el destinatario válido debía recibir 1 correo y tiene ${ids.length}`);
  });

  await check('MAIL-7', 'la purga deja el buzón vacío entre flujos', async () => {
    await purge();
    const ids = read(await search(ADDRESS), FIELDS.searchIds) ?? [];
    if (ids.length !== 0) throw new Error(`quedan ${ids.length} mensaje(s) tras purgar: un flujo leería los del anterior`);
  });

  return results;
}

// ─── Lo emitido, EJECUTADO ───────────────────────────────────────────────────

const ADAPTER_TEST = 'MailAdapterCheckTest';
const RENDERER = markerDesign ? 'MarkerTemplateRenderer' : 'HandlebarsTemplateRenderer';
const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? walk(path.join(dir, entry.name)) : [path.join(dir, entry.name)]));

/** La prueba JUnit: los marcadores se afirman en Java; los correos del Message-ID se mandan y los lee el runner del buzón. */
function adapterTest(sources) {
  const of = (name) => {
    const file = sources.find((candidate) => path.basename(candidate) === `${name}.java`);
    if (!file) throw new Error(`mail-check: no encuentro ${name}.java en el proyecto generado`);
    return fs.readFileSync(file, 'utf8');
  };
  const qualified = (name) => `${/^package\s+([\w.]+);/m.exec(of(name))[1]}.${name}`;
  // Los parámetros del adaptador, en el orden en que los emite build: el dominio del Message-ID lo pone cada caso.
  const params = [...of('SmtpMailSender').matchAll(/@Value\("[^"]*"\) String (\w+)/g)].map((match) => match[1]);
  const ctorArgs = params.map((name) => (name === 'messageIdDomain' ? 'domain' : name === 'configuredReplyTo' ? '"soporte@ejemplo.com"' : '"no-reply@ejemplo.com"'));
  const attachments = /List<Attachment> attachments/.test(of('MailMessage')) ? 'List.of(), ' : '';
  const message = (to, id) => `new MailMessage("app@remitente.test", null, List.of(${to}), List.of(), "x", "<p>x</p>", "x", ${attachments}Map.of(), ${id})`;
  const text = (value) => JSON.stringify(value);
  const tm = (entry) => `
    @Test
    void ${entry.id.replace('-', '')}() {
        ${entry.compiles ? `renderer.compile(${text(entry.source)});` : `assertThrows(TemplateRenderException.class, () -> renderer.compile(${text(entry.source)}));`}
        assertEquals(List.of(${entry.names.map(text).join(', ')}), renderer.markers(${text(entry.source)}));
        Map<String, Object> values = Map.of(${Object.entries(TM_VARIABLES).flat().map(text).join(', ')});
        assertEquals(${text(entry.text)}, renderer.render(TemplateRenderer.Part.TEXT, ${text(entry.id)}, ${text(entry.source)}, values));
        assertEquals(${text(entry.text)}, renderer.render(TemplateRenderer.Part.SUBJECT, ${text(entry.id)}, ${text(entry.source)}, values));
        assertEquals(${text(entry.html)}, renderer.render(TemplateRenderer.Part.HTML, ${text(entry.id)}, ${text(entry.source)}, values));
    }
`;
  const marker = (entry) => `
    @Test
    void ${entry.id.replace('-', '')}() {
        renderer.compile(${text(entry.source)});
        assertEquals(${text(entry.text)}, renderer.render(TemplateRenderer.Part.TEXT, ${text(entry.id)}, ${text(entry.source)}, Map.of(${Object.entries(MARKER_VARIABLES).flat().map(text).join(', ')})));
    }
`;
  return `package mailcheck;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

import ${qualified('MailMessage')};
import ${qualified('TemplateRenderer')};
import ${qualified(RENDERER)};${markerDesign ? `
import ${qualified('TemplateRenderException')};` : ''}
import ${qualified('SmtpMailSender')};
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.springframework.mail.javamail.JavaMailSenderImpl;

class ${ADAPTER_TEST} {

    private final TemplateRenderer renderer = new ${RENDERER}();

    private static SmtpMailSender sender(String domain) {
        JavaMailSenderImpl javaMailSender = new JavaMailSenderImpl();
        javaMailSender.setHost("localhost");
        javaMailSender.setPort(${SMTP_PORT});
        return new SmtpMailSender(${['javaMailSender', ...ctorArgs].join(', ')});
    }
${markerDesign ? TM_CASES.map(tm).join('') : MARKER_CASES.map(marker).join('')}
    @Test
    void envia() {
        sender("").send(${message('"mid1@ejemplo.com"', '"id-0001"')});
        sender("despliegue.test").send(${message('"mid2@ejemplo.com"', '"id-0002"')});
    }

    @Test
    void MID3() {
        for (String invalid : List.of("a@b", "a b", "a\\r\\nBcc: x", "")) {
            assertThrows(IllegalArgumentException.class, () -> ${message('"x@ejemplo.com"', 'invalid')});
        }
    }
}
`;
}

/** Ejecuta la prueba y devuelve los casos MK-* y MID-* con la forma de los escenarios. */
async function adapterScenarios(projectDir) {
  const sources = walk(path.join(projectDir, 'src/main/java'));
  if (sabotage) {
    const [name, from, to] = SABOTAGES[sabotage];
    const file = sources.find((candidate) => path.basename(candidate) === name);
    const source = fs.readFileSync(file, 'utf8');
    if (!source.includes(from)) throw new Error(`sabotaje ${sabotage}: ${name} ya no tiene la forma que rompe`);
    fs.writeFileSync(file, source.replace(from, to));
  }
  const dir = path.join(projectDir, 'src/test/java/mailcheck');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${ADAPTER_TEST}.java`), adapterTest(sources));
  const gradle = run('sh', ['gradlew', 'test', '--tests', `*${ADAPTER_TEST}`, '--console=plain', '--no-daemon'], { cwd: projectDir });
  const reports = path.join(projectDir, 'build/test-results/test');
  const report = fs.existsSync(reports) ? fs.readdirSync(reports).find((name) => name.includes(ADAPTER_TEST)) : null;
  if (!report) throw new Error(`la prueba del adaptador no se ejecutó:\n${(gradle.stdout + gradle.stderr).split('\n').slice(-30).join('\n')}`);
  const xml = fs.readFileSync(path.join(reports, report), 'utf8');
  const failure = (name) => {
    const body = new RegExp(`<testcase name="${name}\\(\\)"[^>]*?(/>|>([\\s\\S]*?)</testcase>)`).exec(xml);
    if (!body) return 'no se ejecutó';
    return /<failure message="([^"]*)"/.exec(body[2] ?? '')?.[1].slice(0, 200) ?? null;
  };
  const found = [];
  const add = (id, title, detail) => {
    found.push({ id, title, ok: !detail, detail: detail ?? '' });
    console.log(`  ${detail ? 'KO  ' : 'OK  '} ${id} ${title}${detail ? ` — ${detail}` : ''}`);
  };
  for (const { id, source } of markerDesign ? TM_CASES : MARKER_CASES) add(id, `el renderizador compila y escribe ${source}`, failure(id.replace('-', '')));
  const sent = failure('envia');
  for (const [id, title, address, expected] of [
    ['MID-1', 'el Message-ID propio lleva el dominio del remitente', 'mid1@ejemplo.com', 'id-0001@remitente.test'],
    ['MID-2', 'con mail.message-id-domain, el dominio es el del despliegue', 'mid2@ejemplo.com', 'id-0002@despliegue.test']
  ]) {
    const ids = sent ? [] : (read(await search(address), FIELDS.searchIds) ?? []);
    const actual = ids.length === 0 ? (sent ?? 'no llegó el correo') : (await api(ROUTES.message(ids[0]))).MessageID;
    add(id, title, actual === expected ? null : `esperaba ${expected}, llegó ${actual}`);
  }
  add('MID-3', 'una parte local inválida se rechaza al construir', failure('MID3'));
  return found;
}

// ─── Entrada ─────────────────────────────────────────────────────────────────

if (!fs.existsSync(path.join(fixturesDir, fixture, 'service.keel.yaml'))) {
  console.error(`No existe la fixture '${fixture}' en ${fixturesDir}`);
  process.exit(2);
}

const service = loadService(path.join(fixturesDir, fixture));
if (service.errors.length > 0) {
  console.error(`La fixture '${fixture}' no carga: ${service.errors.join(' | ')}`);
  process.exit(2);
}
if (!service.layers.mail) {
  console.error(`La fixture '${fixture}' no declara capa mail: no hay buzón que comprobar.`);
  process.exit(2);
}

const runtimeInfo = resolveRuntime();
if (!runtimeInfo) {
  console.error('No hay docker ni podman utilizable en el PATH. Este check los necesita; el resto de la suite no.');
  process.exit(2);
}

const workspace = tmpDir('keel-mail-check-');
let frontend = null;
let projectDir = null;
let results = [];
let fatal = null;

try {
  const layers = structuredClone(service.layers);
  if (markerDesign) markerDesign.mutate(layers);
  scaffoldService({ manifest: service.manifest, layers, workspace, force: true });
  const projectName = fs
    .readdirSync(path.join(workspace, 'services'), { withFileTypes: true })
    .find((entry) => entry.isDirectory()).name;
  projectDir = path.join(workspace, 'services', projectName);

  process.stdout.write('levantando el buzón… ');
  const up = composeUp(runtimeInfo.frontends, projectDir);
  if (!up.frontend) {
    console.error(`\nno levanta:\n${up.log}`);
    process.exit(2);
  }
  frontend = up.frontend;
  console.log(`OK (${up.frontend.command})`);

  if (!(await waitForApi())) {
    console.error(`La API no respondió en 60 s en ${API}.`);
    fatal = 'la API del buzón no arrancó';
  } else {
    results = await scenarios();
    results.push(...(await adapterScenarios(projectDir)));
  }
} finally {
  if (frontend && projectDir && !keep) composeDown(frontend, projectDir);
  if (keep && projectDir) console.log(`  (--keep) proyecto en ${projectDir}`);
}

console.log('\nMatriz de escenarios');
for (const result of results) console.log(`  ${result.id}  ${result.ok ? 'OK' : 'KO'}  ${result.title}`);

fs.writeFileSync(
  path.join(process.cwd(), 'mail-check.json'),
  JSON.stringify({ ...verdictStamp(), fixture, results, fatal }, null, 2),
  'utf8'
);

if (fatal) process.exit(2);
if (sabotage) {
  const expected = [...SABOTAGES[sabotage][3]].sort().join(', ');
  const red = results.filter((result) => !result.ok).map((result) => result.id).sort().join(', ');
  console.log(`  sabotaje ${sabotage}: ${expected === red ? 'cae exactamente en' : 'NO cae exactamente en'} ${expected}${expected === red ? '' : ` (cayeron: ${red || 'ninguno'})`}`);
  process.exit(expected === red ? 0 : 1);
}
process.exit(results.some((result) => !result.ok) ? 1 : 0);
