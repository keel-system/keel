// El predicado `inDoubt` de los adaptadores de pasarela: ¿esta respuesta deja la acción EN DUDA (como un 5xx o un
// corte) en vez de ser la respuesta de la pasarela? La tabla es neutral (keel-core/gen/payment-gateways.js,
// IN_DOUBT_ANSWERS, con su referencia ejecutable `isInDoubtAnswer` y sus casos ID-*): aquí solo se escribe en Java, una
// vez para los dos adaptadores. Hasta la evaluación de las corridas payment (2026-11-30), todo 4xx era un rechazo: un
// 401 por las credenciales del comercio o un 429 dejaban el cobro en failed/declined, que es terminal.

import { inDoubtAnswers } from '@keel-system/keel-core/gen/payment-gateways';

const q = (text) => JSON.stringify(text);

/** El método Java del adaptador, que usa su `json(String)`. */
export function inDoubtMethod(gatewayId) {
  const { statuses, codes } = inDoubtAnswers(gatewayId);
  const byCode = Object.entries(codes);
  const statusLine = statuses.length > 0
    ? `        if (${statuses.map((status) => `status == ${status}`).join(' || ')}) {
            return true;
        }
`
    : '';
  const codeLines = byCode
    .map(([status, list]) => `        if (status == ${status}) {
            String code = errorCode(error.getResponseBodyAsString());
            return ${list.map((code) => `${q(code)}.equals(code)`).join(' || ')};
        }
`)
    .join('');
  const errorCode = byCode.length > 0
    ? `

    /** El código de error del cuerpo: {@code errors[0].code} (Orders) o {@code error} (la API clásica); '' si no lo hay. */
    private String errorCode(String body) {
        try {
            JsonNode parsed = json(body);
            return parsed.path("errors").path(0).path("code").asString(parsed.path("error").isString() ? parsed.path("error").asString() : "");
        } catch (RuntimeException unreadable) {
            return "";
        }
    }`
    : '';
  return `    /**
     * ¿Deja esta respuesta la acción EN DUDA, como un 5xx o un corte? Un 4xx no siempre es la pasarela diciendo que no:
     * las credenciales del comercio, el límite de peticiones u otra petición en curso con la misma clave no dicen nada
     * de la tarjeta ni de la acción, y tomarlos por un rechazo dejaba el cobro en un estado terminal que no le
     * corresponde. La tabla es de keel-core (IN_DOUBT_ANSWERS).
     */
    private boolean inDoubt(RestClientResponseException error) {
        int status = error.getStatusCode().value();
        if (status >= 500) {
            return true;
        }
${statusLine}${codeLines}        return false;
    }${errorCode}`;
}
