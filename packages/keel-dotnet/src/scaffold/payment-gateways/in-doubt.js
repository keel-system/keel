// El método `InDoubt` de los adaptadores de pasarela de keel-dotnet: ¿esta respuesta deja la acción EN DUDA (como un 5xx
// o un corte) en vez de ser la respuesta de la pasarela? La tabla es neutral (keel-core/gen/payment-gateways.js,
// IN_DOUBT_ANSWERS, con la referencia `isInDoubtAnswer` y los casos ID-*), la misma que escriben keel-spring y keel-nest.

import { inDoubtAnswers, inDoubtCasesFor } from '@keel-system/keel-core/gen/payment-gateways';

const cs = (text) => JSON.stringify(text);

/** El método C# de la clase del adaptador (usa su `GatewayAnswer`). */
export function inDoubtMethod(gatewayId) {
  const { statuses, codes } = inDoubtAnswers(gatewayId);
  const byCode = Object.entries(codes);
  const statusLine = statuses.length > 0
    ? `
        if (${statuses.map((status) => `answer.Status == ${status}`).join(' || ')})
        {
            return true;
        }`
    : '';
  const codeLines = byCode
    .map(([status, list]) => `
        if (answer.Status == ${status})
        {
            var code = ErrorCode(answer.Text);
            return ${list.map((code) => `code == ${cs(code)}`).join(' || ')};
        }`)
    .join('');
  const errorCode = byCode.length > 0
    ? `

    /// <summary>El código de error del cuerpo: errors[0].code (Orders) o error (la API clásica); vacío si no lo hay.</summary>
    private static string ErrorCode(string? body)
    {
        try
        {
            using var document = JsonDocument.Parse(string.IsNullOrWhiteSpace(body) ? "{}" : body);
            var root = document.RootElement;
            if (root.ValueKind != JsonValueKind.Object)
            {
                return string.Empty;
            }
            if (root.TryGetProperty("errors", out var errors) && errors.ValueKind == JsonValueKind.Array && errors.GetArrayLength() > 0
                && errors[0].ValueKind == JsonValueKind.Object && errors[0].TryGetProperty("code", out var first) && first.ValueKind == JsonValueKind.String)
            {
                return first.GetString() ?? string.Empty;
            }
            return root.TryGetProperty("error", out var error) && error.ValueKind == JsonValueKind.String ? error.GetString() ?? string.Empty : string.Empty;
        }
        catch (JsonException)
        {
            return string.Empty;
        }
    }`
    : '';
  return `

    /// <summary>
    /// ¿Deja esta respuesta la acción EN DUDA, como un 5xx o un corte? Un 4xx no siempre es la pasarela diciendo que no:
    /// las credenciales del comercio, el límite de peticiones u otra petición en curso con la misma clave no dicen nada de
    /// la tarjeta ni de la acción (IN_DOUBT_ANSWERS de keel-core).
    /// </summary>
    private static bool InDoubt(GatewayAnswer answer)
    {
        if (answer.Status >= 500)
        {
            return true;
        }${statusLine}${codeLines}
        return false;
    }${errorCode}`;
}

/**
 * Las pruebas emitidas de `PaymentGatewayTests` con los casos ID-* de keel-core al pedir un cobro: uno en duda lanza
 * `PaymentGatewayUnavailableException` y llega una sola vez; el control (un conflicto del negocio) es un cobro fallido.
 */
export function inDoubtTests(gatewayId) {
  return inDoubtCasesFor(gatewayId).map((entry) => {
    const name = entry.inDoubt ? 'UnaRespuestaQueNoEsLaPasarelaDejaElCobroEnDuda' : 'UnConflictoDelNegocioSigueSiendoUnaRespuesta';
    const fake = `var fake = FakeGateway.Json((HttpStatusCode)${entry.status}, """${JSON.stringify(entry.body)}""");`;
    const body = entry.inDoubt
      ? `        await Assert.ThrowsAsync<PaymentGatewayUnavailableException>(() => Gateway(fake).Authorize(Charge("ch-${entry.id}"), Token));
        Assert.Single(fake.Requests);`
      : `        Assert.Equal(GatewayStatus.Failed, (await Gateway(fake).Authorize(Charge("ch-${entry.id}"), Token)).Status);`;
    return `
    // ${entry.id}: ${entry.status}, ${entry.why} (IN_DOUBT_CASES de keel-core).
    [Fact]
    public async Task ${entry.id.replace('-', '')}_${name}()
    {
        ${fake}
${body}
    }`;
  });
}
