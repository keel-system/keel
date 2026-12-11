// `ContendVersion(entidad, id, entrega)` del arnés de keel-go (G136 de extremo a extremo): fuerza que la escritura de la
// entrega choque por versión. Lo neutral (el guion, la sonda NOWAIT, a qué raíces aplica, la CLI que entra como root en
// MySQL y los plazos) es de keel-core/gen/version-contention.js, el mismo de los otros tres arneses. Aquí solo la sesión:
// el guion viaja por la entrada estándar (`exec -i`), así que ni comillas ni `$keel$` pasan por un shell. Va en su
// propio archivo del paquete de integración (contention_test.go), con sus imports.

import { DATABASES } from '@keel-system/keel-core/gen/infra-catalog';
import { usesRelational } from '@keel-system/keel-core/gen/features';
import {
  CONTENTION_ENGINES,
  CONTENTION_HELD_TIMEOUT_MS,
  CONTENTION_NOT_HELD,
  CONTENTION_WAIT_SECONDS,
  contentionCliArgv,
  contentionScript,
  contentionTargets,
  heldProbe
} from '@keel-system/keel-core/gen/version-contention';
import { alignRows, goString } from '../lib/go-source.js';

export const CONTENTION_FILE = 'contention_test.go';
export const CONTENTION_IMPORTS = ['bytes', 'os/exec', 'regexp', 'slices', 'strings', 'time'];

/** El cuerpo de contention_test.go, o null si el diseño no tiene dónde forzar el choque. */
export function contentionHarnessBody(model) {
  if (!usesRelational(model)) return null;
  const engine = model.stack?.database ?? 'postgresql';
  const entry = DATABASES[engine];
  const targets = contentionTargets(model);
  if (!entry?.cliQueryArgv || !entry.composeService || !entry.uuidLiteral || !CONTENTION_ENGINES.includes(engine) || targets.length === 0) return null;
  const dbName = model.service.name.replaceAll('-', '_');
  const known = targets.map((target) => target.entity).join(', ');
  const rows = alignRows(
    targets.map((target) => ({ indent: '\t', cells: [`${goString(target.entity)}:`, `{${goString(contentionScript(engine, target))}, ${goString(heldProbe(engine, target))}},`] }))
  );
  return String.raw`// contentionArgs es la invocación del cliente con la que se ejecutan los guiones de la contención: la de la base sin la
// sentencia, que llega por la entrada estándar.
var contentionArgs = []string{${contentionCliArgv(engine, entry, dbName).map(goString).join(', ')}}

// contention es, por entidad, el guion de la sesión que bloquea la fila y la sonda que pregunta si está bloqueada.
var contention = map[string][2]string{
${rows.join('\n')}
}

// contentionID es la forma de un id: va dentro de un literal SQL.
var contentionID = regexp.MustCompile(` + '`^[0-9a-fA-F-]{36}$`' + String.raw`)

// ContendVersion fuerza que la escritura que hace delivery sobre la fila id de entity CHOQUE por versión con otra
// escritura: una sesión aparte bloquea la fila, delivery entrega el mensaje (el listener lee la versión y se queda
// esperando en su UPDATE), y cuando alguien espera la fila la sesión sube la versión y confirma. El listener se queda
// sin fila: es el conflicto que su redespacho tiene que resolver. Vuelve cuando la sesión confirmó; lo que haga después
// el listener se afirma con las esperas de siempre. Falla si nadie llega a esperar la fila en ${CONTENTION_WAIT_SECONDS} s: el mensaje no
// escribió esa fila y el escenario habría salido verde sin chocar. Entidades con este helper en este diseño: ${known}.
//
//	s.ContendVersion(${goString(targets[0].entity)}, id, func() { s.Deliver…(…) })
func (s *Scenario) ContendVersion(entity, id string, delivery func()) {
	s.Helper()
	scripts, ok := contention[entity]
	if !ok {
		s.Fatalf("no hay contención de versión para la entidad %q. Las que la tienen: ${known}", entity)
	}
	if !contentionID.MatchString(id) {
		s.Fatalf("no es un id: %q", id)
	}
	literal := ${goString(entry.uuidLiteral.prefix)} + id + ${goString(entry.uuidLiteral.suffix)}
	args := slices.Concat([]string{"exec", "-i", dbContainer}, contentionArgs)
	session := exec.CommandContext(s.Context(), containerRuntime(), args...)
	session.Stdin = strings.NewReader(strings.NewReplacer(":entityId", literal, ":waitSeconds", "${CONTENTION_WAIT_SECONDS}").Replace(scripts[0]))
	var output bytes.Buffer
	session.Stdout = &output
	session.Stderr = &output
	if err := session.Start(); err != nil {
		s.Fatalf("ContendVersion: no se pudo abrir la sesión de la base: %v", err)
	}
	done := make(chan error, 1)
	go func() { done <- session.Wait() }()
	held := strings.ReplaceAll(scripts[1], ":entityId", literal)
	deadline := time.Now().Add(${CONTENTION_HELD_TIMEOUT_MS} * time.Millisecond)
	for !s.contentionHeld(args, held) {
		select {
		case err := <-done:
			s.Fatalf("ContendVersion: %s %s: ${CONTENTION_NOT_HELD} (%v)\n%s", entity, id, err, output.String())
		default:
		}
		if time.Now().After(deadline) {
			_ = session.Process.Kill()
			<-done
			s.Fatalf("ContendVersion: %s %s: ${CONTENTION_NOT_HELD}\n%s", entity, id, output.String())
		}
		time.Sleep(50 * time.Millisecond)
	}
	delivery()
	select {
	case err := <-done:
		if err != nil {
			s.Fatalf("ContendVersion: %s %s: %v\n%s", entity, id, err, strings.TrimSpace(output.String()))
		}
	case <-time.After(${CONTENTION_WAIT_SECONDS + 15} * time.Second):
		_ = session.Process.Kill()
		<-done
		s.Fatalf("ContendVersion: %s %s: la sesión no terminó", entity, id)
	}
}

// contentionHeld pregunta si alguien tiene la fila bloqueada: la sonda la pide con NOWAIT, y si falla, está bloqueada.
func (s *Scenario) contentionHeld(args []string, script string) bool {
	_, err := runCommand(s.Context(), containerRuntime(), args, "", script)
	return err != nil
}`;
}
