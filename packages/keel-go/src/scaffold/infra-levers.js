// Las PALANCAS del arnés de flujos sobre la base y el relay de correo (G31, corrida notifications-dotnet, 2026-12-03):
// `s.StopDatabase()`/`s.StartDatabase()` y `s.StopMailRelay()`/`s.StartMailRelay()`, las mismas que el AbstractFlowIT de
// keel-spring, el flow.ts de keel-nest y el FlowTest de keel-dotnet. Son la palanca de los escenarios de ALMACÉN
// INDISPONIBLE (un listener agota sus reintentos y el mensaje acaba en el descarte) y de RELAY CAÍDO (el envío falla sin
// respuesta: el error de entrega, no el rechazo, que es `RelayRejectsRecipients`). Sin ellas el agente paraba los
// contenedores a mano.
//
// Se calcan de `StopStorage` (storage.js): parar no es caído y arrancar no es listo, así que cada una ESPERA al sondeo. El
// escenario que las llama las restaura con `defer`; `restoreInfrastructure` las levanta igualmente al preparar el flujo
// siguiente si un fallo lo impidió. Pregunta en vez de recordar, como en keel-nest: el mismo sondeo sirve de marca.

import { databaseContainer, mailContainer } from '@keel-system/keel-core/gen/infra-catalog';
import { goString } from '../lib/go-source.js';
import { usesRelational } from './persistence.js';
import { usesGoMail } from './mail.js';

export const INFRA_LEVERS_FILE = 'infra_levers_test.go';

const HINT = goString('¿Está la infraestructura arriba (bash infra/up.sh)?');

/** ¿Hay base de prueba que parar? Con la CLI de la relacional (Db) o con mongosh (MongoEval). */
export function usesDatabaseLever(model, { relationalProbe, documentProbe }) {
  return Boolean(usesRelational(model) ? relationalProbe : documentProbe);
}

/** ¿Hay relay de correo que parar? */
export function usesMailRelayLever(model) {
  return usesGoMail(model);
}

/** Los imports de infra_levers_test.go. */
export function infraLeverImports(model, probes) {
  const database = usesDatabaseLever(model, probes);
  return [
    'context',
    'errors',
    ...(usesMailRelayLever(model) ? ['net/http'] : []),
    ...(database && !usesRelational(model) ? ['strings'] : []),
    'time'
  ];
}

/** El cuerpo de infra_levers_test.go, o null sin base ni correo. */
export function infraLeverBody(model, probes) {
  const database = usesDatabaseLever(model, probes);
  const mail = usesMailRelayLever(model);
  if (!database && !mail) return null;
  const parts = [];
  if (database) {
    // El sondeo, por el MISMO camino que el resto del arnés (db o mongoEval): con la base parada el exec falla. En MongoDB
    // se espera además a que el replica set tenga primario: sin él, la primera escritura del servicio fallaría.
    const accepts = usesRelational(model)
      ? `	_, err := db(ctx, "SELECT 1")
	return err == nil`
      : `	out, err := mongoEval(ctx, "db.hello().isWritablePrimary")
	return err == nil && strings.TrimSpace(out) == "true"`;
    parts.push(`
// databaseContainer es el contenedor de la base de prueba, que StopDatabase y StartDatabase paran y levantan.
const databaseContainer = ${goString(databaseContainer(model.service.name))}

// StopDatabase detiene la base de prueba: la palanca de los escenarios de ALMACÉN INDISPONIBLE. Con ella parada, la
// escritura del servicio falla por infraestructura —un listener agota sus reintentos y el mensaje acaba en el descarte,
// una operación responde el error que el diseño declare—. Los datos sobreviven (el volumen no se toca) y el pool
// reconecta solo. Los Then sobre el estado van después de StartDatabase, que el escenario difiere con defer.
func (s *Scenario) StopDatabase() {
	s.Helper()
	if _, err := runCommand(s.Context(), containerRuntime(), []string{"stop", databaseContainer}, ${HINT}, ""); err != nil {
		s.Fatal(err)
	}
	s.Eventually(func() bool { return !databaseAccepts(s.Context()) }, 120*time.Second, "la base de prueba no dejó de aceptar sentencias")
}

// StartDatabase levanta la base y ESPERA a que acepte sentencias: arrancado no es listo.
func (s *Scenario) StartDatabase() {
	s.Helper()
	if err := startDatabase(s.Context()); err != nil {
		s.Fatal(err)
	}
}

func startDatabase(ctx context.Context) error {
	if _, err := runCommand(ctx, containerRuntime(), []string{"start", databaseContainer}, ${HINT}, ""); err != nil {
		return err
	}
	return awaitUp(ctx, databaseAccepts, 120*time.Second, "la base de prueba no volvió a aceptar sentencias")
}

// databaseAccepts es el sondeo de disponibilidad: aquí el fallo es la respuesta, no un error.
func databaseAccepts(ctx context.Context) bool {
${accepts}
}
`);
  }
  if (mail) {
    parts.push(`
// mailRelayContainer es el contenedor del relay de correo de prueba, que StopMailRelay y StartMailRelay paran y levantan.
const mailRelayContainer = ${goString(mailContainer(model.service.name))}

// StopMailRelay detiene el relay de correo: a partir de aquí el servicio no puede ni CONECTAR con él, así que un envío
// falla sin respuesta del relay —el error de entrega, no el rechazo—. Para el rechazo está RelayRejectsRecipients, que deja
// el relay en pie contestando que no. Con el relay parado tampoco responde el buzón: los Then sobre el correo van después
// de StartMailRelay, que el escenario difiere con defer. Al volver, el buzón arranca VACÍO y con el chaos apagado.
func (s *Scenario) StopMailRelay() {
	s.Helper()
	if _, err := runCommand(s.Context(), containerRuntime(), []string{"stop", mailRelayContainer}, ${HINT}, ""); err != nil {
		s.Fatal(err)
	}
	s.Eventually(func() bool { return !mailAnswers(s.Context()) }, 60*time.Second, "el relay de correo no dejó de servir")
}

// StartMailRelay levanta el relay y ESPERA a que sirva: arrancado no es listo.
func (s *Scenario) StartMailRelay() {
	s.Helper()
	if err := startMailRelay(s.Context()); err != nil {
		s.Fatal(err)
	}
}

func startMailRelay(ctx context.Context) error {
	if _, err := runCommand(ctx, containerRuntime(), []string{"start", mailRelayContainer}, ${HINT}, ""); err != nil {
		return err
	}
	return awaitUp(ctx, mailAnswers, 60*time.Second, "el relay de correo no volvió a servir")
}

// mailAnswers dice si el buzón contesta. Aquí el fallo es la respuesta, no un error: con el contenedor parado, la
// conexión se rechaza.
func mailAnswers(ctx context.Context) bool {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, mailAPI()+"/info", nil)
	if err != nil {
		return false
	}
	response, err := mailHTTP.Do(request)
	if err != nil {
		return false
	}
	defer response.Body.Close()
	return response.StatusCode < 300
}
`);
  }
  const restores = [
    ...(database ? ['\tif !databaseAccepts(ctx) {\n\t\tif err := startDatabase(ctx); err != nil {\n\t\t\treturn err\n\t\t}\n\t}'] : []),
    ...(mail ? ['\tif !mailAnswers(ctx) {\n\t\tif err := startMailRelay(ctx); err != nil {\n\t\t\treturn err\n\t\t}\n\t}'] : [])
  ];
  parts.push(`
// awaitUp espera hasta timeout a que up conteste; el sondeo de StartDatabase, StartMailRelay y restoreInfrastructure, que
// corren fuera de un escenario.
func awaitUp(ctx context.Context, up func(context.Context) bool, timeout time.Duration, message string) error {
	deadline := time.Now().Add(timeout)
	for !up(ctx) {
		if time.Now().After(deadline) {
			return errors.New(message)
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(500 * time.Millisecond):
		}
	}
	return nil
}

// restoreInfrastructure levanta lo que un escenario dejó parado sin llegar a su defer, y solo eso: lo llama prepare al
// abrir cada flujo, antes de arrancar el servidor (que necesita la base arriba).
func restoreInfrastructure(ctx context.Context) error {
${restores.join('\n')}
	return nil
}
`);
  return parts.join('');
}

/** La llamada de Flow.prepare, antes de arrancar el servidor, o ''. */
export function restoreInfrastructureCall(model, probes) {
  const levers = [...(usesDatabaseLever(model, probes) ? ['StopDatabase'] : []), ...(usesMailRelayLever(model) ? ['StopMailRelay'] : [])];
  return levers.length > 0
    ? `
	// Lo que un flujo anterior dejó parado (${levers.join(', ')}) sin llegar a su defer.
	if err := restoreInfrastructure(f.t.Context()); err != nil {
		return err
	}`
    : '';
}
