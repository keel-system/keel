// `ContendVersion(entidad, id, entrega)` del arnés de keel-dotnet (G136 de extremo a extremo): fuerza que la escritura de
// la entrega choque por versión. Lo neutral (el guion, la sonda NOWAIT, a qué raíces aplica, la CLI que entra como root
// en MySQL y los plazos) es de keel-core/gen/version-contention.js, el mismo de los otros tres arneses. Aquí solo la
// sesión: el guion viaja por la entrada estándar (`exec -i`), así que ni comillas ni `$keel$` pasan por un shell.

import { DATABASES } from '@keel-system/keel-core/gen/infra-catalog';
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
import { csString } from './render.js';

function contention(model) {
  const engine = model.stack?.database ?? 'postgresql';
  const entry = DATABASES[engine];
  const targets = model.persistenceKind === 'document' ? [] : contentionTargets(model);
  if (!entry?.cliQueryArgv || !entry.uuidLiteral || !CONTENTION_ENGINES.includes(engine) || targets.length === 0) return null;
  return { engine, entry, targets, dbName: model.service.name.replaceAll('-', '_') };
}

/** El atajo de FlowTest, o []. */
export function contentionFlowMembers(model) {
  const found = contention(model);
  if (!found) return [];
  const known = found.targets.map((target) => target.entity).join(', ');
  return [
    String.raw`    /// <summary>
    /// Fuerza que la escritura que hace <paramref name="delivery"/> sobre la fila <paramref name="id"/> de
    /// <paramref name="entity"/> CHOQUE por versión con otra escritura: una sesión aparte bloquea la fila,
    /// <paramref name="delivery"/> entrega el mensaje (el listener lee la versión y se queda esperando en su UPDATE), y
    /// cuando alguien espera la fila la sesión sube la versión y confirma. El listener se queda sin fila: es el conflicto
    /// que su redespacho tiene que resolver. Vuelve cuando la sesión confirmó; lo que haga después el listener se afirma
    /// con las esperas de siempre. Falla si nadie llega a esperar la fila en ${CONTENTION_WAIT_SECONDS} s: el mensaje no
    /// escribió esa fila y el escenario habría salido verde sin chocar.
    /// </summary>
    /// <remarks>
    /// <code>
    /// ContendVersion(${csString(found.targets[0].entity)}, id, () => Deliver…(…));
    /// </code>
    /// Entidades con este helper en este diseño: ${known}.
    /// </remarks>
    protected static void ContendVersion(string entity, string id, Action delivery) => Harness.ContendVersion(entity, id, delivery);`
  ];
}

/** La sección de Support/Harness.cs, o null. Usa DbContainer, Run y ContainerRuntime del propio Harness. */
export function contentionHarnessSection(model) {
  const found = contention(model);
  if (!found) return null;
  const { engine, entry, targets, dbName } = found;
  const known = targets.map((target) => target.entity).join(', ');
  const arms = targets
    .map((target) => `            ${csString(target.entity)} => (${csString(contentionScript(engine, target))}, ${csString(heldProbe(engine, target))}),`)
    .join('\n');
  return String.raw`    private static readonly string[] ContentionArguments = [${contentionCliArgv(engine, entry, dbName).map(csString).join(', ')}];

    public static void ContendVersion(string entity, string id, Action delivery)
    {
        ArgumentNullException.ThrowIfNull(delivery);
        if (!Guid.TryParse(id, out _)) throw new ArgumentException($"No es un id: '{id}'", nameof(id));
        var (script, held) = entity switch
        {
${arms}
            _ => throw new ArgumentException($"No hay contención de versión para la entidad '{entity}'. Las que la tienen: ${known}", nameof(entity)),
        };
        var literal = ${csString(entry.uuidLiteral.prefix)} + id + ${csString(entry.uuidLiteral.suffix)};
        var start = new ProcessStartInfo(ContainerRuntime())
        {
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            RedirectStandardInput = true,
            UseShellExecute = false,
            // El guion y su salida llevan texto con tildes: en Windows la entrada estándar va por defecto en la página de
            // códigos de la consola, y PostgreSQL rechaza el guion entero («invalid byte sequence for encoding UTF8»).
            StandardInputEncoding = new System.Text.UTF8Encoding(false),
            StandardOutputEncoding = System.Text.Encoding.UTF8,
            StandardErrorEncoding = System.Text.Encoding.UTF8
        };
        foreach (var argument in new[] { "exec", "-i", DbContainer }.Concat(ContentionArguments)) start.ArgumentList.Add(argument);
        using var session = Process.Start(start) ?? throw new InvalidOperationException("ContendVersion: no se pudo abrir la sesión de la base");
        session.StandardInput.Write(script.Replace(":entityId", literal, StringComparison.Ordinal).Replace(":waitSeconds", "${CONTENTION_WAIT_SECONDS}", StringComparison.Ordinal));
        session.StandardInput.Close();
        var stdout = session.StandardOutput.ReadToEndAsync();
        var stderr = session.StandardError.ReadToEndAsync();
        try
        {
            var probe = held.Replace(":entityId", literal, StringComparison.Ordinal);
            var until = DateTime.UtcNow.AddMilliseconds(${CONTENTION_HELD_TIMEOUT_MS});
            while (!ContentionHeld(probe))
            {
                if (session.HasExited || DateTime.UtcNow > until)
                {
                    if (!session.HasExited) session.Kill(true);
                    session.WaitForExit();
                    throw new InvalidOperationException($"ContendVersion: {entity} {id}: ${CONTENTION_NOT_HELD}\n{stdout.Result}{stderr.Result}");
                }
                System.Threading.Thread.Sleep(50);
            }
            delivery();
            if (!session.WaitForExit(TimeSpan.FromSeconds(${CONTENTION_WAIT_SECONDS + 15})))
                throw new InvalidOperationException($"ContendVersion: {entity} {id}: la sesión no terminó");
            session.WaitForExit();
            if (session.ExitCode != 0)
                throw new InvalidOperationException($"ContendVersion: {entity} {id}: {(stdout.Result + stderr.Result).Trim()}");
        }
        finally
        {
            if (!session.HasExited) session.Kill(true);
        }
    }

    /// <summary>¿Tiene alguien la fila bloqueada? La sonda la pide con NOWAIT: si falla, está bloqueada.</summary>
    private static bool ContentionHeld(string script)
    {
        try
        {
            Run(ContainerRuntime(), ["exec", "-i", DbContainer, .. ContentionArguments], "", script);
            return false;
        }
        catch (InvalidOperationException)
        {
            return true;
        }
    }`;
}
