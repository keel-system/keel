// La función `<pasarela>InDoubt` de los adaptadores de pasarela de keel-go: ¿esta respuesta deja la acción EN DUDA (como
// un 5xx o un corte) en vez de ser la respuesta de la pasarela? La tabla es neutral (keel-core/gen/payment-gateways.js,
// IN_DOUBT_ANSWERS, con la referencia `isInDoubtAnswer` y los casos ID-*), la misma que escriben los otros tres. Lleva el
// prefijo de la pasarela porque los adaptadores comparten paquete.

import { inDoubtAnswers, inDoubtCasesFor } from '@keel-system/keel-core/gen/payment-gateways';
import { goString } from '../../lib/go-source.js';

/** El nombre de la función de una pasarela (`stripeInDoubt`). */
export const inDoubtName = (gatewayId) => `${gatewayId}InDoubt`;

/** La función Go del archivo del adaptador (usa `gatewayAnswer` y `decodeObject` de payments.go). */
export function inDoubtFunction(gatewayId) {
  const { statuses, codes } = inDoubtAnswers(gatewayId);
  const byCode = Object.entries(codes);
  const cases = [
    ...(statuses.length > 0 ? [`\tcase ${statuses.join(', ')}:\n\t\treturn true`] : []),
    ...byCode.map(([status, list]) => `\tcase ${status}:\n\t\tswitch ${gatewayId}ErrorCode(answer.text) {\n\t\tcase ${list.map(goString).join(', ')}:\n\t\t\treturn true\n\t\t}`)
  ];
  const errorCode = byCode.length > 0
    ? `

// ${gatewayId}ErrorCode es el código de error del cuerpo: errors[0].code (Orders) o error (la API clásica); "" si no lo hay.
func ${gatewayId}ErrorCode(text string) string {
	body, err := decodeObject(text)
	if err != nil {
		return ""
	}
	if list, ok := body["errors"].([]any); ok && len(list) > 0 {
		if first, ok := list[0].(jsonObject); ok {
			if code, ok := first["code"].(string); ok {
				return code
			}
		}
	}
	if code, ok := body["error"].(string); ok {
		return code
	}
	return ""
}`
    : '';
  return `
// ${inDoubtName(gatewayId)} dice si la respuesta deja la acción EN DUDA, como un 5xx o un corte. Un 4xx no siempre es la
// pasarela diciendo que no: las credenciales del comercio, el límite de peticiones u otra petición en curso con la
// misma clave no dicen nada de la tarjeta ni de la acción (IN_DOUBT_ANSWERS de keel-core).
func ${inDoubtName(gatewayId)}(answer gatewayAnswer) bool {
	if answer.status >= 500 {
		return true
	}
	switch answer.status {
${cases.join('\n')}
	}
	return false
}${errorCode}
`;
}

/**
 * Las pruebas emitidas con los casos ID-* de keel-core al pedir un cobro, sobre el doble `fake<Pasarela>` del archivo de
 * pruebas del adaptador: uno en duda da `*domain.PaymentGatewayUnavailableError` y llega una sola vez; el control (un
 * conflicto del negocio) es un cobro fallido.
 */
export function inDoubtTests(gatewayId) {
  const fake = gatewayId === 'stripe' ? 'fakeStripe' : 'fakeMercadopago';
  return inDoubtCasesFor(gatewayId)
    .map((entry) => {
      const id = entry.id.replace('-', '');
      const raw = `\`${JSON.stringify(entry.body)}\``;
      if (entry.inDoubt) {
        return `// Test${id}AnAnswerThatIsNotTheGatewayLeavesTheChargeInDoubt: ${entry.status}, ${entry.why} (IN_DOUBT_CASES de keel-core).
func Test${id}AnAnswerThatIsNotTheGatewayLeavesTheChargeInDoubt(t *testing.T) {
	gateway, calls, _, _ := ${fake}(t, ${entry.status}, ${raw})
	_, err := gateway.Authorize(t.Context(), charge(t, "12.50"))
	var unavailable *domain.PaymentGatewayUnavailableError
	if !errors.As(err, &unavailable) {
		t.Fatalf("Authorize = %v, quiero un *domain.PaymentGatewayUnavailableError", err)
	}
	if calls.Load() != 1 {
		t.Errorf("la pasarela recibió %d peticiones: una acción en duda no se reintenta", calls.Load())
	}
}

`;
      }
      return `// Test${id}ABusinessConflictIsStillAnAnswer: ${entry.status}, ${entry.why} (IN_DOUBT_CASES de keel-core).
func Test${id}ABusinessConflictIsStillAnAnswer(t *testing.T) {
	gateway, _, _, _ := ${fake}(t, ${entry.status}, ${raw})
	outcome, err := gateway.Authorize(t.Context(), charge(t, "12.50"))
	if err != nil {
		t.Fatalf("Authorize = %v", err)
	}
	if outcome.Status != domain.GatewayFailed {
		t.Errorf("Authorize = %+v, quiero GatewayFailed", outcome)
	}
}

`;
    })
    .join('');
}
