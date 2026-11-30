// La función `inDoubt` de los adaptadores de pasarela de keel-nest: ¿esta respuesta deja la acción EN DUDA (como un 5xx
// o un corte) en vez de ser la respuesta de la pasarela? La tabla es neutral (keel-core/gen/payment-gateways.js,
// IN_DOUBT_ANSWERS, con la referencia `isInDoubtAnswer` y los casos ID-*), la misma que escribe keel-spring.

import { inDoubtAnswers } from '@keel-system/keel-core/gen/payment-gateways';

const ts = (text) => JSON.stringify(text);

/** La función TypeScript del módulo del adaptador (usa su `GatewayAnswer`). */
export function inDoubtFunction(gatewayId) {
  const { statuses, codes } = inDoubtAnswers(gatewayId);
  const byCode = Object.entries(codes);
  const statusLine = statuses.length > 0 ? `\n  if (${statuses.map((status) => `answer.status === ${status}`).join(' || ')}) return true;` : '';
  const codeLines = byCode
    .map(([status, list]) => `\n  if (answer.status === ${status}) return [${list.map(ts).join(', ')}].includes(errorCode(answer.text));`)
    .join('');
  const errorCode = byCode.length > 0
    ? `

/** El código de error del cuerpo: errors[0].code (Orders) o error (la API clásica); '' si no lo hay. */
function errorCode(body: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return '';
  }
  if (parsed == null || typeof parsed !== 'object') return '';
  const record = parsed as Record<string, unknown>;
  const errors = record['errors'];
  const first = Array.isArray(errors) && errors[0] != null && typeof errors[0] === 'object' ? (errors[0] as Record<string, unknown>)['code'] : undefined;
  const code = first ?? record['error'];
  return typeof code === 'string' ? code : '';
}`
    : '';
  return `

/**
 * ¿Deja esta respuesta la acción EN DUDA, como un 5xx o un corte? Un 4xx no siempre es la pasarela diciendo que no: las
 * credenciales del comercio, el límite de peticiones u otra petición en curso con la misma clave no dicen nada de la
 * tarjeta ni de la acción (IN_DOUBT_ANSWERS de keel-core).
 */
function inDoubt(answer: GatewayAnswer): boolean {
  if (answer.status >= 500) return true;${statusLine}${codeLines}
  return false;
}${errorCode}`;
}
