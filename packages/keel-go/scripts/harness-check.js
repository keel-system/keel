#!/usr/bin/env node
// Ejercita el ARNÉS DE INTEGRACIÓN que emite keel-go contra su infraestructura real.
//
// Por qué no está en `npm test`: necesita Go, red (proxy.golang.org la primera vez), podman o docker, y tarda minutos.
// La suite del paquete compara el texto emitido y ejecuta el awk de la matriz contra un XML fabricado; esto es lo único
// que dice que la cadena entera funciona: que `infra/up.sh` levanta lo que el diseño pide, que `validate-infra.sh` lo
// ve listo, que el arnés compila y arranca el servidor como proceso contra esa base, que `reset-db.sh` vacía los datos
// y RESPETA el historial de goose, que gotestsum escribe el XML que `score-scenarios.sh` sabe leer, y que cada desenlace
// sale con su código y su evidencia.
//
//   node packages/keel-go/scripts/harness-check.js [--keep] [--database=mysql]
//   npm run harness-check --workspace packages/keel-go
//
// --database=mysql genera el proyecto sobre MySQL: la misma cadena con su CLI y su reset.
//
// Las pruebas de flujo son SONDAS escritas aquí (los handlers del proyecto recién generado fallan con
// ErrNotImplemented): una que pasa, una que falla a propósito, una que entra en pánico, una cuyo flujo no llega a
// arrancar, una que comprueba el orden de los escenarios y una que rompe la caja negra. Cada una afirma un desenlace
// distinto del script. Es el gemelo del harness-check de keel-dotnet y keel-nest.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { makeWorkspace, mountDesign, runCommand, GO_READY_DESIGN } from '../test/helpers/workspace.js';
import { build } from '../src/commands/build.js';
import { resolveRuntime } from '../../keel-nest/scripts/lib/database-container.js';
import { MIGRATIONS_TABLE } from '../src/scaffold/infra.js';

const keep = process.argv.includes('--keep');
const isWindows = process.platform === 'win32';
const results = [];

// Los sabotajes: cada uno rompe UNA pieza de lo emitido conservando su forma, y tiene que tumbar exactamente los pasos
// de `expect` (por el principio de su nombre). Se aplican al proyecto ya generado; si el texto que buscan no está, el
// sabotaje no se aplica y el script lo dice en vez de dar un verde falso.
const SABOTAGES = {
  // El reset trunca también el historial de goose. Medido (2026-10-30): no hace falta la sonda del reset para verlo. El
  // humo resetea, y el servidor de la invocación siguiente (la suite) ya no ARRANCA: goose reaplica la baseline sobre
  // tablas que existen. Todos los flujos salen OMITIDOS con «el servidor no arrancó», que es el fallo real que la regla
  // evita, y caen todos los pasos que esperan un escenario ejecutado.
  history: {
    file: 'infra/reset-db.sh',
    from: MIGRATIONS_TABLE,
    to: 'keel_otra_tabla',
    all: true,
    expect: [
      'score: un escenario en verde sale OK',
      'el reset conserva los recurrentes del cronómetro',
      'score: los escenarios de un flujo corren en el orden escrito',
      'score: el que falla sale FALLO',
      'score: un pánico es el FALLO',
      'score: y lo nombra como arnés roto',
      'score: un id FL-* que el documento no declara',
      'score: con algo que arbitrar sale con 1',
      'la evidencia del fallo lleva escenario',
      'la evidencia es la del PRIMER fallo',
      'la evidencia del pánico',
      'el flujo que no arranca deja TestProbeInit-init.json',
      'score: todo en verde sale con 0',
      // Los tres de arriba que no estaban en la lista original, y este, piden un servidor vivo.
      'el servidor muere con el arnés'
    ]
  },
  // Un flujo que no arrancó deja correr sus escenarios: salen OK (o en rojo por la causa del arranque) en vez de OMITIDOS.
  skip: {
    file: 'tests/integration/flow_test.go',
    from: '\t\tif f.failure != "" {\n\t\t\tt.Skipf("el flujo no llegó a arrancar: %s", f.failure)\n\t\t}\n',
    to: '',
    expect: ['score: el flujo que no arranca deja sus casos OMITIDOS', 'score: un id FL-* que el documento no declara']
  },
  // La evidencia sin el intercambio: el árbitro tendría que reproducir el escenario a mano.
  capture: {
    file: 'tests/integration/harness_test.go',
    from: '\tgot.exchange = capture.recordExchange(sent, responseReport{Status: got.Status, Headers: flatten(response.Header, true), Body: got.Body})\n',
    to: '\t_ = sent\n',
    expect: ['la evidencia del fallo lleva escenario', 'la evidencia es la del PRIMER fallo']
  },
  // La evidencia vuelve a ser lo último: tras un fallo que no termina el escenario, la petición siguiente la pisa.
  evidence: {
    file: 'tests/integration/failure_capture_test.go',
    from: '\tif c.pinned != nil {\n\t\tevidence = *c.pinned\n\t}\n',
    to: '',
    expect: ['la evidencia es la del PRIMER fallo']
  },
  // El reset vuelve a vaciar keel_timer entera, como antes del inc. 8 del plan 2.26: sin recurrentes, FireTimer no tiene
  // qué adelantar y ningún barrido volvería a dispararse en la suite. Cae la sonda del cronómetro y lo que la arrastra.
  'reset-timer': {
    file: 'infra/reset-db.sh',
    from: /, (?:'\\''|")keel_timer(?:'\\''|")\)/,
    to: ')',
    expect: ['score: un escenario en verde sale OK', 'el reset conserva los recurrentes del cronómetro', 'score: un id FL-* que el documento no declara', 'score: un flujo que no arranca y ningún FALLO', 'score: todo en verde sale con 0']
  },
  // El servidor deja de contar: un Then de coste pasaría siempre.
  statements: {
    file: 'internal/platform/statements/statements.go',
    from: '\tc.statements.Add(1)\n',
    to: '',
    expect: ['score: un escenario en verde sale OK', 'score: un id FL-* que el documento no declara', 'score: un flujo que no arranca y ningún FALLO', 'score: todo en verde sale con 0']
  },
  // El servidor no sabe que lo lanzó el arnés: si la suite muere sin pasar por TestMain, se queda huérfano con la cola y
  // la base (corrida notifications-go, 2026-12-03).
  // StopDatabase pregunta por el contenedor en vez de pararlo (G31, corrida notifications-dotnet 2026-12-03): la palanca
  // del almacén indisponible no pararía nada y el escenario que la usa no mediría lo que dice.
  'db-lever': {
    file: 'tests/integration/infra_levers_test.go',
    from: '[]string{"stop", databaseContainer}',
    to: '[]string{"inspect", databaseContainer}',
    expect: ['la palanca de la base la para y la devuelve', 'score: un id FL-* que el documento no declara', 'score: un flujo que no arranca y ningún FALLO', 'score: todo en verde sale con 0']
  },
  orphan: {
    file: 'tests/integration/server_test.go',
    from: ', "KEEL_FLOW_PARENT=stdin"',
    to: '',
    expect: ['el servidor muere con el arnés']
  }
};
const sabotageId = process.argv.find((arg) => arg.startsWith('--sabotage='))?.split('=')[1] ?? null;
const sabotage = sabotageId ? SABOTAGES[sabotageId] : null;
if (sabotageId && !sabotage) {
  console.error(`Sabotaje desconocido: ${sabotageId}. Los que hay: ${Object.keys(SABOTAGES).join(', ')}.`);
  process.exit(2);
}

function step(name, ok, detail = '') {
  results.push({ name, ok });
  console.log(`${ok ? 'OK   ' : 'FALLA'} ${name}${detail ? ` — ${detail}` : ''}`);
  return ok;
}

function bashExecutable() {
  if (process.env.BASH_EXECUTABLE) return process.env.BASH_EXECUTABLE;
  if (isWindows) {
    for (const candidate of [
      process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'Git', 'bin', 'bash.exe'),
      process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs', 'Git', 'bin', 'bash.exe')
    ]) {
      if (candidate && fs.existsSync(candidate)) return candidate;
    }
  }
  return 'bash';
}

const runtime = resolveRuntime();
if (!runtime) {
  console.error('harness-check necesita podman o docker en marcha.');
  process.exit(2);
}
const env = { ...process.env, CONTAINER_RUNTIME: runtime };

function bash(projectDir, script, args = []) {
  const result = spawnSync(bashExecutable(), [script, ...args], { cwd: projectDir, encoding: 'utf8', env, maxBuffer: 64 * 1024 * 1024 });
  return { status: result.status, output: `${result.stdout ?? ''}${result.stderr ?? ''}` };
}

function go(projectDir, args) {
  const result = spawnSync('go', args, { cwd: projectDir, encoding: 'utf8', env, maxBuffer: 64 * 1024 * 1024 });
  return { ok: result.status === 0, output: `${result.stdout ?? ''}${result.stderr ?? ''}` };
}

const engine = process.argv.find((arg) => arg.startsWith('--database='))?.split('=')[1] ?? 'postgresql';
// Un plazo de una entidad que no existe, para la sonda del cronómetro: el reset tiene que llevárselo.
const uuidLiteral = (id) => (engine === 'mysql' ? `UUID_TO_BIN('${id}')` : `'${id}'`);
const timerProbeInsert = `INSERT INTO keel_timer (id, kind, entity_id, due_at, attempts) VALUES (${uuidLiteral('11111111-1111-4111-8111-111111111111')}, 'deadline:Probe.pending', ${uuidLiteral('22222222-2222-4222-8222-222222222222')}, ${engine === 'mysql' ? 'UTC_TIMESTAMP(6)' : 'current_timestamp'}, 0)`;
const workspace = makeWorkspace('keel-go-harness-');
mountDesign(workspace, GO_READY_DESIGN.name, GO_READY_DESIGN);
const projectDir = path.join(workspace, 'services', `${GO_READY_DESIGN.name}-go`);
if (engine !== 'postgresql') {
  // El motor, en el keel-stack.json del proyecto: build lo lee antes de preguntar.
  fs.mkdirSync(projectDir, { recursive: true });
  fs.writeFileSync(path.join(projectDir, 'keel-stack.json'), JSON.stringify({ database: engine }));
}
const generated = await runCommand(workspace, build, `specs/${GO_READY_DESIGN.name}`, { defaults: true, acceptUnready: true });
if (!step('build genera el proyecto', generated.exitCode === undefined && fs.existsSync(projectDir), generated.exitCode ? generated.output : '')) {
  process.exit(1);
}
// La lectura de un caso de uso, lo que escribiría el agente: recién generado no hay ningún handler que llegue a la base, y
// la cuenta de sentencias (FL-PROBE-001-F) tiene que medir una petición de verdad, por el cableado de `run`.
const readingHandler = path.join(projectDir, 'internal', 'application', 'activate_product_command_handler.go');
fs.writeFileSync(
  readingHandler,
  fs.readFileSync(readingHandler, 'utf8').replace(
    '\treturn fmt.Errorf("%w: %s", ErrNotImplemented, "activateProduct")',
    '\tif _, found, err := h.productRepository.FindByID(ctx, cmd.ID); err != nil {\n\t\treturn err\n\t} else if !found {\n\t\treturn domain.Errorf(domain.ErrProductNotFound, "no existe")\n\t}\n\treturn fmt.Errorf("%w: %s", ErrNotImplemented, "activateProduct")'
  )
);
const tidy = go(projectDir, ['mod', 'tidy']);
if (!step('go mod tidy', tidy.ok, tidy.ok ? '' : tidy.output.slice(-1200))) process.exit(1);
const module = /^module\s+(\S+)/m.exec(fs.readFileSync(path.join(projectDir, 'go.mod'), 'utf8'))[1];
if (sabotage) {
  const target = path.join(projectDir, sabotage.file);
  const text = fs.readFileSync(target, 'utf8');
  if (typeof sabotage.from === 'string' ? !text.includes(sabotage.from) : !sabotage.from.test(text)) {
    console.error(`El sabotaje ${sabotageId} no se aplica a lo emitido hoy: ${sabotage.file} ya no contiene lo que busca.`);
    process.exit(2);
  }
  fs.writeFileSync(target, sabotage.all ? text.replaceAll(sabotage.from, sabotage.to) : text.replace(sabotage.from, sabotage.to));
  console.log(`(sabotaje: ${sabotageId})`);
}

// ── go test ./... en la raíz NO ejecuta las pruebas de flujo: necesitan infra/ ──
const unit = go(projectDir, ['test', '-count=1', './...']);
step('go test ./... pasa sin infraestructura y no ejecuta las pruebas de flujo', unit.ok && !/tests\/integration/.test(unit.output), unit.ok ? '' : unit.output.slice(-1200));

const flowsDir = path.join(projectDir, 'tests', 'integration');
const probe = (name, body) => fs.writeFileSync(path.join(flowsDir, `${name}_test.go`), `//go:build integration\n\npackage integration\n${body}`);
const unprobe = (name) => fs.rmSync(path.join(flowsDir, `${name}_test.go`), { force: true });

// ── La caja negra: un flujo que importa un paquete del servicio ──
probe(
  'probe_import_flow',
  `
import (
	"testing"

	"${module}/internal/domain"
)

func TestProbeImport(t *testing.T) {
	f := StartFlow(t, nil)
	f.Scenario("FL-PROBE-009-A: nombra el dominio", func(s *Scenario) {
		_ = domain.ErrInvalidValue
	})
}
`
);
const blind = bash(projectDir, 'infra/check-flows.sh');
step('check-flows.sh sale en rojo si una prueba de flujo importa un paquete del servicio', blind.status === 1 && /Caja negra rota/.test(blind.output) && /internal\/domain/.test(blind.output), `código ${blind.status}: ${blind.output.slice(-400)}`);
unprobe('probe_import_flow');

// ── El gate del agente de pruebas: compila SOLO las pruebas de flujo ──
probe('probe_types_flow', '\nfunc TestProbeTypes(t *testing.T) {\n\tvar n int = "texto"\n\t_ = n\n}\n');
const typesRed = bash(projectDir, 'infra/check-flows.sh');
step('check-flows.sh sale en rojo con una prueba de flujo que no compila', typesRed.status === 1 && /probe_types_flow_test\.go/.test(typesRed.output), `código ${typesRed.status}: ${typesRed.output.slice(-400)}`);
unprobe('probe_types_flow');
// Un error en internal/ (el agente de código a medio trabajo) no es de las pruebas: no las pone en rojo.
const domainDoc = path.join(projectDir, 'internal', 'domain', 'doc.go');
const domainSource = fs.readFileSync(domainDoc, 'utf8');
const broken = `${domainSource}\nvar roto int = "internal a medio escribir"\n`;
fs.writeFileSync(domainDoc, broken);
const flowsSrc = bash(projectDir, 'infra/check-flows.sh');
fs.writeFileSync(domainDoc, domainSource);
step('check-flows.sh no se pone rojo por un error en internal/', flowsSrc.status === 0, `código ${flowsSrc.status}: ${flowsSrc.output.slice(-400)}`);
const flowsGreen = bash(projectDir, 'infra/check-flows.sh');
step('check-flows.sh en verde sobre el proyecto recién generado', flowsGreen.status === 0, flowsGreen.output.slice(-400));

// ── La infraestructura, con sus propios scripts ──
const up = bash(projectDir, 'infra/up.sh');
if (!step('bash infra/up.sh', up.status === 0, up.status === 0 ? '' : up.output.slice(-1200))) process.exit(1);
try {
  const validate = bash(projectDir, 'infra/validate-infra.sh');
  step('bash infra/validate-infra.sh', validate.status === 0, validate.status === 0 ? '' : validate.output.slice(-1200));
  // El realm de prueba lo siembra init-keycloak.sh tras cada up.sh, como dice el README: sin él, el humo cae en SMOKE-4/5
  // y ninguna suite llega a ejecutarse.
  if (fs.existsSync(path.join(projectDir, 'infra', 'init-keycloak.sh'))) {
    const seeded = bash(projectDir, 'infra/init-keycloak.sh');
    step('bash infra/init-keycloak.sh siembra el realm de prueba', seeded.status === 0, seeded.status === 0 ? '' : seeded.output.slice(-1200));
  }

  // La credencial de las sondas: con seguridad, la autorización se decide ANTES de enrutar, así que un camino sin ella es
  // 401 y la sonda mediría la seguridad en vez de la API. Es la misma que lleva el humo (la regla de cierre), leída de lo
  // que emitió build para no tener una segunda fuente.
  const smokeSource = fs.readFileSync(path.join(flowsDir, 'harness_smoke_test.go'), 'utf8');
  const credential = /keel-smoke-ruta-inexistente", (.+?), http\.Header\{"X-Correlation-Id"/.exec(smokeSource)?.[1] ?? null;
  probe(
    'probe_auth',
    `
import "net/http"

// probeAuth es la credencial con la que las sondas piden a la API${credential ? '' : ' (el diseño no tiene seguridad: ninguna)'}.
func probeAuth(s *Scenario) http.Header {
	${credential ? `return ${credential}` : '_ = s\n\treturn nil'}
}
`
  );
  // Una que pasa, y que además mide el reset contra la base real: vacía los datos y respeta el historial de goose,
  // que el servidor llenó al arrancar.
  probe(
    'probe_ok_flow',
    `
import (
	"net/http"
	"strings"
	"testing"
	"time"
)

func TestProbeOk(t *testing.T) {
	f := StartFlow(t, nil)
	f.Scenario("FL-PROBE-001-A: una ruta inexistente responde 404 con ErrorResponse", func(s *Scenario) {
		got := s.Get(RouteBase+"/keel-probe", probeAuth(s))
		s.ExpectStatus(got, 404)
		// Las piezas de aserción del arnés: el JSON estricto con la forma de lo generado.
		s.AssertJSON(\`{"timestamp":"<instant>","status":404,"error":"Not Found","code":null,"message":"Recurso no encontrado","details":null,"correlationId":"<uuid>"}\`, got)
	})
	f.Scenario("FL-PROBE-001-B: el reset vacía los datos y respeta el historial de migraciones", func(s *Scenario) {
		history := strings.TrimSpace(s.Db("SELECT count(*) FROM ${MIGRATIONS_TABLE}"))
		if history == "0" {
			s.Fatal("el servidor no dejó historial de goose al arrancar")
		}
		s.Db("CREATE TABLE IF NOT EXISTS keel_probe (id int)")
		s.Db("INSERT INTO keel_probe VALUES (1)")
		s.ResetState()
		if got := strings.TrimSpace(s.Db("SELECT count(*) FROM keel_probe")); got != "0" {
			s.Errorf("keel_probe tiene %s filas tras el reset", got)
		}
		if got := strings.TrimSpace(s.Db("SELECT count(*) FROM ${MIGRATIONS_TABLE}")); got != history {
			s.Errorf("el historial de goose pasó de %s a %s filas con el reset", history, got)
		}
		s.Db("DROP TABLE keel_probe")
	})
	// AssertJSON compara las cadenas por su VALOR (el escape no es contrato) y los números por su TEXTO.
	f.Scenario("FL-PROBE-001-C: AssertJSON compara las cadenas por su valor y los números por su texto", func(s *Scenario) {
		literal := &Response{Status: 200, Body: \`{"motivo":"sin respuesta del almacén","importe":2.50}\`}
		s.AssertJSON(\`{"motivo":"sin respuesta del almac\\u00e9n","importe":2.50}\`, literal)
		if len(jsonMismatches(\`{"motivo":"sin respuesta del almacen","importe":2.50}\`, literal.Body)) == 0 {
			s.Error("una cadena distinta casó")
		}
		if len(jsonMismatches(\`{"motivo":"sin respuesta del almacén","importe":2.5}\`, literal.Body)) == 0 {
			s.Error("2.5 casó con 2.50")
		}
		if len(jsonMismatches(\`{"motivo":"sin respuesta del almacén"}\`, literal.Body)) == 0 {
			s.Error("una clave de más casó")
		}
	})
	// ExchangeAll: las peticiones a la vez, con las respuestas en el orden en que se pidieron.
	f.Scenario("FL-PROBE-001-D: ExchangeAll lanza las peticiones a la vez y devuelve cada respuesta en su sitio", func(s *Scenario) {
		got := s.ExchangeAll(
			Request{Method: "GET", Path: RouteBase + "/keel-probe", Headers: probeAuth(s)},
			Request{Method: "GET", Path: "/livez"},
			Request{Method: "GET", Path: RouteBase + "/keel-probe-2", Headers: probeAuth(s)},
		)
		if len(got) != 3 || got[0].Status != 404 || got[1].Status != 200 || got[2].Status != 404 {
			s.Fatalf("respuestas fuera de su sitio: %v", got)
		}
	})
	// La segunda réplica (11d): arranca en su puerto, recibe sus peticiones —sola y en ExchangeAll— y se para sin llevarse
	// el servidor del flujo; parada, deja de responder, y se puede volver a arrancar.
	// La cuenta de sentencias: una lectura real cuenta; una ruta que no llega a la base y leer la cuenta, no.
	f.Scenario("FL-PROBE-001-F: el servidor cuenta las sentencias de las peticiones", func(s *Scenario) {
		before := s.QueryCount()
		s.ExpectStatus(s.Get(RouteBase+"/keel-probe", probeAuth(s)), 404)
		if after := s.QueryCount(); after != before {
			s.Errorf("una ruta sin base contó %d sentencias", after-before)
		}
		reads := s.QueryExecutions()
		s.ExpectStatus(s.Post(RouteBase+"/products/00000000-0000-7000-8000-000000000000/activate", nil, probeAuth(s)), 404)
		if s.QueryCount() <= before {
			s.Error("una petición que lee de la base no contó ninguna sentencia")
		}
		if s.QueryExecutions() <= reads {
			s.Error("una petición que lee de la base no contó ninguna lectura")
		}
	})
	// El cronómetro (DSL 2.26, inc. 8): el reset conserva sus RECURRENTES —el reloj de la app, que solo los asegura al
	// arrancar: sin ellos ningún barrido volvería a dispararse en la suite— y borra sus plazos; y FireTimer adelanta un
	// recurrente que el sondeador de la app (otro proceso) recoge y rearma. product-catalog tiene cronómetro por sus purgas.
	f.Scenario("FL-PROBE-001-G: el reset conserva los recurrentes del cronómetro y FireTimer despierta al sondeador de la app", func(s *Scenario) {
		count := func(where string) string {
			return strings.TrimSpace(s.Db("SELECT count(*) FROM keel_timer WHERE " + where))
		}
		s.Eventually(func() bool { return count("kind = 'purge:keel_timer'") == "1" }, 20*time.Second, "la app no aseguró su recurrente al arrancar")
		s.Db(${JSON.stringify(timerProbeInsert)})
		s.ResetState()
		if got := count("kind = 'purge:keel_timer'"); got != "1" {
			s.Fatalf("tras el reset quedan %s recurrentes de la purga de keel_timer, quiero 1", got)
		}
		if got := count("kind = 'deadline:Probe.pending'"); got != "0" {
			s.Errorf("tras el reset quedan %s plazos, quiero 0", got)
		}
		s.FireTimer("purge:keel_timer")
		// El sondeador duerme como mucho timer.max-sleep-ms (30 s en local): lo recoge, lo ejecuta y lo rearma para su cron, en
		// el futuro. Se compara con la hora de la base, no con el valor de después de adelantarlo: no depende de quién llegue antes.
		s.Eventually(func() bool { return count("kind = 'purge:keel_timer' AND due_at > "+${JSON.stringify(engine === 'mysql' ? 'UTC_TIMESTAMP(6)' : 'current_timestamp')}) == "1" }, 45*time.Second, "el sondeador de la app no recogió el recurrente adelantado")
	})
	// La palanca del almacén indisponible (G31, corrida notifications-dotnet 2026-12-03): con la base parada, la sentencia
	// del arnés falla y la ruta que lee la base deja de responder su 404; levantada, el pool del servidor reconecta solo. La
	// ruta es la de FL-PROBE-001-F: activar un id que no existe lee la base sin pasar por un handler del agente.
	f.Scenario("FL-PROBE-001-H: StopDatabase para la base y StartDatabase la devuelve con el servidor reconectado", func(s *Scenario) {
		route := RouteBase + "/products/00000000-0000-7000-8000-000000000000/activate"
		s.ExpectStatus(s.Post(route, nil, probeAuth(s)), 404)
		func() {
			defer s.StartDatabase()
			s.StopDatabase()
			if _, err := db(s.Context(), "SELECT 1"); err == nil {
				s.Error("con la base parada, la sentencia del arnés no falló")
			}
			if down := s.Post(route, nil, probeAuth(s)); down.Status < 500 {
				s.Errorf("con la base parada la ruta respondió %d, quiero un 5xx", down.Status)
			}
		}()
		s.Eventually(func() bool { return s.Post(route, nil, probeAuth(s)).Status == 404 }, 30*time.Second, "el servidor no volvió a leer la base")
	})
	f.Scenario("FL-PROBE-001-E: la réplica arranca, responde y se para sin tocar el servidor del flujo", func(s *Scenario) {
		replicaURL := s.StartReplica()
		defer s.StopReplica()
		if replicaURL == "" || replicaURL == s.BaseURL() {
			s.Fatalf("la réplica no tiene URL propia: %q (la del flujo es %q)", replicaURL, s.BaseURL())
		}
		s.ExpectStatus(s.OnReplica("GET", "/livez", nil, nil), 200)
		both := s.ExchangeAll(Request{Method: "GET", Path: "/livez", OnReplica: true}, Request{Method: "GET", Path: RouteBase + "/keel-probe", Headers: probeAuth(s)})
		if both[0].Status != 200 || both[1].Status != 404 {
			s.Fatalf("ExchangeAll con OnReplica: %d y %d, quiero 200 (la réplica) y 404 (el servidor del flujo)", both[0].Status, both[1].Status)
		}
		s.StopReplica()
		probe := &http.Client{Timeout: 2 * time.Second}
		if response, err := probe.Get(replicaURL + "/livez"); err == nil {
			_ = response.Body.Close() // Solo importa que respondiera.
			s.Error("la réplica parada sigue respondiendo")
		}
		if again := s.StartReplica(); again == "" {
			s.Error("la réplica no vuelve a arrancar tras pararla")
		}
		s.StopReplica()
		s.ExpectStatus(s.Get("/livez"), 200)
	})
	// Un id que el documento no declara: sale AJENO y no puntúa (keel-core/gen/junit-scoring).
	f.Scenario("FL-PROBE-099-A: un caso fuera del documento", func(s *Scenario) {})
}
`
  );
  // Una que falla a propósito: su evidencia tiene que llevar la petición y la respuesta.
  probe(
    'probe_fail_flow',
    `
import "testing"

func TestProbeFail(t *testing.T) {
	f := StartFlow(t, nil)
	f.Scenario("FL-PROBE-002-A: espera un 200 que no llega", func(s *Scenario) {
		s.ExpectStatus(s.Get(RouteBase+"/keel-probe-rojo", probeAuth(s)), 200)
	})
	// Una aserción de Go no termina el escenario: lo que falló es lo primero, no la última petición. Y se afirma sobre
	// una respuesta que no es la última.
	f.Scenario("FL-PROBE-002-B: falla y sigue con otras peticiones", func(s *Scenario) {
		failing := s.Get(RouteBase+"/keel-probe-primero", probeAuth(s))
		s.Get(RouteBase+"/keel-probe-medio", probeAuth(s))
		s.ExpectStatus(failing, 200)
		s.ExpectStatus(s.Get(RouteBase+"/keel-probe-ultimo", probeAuth(s)), 200)
	})
}
`
  );
  // Un flujo que no llega a arrancar: su Given común falla. StartFlow da sus escenarios por OMITIDOS y deja
  // <Flujo>-init.json.
  probe(
    'probe_init_flow',
    `
import "testing"

func TestProbeInit(t *testing.T) {
	f := StartFlow(t, func(s *Scenario) {
		s.Db("SELECT * FROM keel_tabla_que_no_existe")
	})
	f.Scenario("FL-PROBE-003-A: no llega a ejecutarse", func(s *Scenario) {})
}
`
  );
  // Los escenarios de un flujo corren en el orden ESCRITO.
  probe(
    'probe_order_flow',
    `
import (
	"slices"
	"testing"
)

func TestProbeOrder(t *testing.T) {
	var ran []string
	f := StartFlow(t, nil)
	f.Scenario("FL-PROBE-005-C: va primero", func(s *Scenario) { ran = append(ran, "C") })
	f.Scenario("FL-PROBE-005-A: va segundo", func(s *Scenario) { ran = append(ran, "A") })
	f.Scenario("FL-PROBE-005-B: va tercero y lo comprueba", func(s *Scenario) {
		ran = append(ran, "B")
		if !slices.Equal(ran, []string{"C", "A", "B"}) {
			s.Errorf("orden %v", ran)
		}
	})
}
`
  );
  // Un pánico en un escenario es un FALLO de ese escenario, no el final de la suite: el nombre del archivo lo pone
  // ANTES que los demás (Go ejecuta los Test… por archivo, en orden alfabético), así que los OK de después lo prueban.
  probe(
    'probe_early_panic_flow',
    `
import "testing"

func TestProbeEarlyPanic(t *testing.T) {
	f := StartFlow(t, nil)
	f.Scenario("FL-PROBE-006-A: entra en pánico", func(s *Scenario) {
		var nothing map[string]int
		nothing["boom"] = 1
	})
}
`
  );

  // Un documento de escenarios con un flujo que ninguna prueba ejercita: tiene que salir NO_EJERC. Sustituye al del
  // diseño, así que su línea sale del sello: specs.sha256 vigila lo que lista, y el documento sonda no lo escribió build.
  fs.writeFileSync(
    path.join(projectDir, 'specs', 'validation-scenarios.md'),
    ['FL-PROBE-001', 'FL-PROBE-002', 'FL-PROBE-003', 'FL-PROBE-004', 'FL-PROBE-005', 'FL-PROBE-006'].map((id) => `#### ${id} — sonda\n`).join('\n')
  );
  const seal = path.join(projectDir, 'specs.sha256');
  if (fs.existsSync(seal)) {
    const kept = fs.readFileSync(seal, 'utf8').split('\n').filter((line) => !line.endsWith('specs/validation-scenarios.md'));
    fs.writeFileSync(seal, kept.join('\n'));
  }

  const evidence = path.join(projectDir, 'build', 'keel-failures');
  const run1 = bash(projectDir, 'infra/score-scenarios.sh');
  const lines = run1.output;
  const has = (pattern) => pattern.test(lines);
  step('score: un escenario en verde sale OK', has(/OK\s+FL-PROBE-001-A/) && has(/OK\s+FL-PROBE-001-B/) && has(/OK\s+FL-PROBE-001-C/) && has(/OK\s+FL-PROBE-001-D/) && has(/OK\s+FL-PROBE-001-E/) && has(/OK\s+FL-PROBE-001-F/) && has(/OK\s+FL-PROBE-001-G/), has(/OK\s+FL-PROBE-001-E/) && has(/OK\s+FL-PROBE-001-F/) ? '' : lines.slice(-2500));
  step('la palanca de la base la para y la devuelve con el servidor reconectado (FL-PROBE-001-H)', has(/OK\s+FL-PROBE-001-H/), has(/FL-PROBE-001-H/) ? '' : 'sin fila FL-PROBE-001-H');
  step('el reset conserva los recurrentes del cronómetro y FireTimer despierta al sondeador de la app (FL-PROBE-001-G)', has(/OK\s+FL-PROBE-001-G/), has(/FL-PROBE-001-G/) ? '' : 'sin fila FL-PROBE-001-G');
  step('score: los escenarios de un flujo corren en el orden escrito', has(/OK\s+FL-PROBE-005-B/), has(/FL-PROBE-005-B/) ? '' : 'sin fila FL-PROBE-005-B');
  step('score: el que falla sale FALLO con la ruta de su evidencia', has(/FALLO\s+FL-PROBE-002-A\s+\S+\s+build\/keel-failures\/FL-PROBE-002-A\.json/));
  step('score: un pánico es el FALLO de su escenario y la suite sigue', has(/FALLO\s+FL-PROBE-006-A/) && has(/OK\s+FL-PROBE-005-A/));
  step('score: el flujo que no arranca deja sus casos OMITIDOS', has(/OMITIDO\s+FL-PROBE-003-A/), has(/OMITIDO/) ? '' : 'sin fila OMITIDO');
  step('score: y lo nombra como arnés roto, con su causa', has(/ARNÉS/) && has(/TestProbeInit\s+\(arranque del flujo\)/) && has(/keel_tabla_que_no_existe/));
  // El RESULTADO cuenta escenarios DECLARADOS en OK, no pruebas (G117): un FL-PROBE-NNN con todas sus pruebas en verde.
  step('score: un id FL-* que el documento no declara sale AJENO y no puntúa', has(/AJENO\s+FL-PROBE-099-A/) && !has(/^\s+OK\s+FL-PROBE-099-A/m) && /RESULTADO: KO — 2 OK/.test(lines), lines.match(/RESULTADO:.*/)?.[0] ?? '');
  step('score: un flujo del documento sin prueba sale NO_EJERC', has(/NO_EJERC\s+FL-PROBE-004/) && !has(/NO_EJERC\s+FL-PROBE-00[12356]/));
  step('score: con algo que arbitrar sale con 1', run1.status === 1, `código ${run1.status}`);
  const readJson = (name) => {
    try {
      return JSON.parse(fs.readFileSync(path.join(evidence, name), 'utf8'));
    } catch {
      return null;
    }
  };
  const report = readJson('FL-PROBE-002-A.json');
  step(
    'la evidencia del fallo lleva escenario, aserción, petición y respuesta',
    report?.scenario === 'FL-PROBE-002-A' &&
      report.testClass === 'TestProbeFail' &&
      /200/.test(report.assertion ?? '') &&
      report.request?.method === 'GET' &&
      report.request?.path?.endsWith('/keel-probe-rojo') &&
      report.response?.status === 404,
    report ? JSON.stringify(report).slice(0, 300) : 'no existe'
  );
  const pinned = readJson('FL-PROBE-002-B.json');
  step(
    'la evidencia es la del PRIMER fallo, sobre la respuesta que se afirma, y no la de la última petición',
    pinned?.request?.path?.endsWith('/keel-probe-primero') && pinned.response?.status === 404 && /keel-probe|404/.test(pinned.assertion ?? ''),
    pinned ? JSON.stringify(pinned.request ?? null).slice(0, 200) : 'no existe'
  );
  const panicked = readJson('FL-PROBE-006-A.json');
  step('la evidencia del pánico lleva el pánico y su pila', /pánico: assignment to entry in nil map/.test(panicked?.assertion ?? ''), panicked ? JSON.stringify(panicked).slice(0, 300) : 'no existe');
  const init = readJson('TestProbeInit-init.json');
  step('el flujo que no arranca deja TestProbeInit-init.json con el sondeo que falló', init?.phase === 'init' && /keel_tabla_que_no_existe/.test(init?.probe?.output ?? ''), init ? JSON.stringify(init).slice(0, 300) : 'no existe');
  // El servidor es un proceso aparte: al terminar la suite no puede quedar vivo (en Windows retendría el binario y
  // seguiría escribiendo en la base).
  const binary = path.join(projectDir, 'build', 'keel-scenarios', isWindows ? 'server.exe' : 'server');
  let removed = true;
  try {
    fs.rmSync(binary);
  } catch {
    removed = false;
  }
  step('el servidor no sobrevive a la suite (su binario se puede borrar)', removed);
  step('el log del servidor queda en build/keel-scenarios/server.log', fs.existsSync(path.join(projectDir, 'build', 'keel-scenarios', 'server.log')));

  // Sin escenarios en FALLO, un flujo que no arranca es el arnés, no algo que arbitrar: sale con 2.
  unprobe('probe_fail_flow');
  unprobe('probe_early_panic_flow');
  const run2 = bash(projectDir, 'infra/score-scenarios.sh');
  step('score: un flujo que no arranca y ningún FALLO sale con 2', run2.status === 2, `código ${run2.status}`);

  // Todo en verde: sin el documento de escenarios (ni su sello), la matriz limpia sale con 0.
  unprobe('probe_init_flow');
  fs.rmSync(path.join(projectDir, 'specs.sha256'), { force: true });
  fs.rmSync(path.join(projectDir, 'specs', 'validation-scenarios.md'), { force: true });
  const run3 = bash(projectDir, 'infra/score-scenarios.sh');
  step('score: todo en verde sale con 0', run3.status === 0 && /RESULTADO: OK/.test(run3.output), `código ${run3.status}: ${run3.output.slice(-600)}`);

  // Un servicio que no compila no se puntúa: sale con 2 diciéndolo.
  fs.writeFileSync(domainDoc, broken);
  const run4 = bash(projectDir, 'infra/score-scenarios.sh');
  fs.writeFileSync(domainDoc, domainSource);
  step('score: con el servicio sin compilar sale con 2 y lo dice', run4.status === 2 && /BUILD: KO/.test(run4.output) && /doc\.go/.test(run4.output), `código ${run4.status}: ${run4.output.slice(-400)}`);

  // Un snapshot editado desde el proyecto no se puntúa.
  fs.writeFileSync(path.join(projectDir, 'specs.sha256'), `${'0'.repeat(64)}  specs/service.keel.yaml\n`);
  const run5 = bash(projectDir, 'infra/score-scenarios.sh');
  step('score: un specs/ que no casa con su sello sale con 2 sin ejecutar nada', run5.status === 2 && /DISEÑO/.test(run5.output), `código ${run5.status}`);

  // La suite muere sin pasar por TestMain (el pánico de -timeout): el servidor no puede quedarse huérfano. El flujo apunta
  // la URL y el pid del servidor y se queda esperando; go test lo mata a los 60 s.
  const orphanNote = path.join(projectDir, 'build', 'keel-scenarios', 'probe-orphan.txt');
  fs.rmSync(orphanNote, { force: true });
  probe(
    'probe_hang_flow',
    `
import (
	"os"
	"path/filepath"
	"strconv"
	"testing"
	"time"
)

func TestProbeHang(t *testing.T) {
	f := StartFlow(t, nil)
	f.Scenario("FL-PROBE-007-A: se queda colgado hasta el pánico de -timeout", func(s *Scenario) {
		root, err := projectRoot()
		if err != nil {
			s.Fatal(err)
		}
		note := s.BaseURL() + "\\n" + strconv.Itoa(server.cmd.Process.Pid) + "\\n"
		if err := os.WriteFile(filepath.Join(root, "build", "keel-scenarios", "probe-orphan.txt"), []byte(note), 0o644); err != nil {
			s.Fatal(err)
		}
		time.Sleep(10 * time.Minute)
	})
}
`
  );
  const hung = go(projectDir, ['test', '-tags', 'integration', '-count=1', '-timeout', '60s', '-run', '^TestProbeHang$', './tests/integration/']);
  unprobe('probe_hang_flow');
  const [orphanURL, orphanPid] = fs.existsSync(orphanNote) ? fs.readFileSync(orphanNote, 'utf8').trim().split('\n') : [];
  const answers = async () => {
    try {
      await fetch(`${orphanURL}/livez`, { signal: AbortSignal.timeout(2000) });
      return true;
    } catch {
      return false;
    }
  };
  let alive = Boolean(orphanURL);
  for (let i = 0; alive && i < 30; i++) {
    alive = await answers();
    if (alive) await new Promise((resolve) => setTimeout(resolve, 500));
  }
  step(
    'el servidor muere con el arnés aunque la suite muera por -timeout',
    Boolean(orphanURL) && /panic: test timed out/.test(hung.output) && !alive,
    !orphanURL ? `el flujo no llegó a apuntar el servidor: ${hung.output.slice(-800)}` : alive ? `sigue respondiendo en ${orphanURL} 15 s después` : ''
  );
  if (alive && orphanPid) {
    try {
      process.kill(Number(orphanPid)); // El huérfano del sabotaje no puede quedarse con la base de lo que sigue.
    } catch {
      // Ya no estaba.
    }
  }
} finally {
  const down = bash(projectDir, 'infra/down.sh', ['--volumes']);
  step('bash infra/down.sh --volumes', down.status === 0, down.status === 0 ? '' : down.output.slice(-600));
}

const failed = results.filter((result) => !result.ok).length;
if (keep) {
  const kept = fs.mkdtempSync(path.join(os.tmpdir(), 'keel-go-harness-kept-'));
  fs.cpSync(projectDir, kept, { recursive: true });
  console.log(`Proyecto conservado en ${kept}`);
}
if (sabotage) {
  // Verde = el sabotaje cae en rojo con EXACTAMENTE sus pasos.
  const red = results.filter((result) => !result.ok).map((result) => result.name);
  const expected = (name) => sabotage.expect.some((prefix) => name.startsWith(prefix));
  const missing = sabotage.expect.filter((prefix) => !red.some((name) => name.startsWith(prefix)));
  const extra = red.filter((name) => !expected(name));
  const caught = missing.length === 0 && extra.length === 0;
  console.log(
    caught
      ? `\nharness-check --sabotage=${sabotageId}: falsado, en rojo exactamente ${red.length} paso(s).`
      : `\nharness-check --sabotage=${sabotageId}: NO falsado.${missing.length ? ` Siguen en verde: ${missing.join(' | ')}.` : ''}${extra.length ? ` En rojo de más: ${extra.join(' | ')}.` : ''}`
  );
  process.exit(caught ? 0 : 1);
}
console.log(failed === 0 ? `\nharness-check: ${results.length}/${results.length} en verde.` : `\nharness-check: ${failed} paso(s) en rojo.`);
process.exit(failed === 0 ? 0 : 1);
