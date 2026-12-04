// Las PALANCAS del arnés de flujos sobre la base y el relay de correo (G31, corrida notifications-dotnet, 2026-12-03):
// `StopDatabase`/`StartDatabase` y `StopMailRelay`/`StartMailRelay`, los mismos que el AbstractFlowIT de keel-spring
// (`stopDatabase`, `stopMailRelay`). Son la palanca de los escenarios de ALMACÉN INDISPONIBLE (un listener agota sus
// reintentos y el mensaje acaba en el descarte) y de RELAY CAÍDO (el envío falla sin respuesta: el error de entrega, no el
// rechazo, que es `RelayRejectsRecipients`). Sin ellas el agente paraba los contenedores a mano con `Harness.Run`
// (FL-DSP-022 y FL-EVT-003 de notifications).
//
// Se calcan de `StopStorage` (storage.js): parar no es caído y arrancar no es listo, así que cada una ESPERA al sondeo. El
// escenario que las llama las restaura en un `finally`, y `RestoreInfrastructure` las levanta igualmente al preparar el
// flujo siguiente si un fallo lo impidió: el reset de estado necesita la base arriba.

import { databaseContainer, mailContainer } from '@keel-system/keel-core/gen/infra-catalog';
import { csString } from './render.js';
import { usesRelational, usesDocument } from './persistence.js';
import { usesMail } from './mail.js';

const HINT = csString('¿Está la infraestructura arriba (bash infra/up.sh)?');

/** ¿Hay base de prueba que parar? (relacional o documental: la de los dos es `<servicio>-db`). */
export function usesDatabaseLever(model) {
  return usesRelational(model) || usesDocument(model);
}

/** ¿Hay relay de correo que parar? */
export function usesMailRelayLever(model) {
  return usesMail(model);
}

/** Los miembros de FlowTest: las palancas y su restauración. Vacío sin base ni correo. */
export function infraLeverMembers(model) {
  const members = [];
  const restores = [];
  if (usesDatabaseLever(model)) {
    // El sondeo es una sentencia trivial por el MISMO camino que el resto del arnés (Db o MongoEval): con la base parada,
    // el exec falla y Run lanza InvalidOperationException. En MongoDB se espera además a que el replica set tenga primario:
    // sin él, la primera escritura del servicio fallaría aunque el contenedor ya conteste.
    const probe = usesRelational(model)
      ? 'Harness.Db("SELECT 1");\n            return true;'
      : 'return Harness.MongoEval("db.hello().isWritablePrimary").Trim() == "true";';
    members.push(`    private const string DatabaseContainer = ${csString(databaseContainer(model.service.name))};

    /// <summary>¿La paró un escenario? La levanta RestoreInfrastructure si el escenario no llegó a su finally.</summary>
    private static bool databaseStopped;

    /// <summary>
    /// Detiene la base de prueba: la palanca de los escenarios de ALMACÉN INDISPONIBLE. Con ella parada, la escritura del
    /// servicio falla por infraestructura —un listener agota sus reintentos y el mensaje acaba en el descarte, una operación
    /// responde el error que el diseño declare—. Los datos sobreviven (el volumen no se toca) y el pool reconecta solo. Los
    /// Then sobre el estado van después de <see cref="StartDatabase"/>, que el escenario llama en un <c>finally</c>.
    /// </summary>
    protected static Task StopDatabase()
    {
        Run(Harness.ContainerRuntime(), ["stop", DatabaseContainer], ${HINT});
        databaseStopped = true;
        return AwaitDatabase(false);
    }

    /// <summary>Levanta la base y ESPERA a que acepte sentencias: arrancado no es listo.</summary>
    protected static async Task StartDatabase()
    {
        Run(Harness.ContainerRuntime(), ["start", DatabaseContainer], ${HINT});
        await AwaitDatabase(true);
        databaseStopped = false;
    }

    private static async Task AwaitDatabase(bool up)
    {
        var until = DateTime.UtcNow.AddSeconds(120);
        while (DateTime.UtcNow < until)
        {
            if (DatabaseAccepts() == up) return;
            await Task.Delay(500, TestContext.Current.CancellationToken);
        }
        throw new InvalidOperationException(up ? "La base de prueba no volvió a aceptar sentencias en 120 s" : "La base de prueba no dejó de aceptarlas en 120 s");
    }

    /// <summary>Sondeo de disponibilidad: aquí el fallo es la respuesta, no un error.</summary>
    private static bool DatabaseAccepts()
    {
        try
        {
            ${probe}
        }
        catch (InvalidOperationException)
        {
            return false;
        }
    }`);
    restores.push('        if (databaseStopped) await StartDatabase();');
  }
  if (usesMailRelayLever(model)) {
    members.push(`    private const string MailRelayContainer = ${csString(mailContainer(model.service.name))};

    /// <summary>¿Lo paró un escenario? Lo levanta RestoreInfrastructure si el escenario no llegó a su finally.</summary>
    private static bool mailRelayStopped;

    /// <summary>
    /// Detiene el relay de correo: a partir de aquí el servicio no puede ni CONECTAR con él, así que un envío falla sin
    /// respuesta del relay —el error de entrega, no el rechazo—. Para el rechazo está <see cref="RelayRejectsRecipients"/>,
    /// que deja el relay en pie contestando que no. Con el relay parado tampoco responde el buzón: los Then sobre el correo
    /// van después de <see cref="StartMailRelay"/>, que el escenario llama en un <c>finally</c>. Al volver, el buzón arranca
    /// VACÍO y con el chaos apagado: lo que llegue después es lo que se envió después.
    /// </summary>
    protected static Task StopMailRelay()
    {
        Run(Harness.ContainerRuntime(), ["stop", MailRelayContainer], ${HINT});
        mailRelayStopped = true;
        return AwaitMailRelay(false);
    }

    /// <summary>Levanta el relay y ESPERA a que sirva: arrancado no es listo.</summary>
    protected static async Task StartMailRelay()
    {
        Run(Harness.ContainerRuntime(), ["start", MailRelayContainer], ${HINT});
        await AwaitMailRelay(true);
        mailRelayStopped = false;
    }

    private static async Task AwaitMailRelay(bool up)
    {
        var until = DateTime.UtcNow.AddSeconds(60);
        while (DateTime.UtcNow < until)
        {
            if (await MailHarness.AnswersAsync() == up) return;
            await Task.Delay(500, TestContext.Current.CancellationToken);
        }
        throw new InvalidOperationException(up ? "El relay de correo no volvió a servir en 60 s" : "El relay de correo no dejó de servir en 60 s");
    }`);
    restores.push('        if (mailRelayStopped) await StartMailRelay();');
  }
  if (restores.length > 0) {
    members.push(`    /// <summary>Levanta lo que un escenario dejó parado sin llegar a su <c>finally</c>, y solo eso.</summary>
    private static async Task RestoreInfrastructure()
    {
${restores.join('\n')}
    }`);
  }
  return members;
}

/** La llamada que prepara cada flujo, antes del reset de estado (que necesita la base arriba), o ''. */
export function restoreInfrastructureCall(model) {
  const levers = [...(usesDatabaseLever(model) ? ['StopDatabase'] : []), ...(usesMailRelayLever(model) ? ['StopMailRelay'] : [])];
  return levers.length > 0
    ? `
            // Lo que un flujo anterior dejó parado (${levers.join(', ')}) sin llegar a su finally.
            await RestoreInfrastructure();`
    : '';
}
