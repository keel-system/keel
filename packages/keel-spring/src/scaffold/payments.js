// Cobros con pasarela (capa payments, DSL 2.19). La parte NEUTRA: lo que es igual sea cual sea la
// pasarela elegida. El adaptador de cada pasarela lo emite su módulo en ./payment-gateways/.
//
// Build genera el puerto, el adaptador y el aviso enteros, y no se los deja al agente, por el mismo
// criterio que el correo (constitution.md § Contenido de origen externo): lo que llevan dentro son
// defensas cuya ausencia no rompe ninguna prueba.
//
//   * La verificación de la FIRMA del aviso, sobre el cuerpo crudo y en tiempo constante. Sin ella,
//     cualquiera que conozca la URL marca un cobro como pagado; con ella mal hecha (sobre el JSON
//     re-serializado, o con equals), igual. El escenario feliz pasa en los dos casos.
//   * Que el aviso NO decida el desenlace: se le pregunta a la pasarela. En alguna pasarela la firma
//     no cubre el cuerpo, y quien lo altere en tránsito decidiría el estado del cobro.
//   * La clave de idempotencia hacia la pasarela, derivada de la referencia de negocio del cobro y
//     de la acción. Una clave aleatoria por llamada es lo que sale por defecto, y con ella un
//     reintento cobra dos veces.
//   * La conversión del importe a la unidad de cada pasarela, sin redondear en silencio.
//   * La traducción de los rechazos al vocabulario neutro (FAILURE_REASONS de keel-core).
//
// Lo que NO genera: la lógica de los casos de uso (cuándo se llama al puerto y qué transición
// aplica cada handler), que es del diseño y la escribe el agente con la skill de la pasarela.

import { javaFile, javaPath, subPackage } from './render.js';
import { pascalCase } from '../lib/naming.js';
import { AUTHORIZE_REJECTION_NOTE, CURRENCY_MINOR_UNITS, CURRENCY_TABLE_PUBLISHED, PAYMENT_NOTICE_PATH, tracksRefundInFlight } from '@keel-system/keel-core/gen/payment-gateways';
import { PAYMENT_SWEEP_PARAMETERS } from '@keel-system/keel-core/gen/payments-model';
import { scheduledByTimer } from '@keel-system/keel-core/gen/timer-plan';
import { OUTBOUND_POLICY_CLASS, outboundPolicyImport } from './outbound-address.js';
import * as stripe from './payment-gateways/stripe.js';
import * as mercadopago from './payment-gateways/mercadopago.js';

export const DOMAIN_PKG = 'domain.payment';
export const PORT_PKG = 'application.port.out';
export const APP_PKG = 'application.payment';
export const INFRA_PKG = 'infrastructure.payment';
const ENUMS_PKG = 'domain.enums';

// La ruta del aviso de la pasarela es neutral: la seguridad de los dos generadores la deja pasar.
export { PAYMENT_NOTICE_PATH };

const GATEWAY_MODULES = { stripe, mercadopago };

export function generate(model) {
  const payments = model.payments;
  if (!payments) return [];
  const gatewayModule = GATEWAY_MODULES[payments.gateway.id];
  if (!gatewayModule) throw new Error(`payments: la pasarela '${payments.gateway.id}' no tiene módulo de generación`);
  return [
    renderGatewayStatus(model),
    renderGatewayOutcome(model),
    renderPaymentSource(model),
    renderChargeRequest(model),
    renderUnavailable(model),
    ...renderSavedMethod(model),
    renderPort(model),
    renderOutcomeApplier(model),
    renderNotices(model),
    renderReconciliation(model),
    renderProperties(model),
    renderHttpConfig(model),
    renderCurrencies(model),
    renderMoneyAmounts(model),
    renderNoticeVerifierPort(model),
    renderInvalidNotice(model),
    renderNoticeController(model),
    ...gatewayModule.generate(model, context(model))
  ];
}

/** Lo que los módulos de cada pasarela necesitan saber de la parte neutra. */
export function context(model) {
  const base = model.service.basePackage;
  return {
    domainPkg: `${base}.${DOMAIN_PKG}`,
    portPkg: `${base}.${PORT_PKG}`,
    infraPkg: `${base}.${INFRA_PKG}`,
    failureEnum: `${base}.${ENUMS_PKG}.${model.payments.record.failureReasonType}`,
    failureEnumName: model.payments.record.failureReasonType,
    failureConstant: (literal) => model.payments.failureReasons.find((entry) => entry.literal === literal).constant
  };
}

// ─── Dominio: el vocabulario neutro del puerto ───────────────────────────────

function renderGatewayStatus(model) {
  const body = `/**
 * El estado de un cobro tal como lo ve la pasarela, en un vocabulario que no depende de cuál sea.
 * Cada adaptador traduce a estos valores los estados de la suya.
 */
public enum GatewayStatus {
    /** La pasarela lo tiene, pero todavía no hay desenlace. */
    PENDING,
    /** Espera a que el cliente se autentique (3DS, redirección). */
    ACTION_REQUIRED,
    /** Importe retenido, pendiente de captura. */
    AUTHORIZED,
    /** Cobrado. */
    CAPTURED,
    /** Devuelto, todo o en parte. */
    REFUNDED,
    /** La autorización se anuló o caducó. */
    CANCELED,
    /** El cobro no se hizo. */
    FAILED,
    /** La pasarela no conoce el cobro: la petición no le llegó nunca. */
    NOT_FOUND
}`;
  return file(model, DOMAIN_PKG, 'GatewayStatus', [], body);
}

function renderGatewayOutcome(model) {
  const { failureReasonType } = model.payments.record;
  const failureEnum = `${model.service.basePackage}.${ENUMS_PKG}.${failureReasonType}`;
  const body = `/**
 * Lo que la pasarela dice de un cobro, ya traducido. Es la ÚNICA forma en que un desenlace entra
 * en el servicio, venga de la respuesta síncrona, del aviso o del barrido: el aviso no se lee,
 * se consulta.
 *
 * @param status           el estado neutro
 * @param reference        la referencia de negocio del cobro, que el adaptador manda a la pasarela
 *                         y la pasarela devuelve; es lo que identifica el cobro en este servicio
 * @param gatewayPaymentId el id que asignó la pasarela, o null si no llegó a asignarlo
 * @param failureReason    con FAILED, el motivo en el vocabulario neutro; null en otro caso
 * @param customerAction   con ACTION_REQUIRED, la acción del cliente, opaca (la consume el
 *                         componente de la pasarela en el navegador); null en otro caso
 * @param refundedAmount   con REFUNDED, lo devuelto en ESTA devolución en unidades mayores, nunca el acumulado devuelto
 *                         sobre el cobro; null en otro caso
 */
public record GatewayOutcome(GatewayStatus status, String reference, String gatewayPaymentId,
        ${failureReasonType} failureReason, String customerAction, BigDecimal refundedAmount) {

    public GatewayOutcome {
        Objects.requireNonNull(status, "status");
    }

    public static GatewayOutcome of(GatewayStatus status, String reference, String gatewayPaymentId) {
        return new GatewayOutcome(status, reference, gatewayPaymentId, null, null, null);
    }

    public static GatewayOutcome failed(String reference, String gatewayPaymentId, ${failureReasonType} reason) {
        return new GatewayOutcome(GatewayStatus.FAILED, reference, gatewayPaymentId, reason, null, null);
    }

    public static GatewayOutcome actionRequired(String reference, String gatewayPaymentId, String customerAction) {
        return new GatewayOutcome(GatewayStatus.ACTION_REQUIRED, reference, gatewayPaymentId, null, customerAction, null);
    }

    public static GatewayOutcome refunded(String reference, String gatewayPaymentId, BigDecimal refundedAmount) {
        return new GatewayOutcome(GatewayStatus.REFUNDED, reference, gatewayPaymentId, null, null, refundedAmount);
    }

    /** La pasarela no conoce el cobro: la petición no le llegó nunca. */
    public static GatewayOutcome notFound(String reference) {
        return new GatewayOutcome(GatewayStatus.NOT_FOUND, reference, null, null, null, null);
    }
}`;
  return file(model, DOMAIN_PKG, 'GatewayOutcome', ['java.math.BigDecimal', 'java.util.Objects', failureEnum], body);
}

function renderPaymentSource(model) {
  const body = `/**
 * Con qué se paga, siempre como referencia OPACA de la pasarela. Nunca un dato de tarjeta.
 *
 * @param kind  TOKEN si lo produjo el componente de la pasarela con el cliente delante; SAVED si es
 *              la referencia de un medio guardado (cliente ausente)
 * @param value el token, o la referencia que devolvió {@link ${portRef(model)}#savePaymentMethod}
 */
public record PaymentSource(Kind kind, String value) {

    public enum Kind { TOKEN, SAVED }

    public PaymentSource {
        Objects.requireNonNull(kind, "kind");
        if (value == null || value.isBlank()) {
            throw new IllegalArgumentException("Un medio de pago necesita su referencia");
        }
    }

    public static PaymentSource token(String token) {
        return new PaymentSource(Kind.TOKEN, token);
    }

    public static PaymentSource saved(String gatewayReference) {
        return new PaymentSource(Kind.SAVED, gatewayReference);
    }
}`;
  return file(model, DOMAIN_PKG, 'PaymentSource', ['java.util.Objects'], body);
}

function renderChargeRequest(model) {
  const body = `/**
 * Un cobro a pedir a la pasarela.
 *
 * @param reference   la referencia de negocio del cobro (payments.charge.reference: ${model.payments.charge.reference}).
 *                    De ella sale la clave de idempotencia hacia la pasarela, y la pasarela la
 *                    devuelve en cada consulta: es lo que permite reconciliar un cobro sin respuesta
 * @param amount      el importe en unidades mayores (12.50); la conversión es del adaptador
 * @param currency    ISO 4217
 * @param source      con qué se paga
 */
public record ChargeRequest(String reference, BigDecimal amount, String currency, PaymentSource source) {

    public ChargeRequest {
        Objects.requireNonNull(reference, "reference");
        Objects.requireNonNull(amount, "amount");
        Objects.requireNonNull(currency, "currency");
        Objects.requireNonNull(source, "source");
        if (amount.signum() <= 0) {
            throw new IllegalArgumentException("El importe de un cobro tiene que ser positivo");
        }
    }
}`;
  return file(model, DOMAIN_PKG, 'ChargeRequest', ['java.math.BigDecimal', 'java.util.Objects'], body);
}

function renderUnavailable(model) {
  const body = `/**
 * La pasarela no contestó, o contestó con un error suyo (5xx, timeout, conexión): NO se sabe si
 * hizo lo que se le pidió. La acción se queda en su estado en vuelo y la resuelve el barrido de
 * reconciliación. Lo que no se hace nunca es repetirla a ciegas: puede cobrar o devolver dos veces.
 */
public class PaymentGatewayUnavailableException extends RuntimeException {

    public PaymentGatewayUnavailableException(String message, Throwable cause) {
        super(message, cause);
    }
}`;
  return file(model, DOMAIN_PKG, 'PaymentGatewayUnavailableException', [], body);
}

/**
 * Lo que devuelve guardar un medio (DSL 2.33, corrida payment de prueba-gelsa, G9): la referencia opaca y el resumen de
 * la tarjeta que informa la pasarela, más las dos negativas que el handler tiene que distinguir. Con un `String` se
 * perdía el resumen (que `savePaymentMethod.cardDetails` pide guardar) y el 3DS salía como un rechazo más.
 */
function renderSavedMethod(model) {
  if (!model.payments.savePaymentMethod) return [];
  const card = `/**
 * El resumen visible de la tarjeta guardada, tal como lo informa la pasarela: nunca el número completo. Un campo que la
 * pasarela no informa llega null.
 */
public record SavedCard(String brand, String last4, Integer expMonth, Integer expYear) {
}`;
  const saved = `/**
 * Un medio de pago guardado en la pasarela.
 *
 * @param reference la referencia opaca de la pasarela: no sale nunca del servicio
 * @param card el resumen de la tarjeta, o null si la pasarela no lo devolvió
 */
public record SavedPaymentMethod(String reference, SavedCard card) {
}`;
  const rejected = `/**
 * La pasarela no acepta el medio de pago: el token no vale (inválido, caducado o ya usado) o rechaza la tarjeta. No se
 * guardó nada, y repetir con el mismo token da lo mismo.
 */
public class PaymentMethodRejectedException extends RuntimeException {

    public PaymentMethodRejectedException(String message, Throwable cause) {
        super(message, cause);
    }
}`;
  const authentication = `/**
 * La pasarela exige autenticar al cliente (3DS) para guardar la tarjeta. No es un rechazo del medio: el cliente puede
 * completar la autenticación al tokenizar y volver a pedir el guardado. No se guardó nada.
 */
public class PaymentMethodAuthenticationRequiredException extends RuntimeException {

    public PaymentMethodAuthenticationRequiredException(String message, Throwable cause) {
        super(message, cause);
    }
}`;
  return [
    file(model, DOMAIN_PKG, 'SavedCard', [], card),
    file(model, DOMAIN_PKG, 'SavedPaymentMethod', [], saved),
    file(model, DOMAIN_PKG, 'PaymentMethodRejectedException', [], rejected),
    file(model, DOMAIN_PKG, 'PaymentMethodAuthenticationRequiredException', [], authentication)
  ];
}

// ─── Puerto ──────────────────────────────────────────────────────────────────

function portRef(model) {
  return `${model.service.basePackage}.${PORT_PKG}.PaymentGateway`;
}

function renderPort(model) {
  const payments = model.payments;
  const domain = `${model.service.basePackage}.${DOMAIN_PKG}`;
  const methods = [
    `    /**
     * Pide el cobro (${payments.captureLater ? 'solo lo AUTORIZA: flow authorize-capture' : 'autoriza y captura: flow single-step'}).
     * El cobro tiene que estar registrado ANTES de llamar: si esto lanza, se queda en duda. ${AUTHORIZE_REJECTION_NOTE}
     *
     * @throws PaymentGatewayUnavailableException si no se sabe qué hizo la pasarela
     */
    GatewayOutcome authorize(ChargeRequest request);`
  ];
  if (payments.capture) {
    methods.push(`    /**
     * Captura lo autorizado${payments.capture.amount ? '; con amount, solo esa parte (el resto se libera), en la moneda del cobro' : ''}.
     * El cobro tiene que estar ya en su estado en vuelo (${payments.capture.inFlight}).
     */
    GatewayOutcome capture(String reference, String gatewayPaymentId${payments.capture.amount ? ', BigDecimal amount, String currency' : ''});`);
  }
  if (payments.void) {
    methods.push(`    /** Anula la autorización. El cobro tiene que estar ya en ${payments.void.inFlight}. */
    GatewayOutcome voidAuthorization(String reference, String gatewayPaymentId);`);
  }
  if (payments.refund) {
    methods.push(`    /**
     * Devuelve lo cobrado${payments.refund.amount ? '; con amount null, todo. La moneda es la del cobro: la pasa quien llama,\n     * que la conoce, en vez de pedírsela a la pasarela con una llamada más' : ''}. El cobro tiene que estar ya en
     * ${payments.refund.inFlight}. Si la pasarela la rechaza, el resultado NO es REFUNDED.${payments.refund.reference ? `
     * refundReference es la clave de negocio de ESTA devolución (${payments.refund.reference}): con devoluciones parciales
     * un cobro tiene varias, y la clave de idempotencia ante la pasarela es una por devolución.` : ''}
     */
    GatewayOutcome refund(String reference, ${payments.refund.reference ? 'String refundReference, ' : ''}String gatewayPaymentId${payments.refund.amount ? ', BigDecimal amount, String currency' : ''});`);
  }
  methods.push(`    /**
     * El estado de un cobro según la pasarela. Con gatewayPaymentId null —la pasarela no llegó a
     * contestar— se busca por la referencia, que el adaptador le mandó al pedirlo.
     */
    GatewayOutcome status(String reference, String gatewayPaymentId);`);
  if (tracksRefundInFlight(payments)) {
    methods.push(`    /**
     * El desenlace de UNA devolución en vuelo, la de refundReference (corrida payment-spring): REFUNDED con el importe de
     * ESA devolución, PENDING si la pasarela aún la procesa, o CAPTURED si no le llegó o la rechazó (el estado del que
     * salió). La consulta del cobro solo sabe el acumulado devuelto, y con una devolución anterior daría por hecha una
     * que no llegó. alreadyRefunded es lo que el registro ya cuenta como devuelto, sin esta devolución: lo usa la
     * pasarela que no guarda referencia propia en sus devoluciones (keel-core: REFUND_TRANSLATIONS).
     *
     * @throws PaymentGatewayUnavailableException si no contestó
     */
    GatewayOutcome refundStatus(String reference, String refundReference, String gatewayPaymentId, BigDecimal alreadyRefunded);`);
  }
  if (payments.savePaymentMethod) {
    methods.push(`    /**
     * Guarda un medio de pago para cobrarlo sin el cliente delante.
     *
     * @return la referencia opaca de la pasarela (no sale nunca del servicio) y el resumen de la tarjeta
     * @throws PaymentMethodRejectedException si la pasarela no acepta el medio
     * @throws PaymentMethodAuthenticationRequiredException si exige autenticar al cliente (3DS) para guardarlo
     * @throws PaymentGatewayUnavailableException si no contestó: no se sabe si lo guardó
     */
    SavedPaymentMethod savePaymentMethod(String token, String payerReference);`);
  }
  const body = `/**
 * La pasarela de pago, vista desde los casos de uso. No nombra ninguna: la implementación la eligió
 * build con el stack (keel-stack.json → paymentGateway) y se cambia regenerando, sin tocar el diseño.
 * Este archivo es idéntico con cualquier pasarela (test/payment-parity.test.js).
 */
public interface PaymentGateway {

${methods.join('\n\n')}
}`;
  const imports = [`${domain}.ChargeRequest`, `${domain}.GatewayOutcome`, `${domain}.PaymentGatewayUnavailableException`];
  if (payments.savePaymentMethod) {
    imports.push(`${domain}.SavedPaymentMethod`, `${domain}.PaymentMethodRejectedException`, `${domain}.PaymentMethodAuthenticationRequiredException`);
  }
  if (payments.capture?.amount || payments.refund?.amount || tracksRefundInFlight(payments)) imports.push('java.math.BigDecimal');
  return file(model, PORT_PKG, 'PaymentGateway', imports, body);
}

// ─── Aplicación: de un desenlace a la operación del diseño que lo aplica ─────

function argExpression(arg) {
  switch (arg.slot) {
    case 'reference':
      return 'outcome.reference()';
    case 'gatewayPaymentId':
      return 'outcome.gatewayPaymentId()';
    case 'failureReason':
      return 'outcome.failureReason()';
    case 'customerAction':
      return 'outcome.customerAction()';
    case 'refundedAmount':
      return 'outcome.refundedAmount()';
    default:
      return `null /* TODO(keel): '${arg.name}' no lo nombra la capa payments (CHK-PAYMENTS-OUTCOME-INPUT-UNBACKED): decídelo aquí */`;
  }
}

function renderOutcomeApplier(model) {
  const payments = model.payments;
  const base = model.service.basePackage;
  const imports = [
    `${base}.${DOMAIN_PKG}.GatewayOutcome`,
    `${base}.${PORT_PKG}.CommandDispatcher`,
    'org.springframework.stereotype.Component'
  ];
  const cases = payments.outcomeCommands.map((command) => {
    const pkg = command.messageKind === 'query' ? 'application.queries' : 'application.commands';
    imports.push(`${base}.${pkg}.${command.messageClass}`);
    const args = command.args.map(argExpression).join(',\n                    ');
    return `            case ${command.status} -> dispatcher.dispatch(new ${command.messageClass}(
                    ${args}));`;
  });
  const body = `/**
 * Aplica un desenlace de la pasarela con la operación del diseño que le corresponde
 * (payments.outcomes). Es el único sitio donde un {@link GatewayOutcome} se convierte en un cambio
 * del registro, venga de la respuesta síncrona, del aviso o del barrido.
 *
 * <p>Los handlers de esas operaciones tienen que ser <b>idempotentes</b>: el mismo desenlace puede
 * llegar por dos caminos, y uno tardío puede encontrar el cobro fuera del estado de origen. En los dos
 * casos no se hace nada y no es un error (docs/dsl/payments.md § Los desenlaces). Dos desenlaces
 * DISTINTOS a la vez los arbitra el bloqueo optimista.
 */
@Component
public class PaymentOutcomeApplier {

    private final CommandDispatcher dispatcher;

    public PaymentOutcomeApplier(CommandDispatcher dispatcher) {
        this.dispatcher = dispatcher;
    }

    /** PENDING y NOT_FOUND no son desenlaces: el llamante decide qué hacer con ellos. */
    public void apply(GatewayOutcome outcome) {
        switch (outcome.status()) {
${cases.join('\n')}
            default -> {
                // Sin desenlace que aplicar.
            }
        }
    }
}`;
  return file(model, APP_PKG, 'PaymentOutcomeApplier', imports, body);
}

function renderNotices(model) {
  const base = model.service.basePackage;
  const body = `/**
 * Lo que se hace con un aviso de la pasarela YA VERIFICADO: preguntarle el estado del cobro y aplicar
 * el desenlace. El contenido del aviso no se usa para nada más que para saber de qué cobro habla.
 */
@Component
public class PaymentNotices {

    private final PaymentGateway gateway;
    private final PaymentOutcomeApplier applier;

    public PaymentNotices(PaymentGateway gateway, PaymentOutcomeApplier applier) {
        this.gateway = gateway;
        this.applier = applier;
    }

    public void onNotice(String gatewayPaymentId) {
        GatewayOutcome outcome = gateway.status(null, gatewayPaymentId);
        if (outcome.status() == GatewayStatus.PENDING || outcome.status() == GatewayStatus.NOT_FOUND) {
            return;
        }
        applier.apply(outcome);
    }
}`;
  return file(
    model,
    APP_PKG,
    'PaymentNotices',
    [
      `${base}.${DOMAIN_PKG}.GatewayOutcome`,
      `${base}.${DOMAIN_PKG}.GatewayStatus`,
      `${base}.${PORT_PKG}.PaymentGateway`,
      'org.springframework.stereotype.Component'
    ],
    body
  );
}

/**
 * El umbral del barrido de pagos: su clave propia o, con `payments.reconciliation.unansweredAfter` (DSL 2.33), la
 * propiedad del parámetro en segundos, la forma de stalledAfter. Sin clave propia no hay dos umbrales que ajustar.
 */
function sweepThresholdValue(model) {
  const parameter = model.payments.reconciliation.unansweredParameter;
  return parameter
    ? `@Value("#{\${${parameter.property}} * ${parameter.unitSeconds}}")`
    : `@Value("\${${PAYMENT_SWEEP_PARAMETERS.unansweredAfterSeconds.key}}")`;
}

function renderReconciliation(model) {
  const payments = model.payments;
  const base = model.service.basePackage;
  const notReceived = payments.failureReasons.find((entry) => entry.literal === 'notReceived').constant;
  const body = `/**
 * La consulta del barrido de reconciliación (${payments.reconciliation.sweep}) para UN cobro que espera
 * desenlace: le pregunta a la pasarela y aplica lo que diga.
 *
 * <p>Lo que no hace es elegir los candidatos ni reclamarlos: el handler del barrido los pide con
 * {@code ${payments.record.entity}Repository.claimForPaymentSweep(staleBefore(now), batchSize())}, que build ya generó
 * (G11 de la corrida payment de prueba-gelsa: lo escribía el agente, y un {@code @Modifying} bajo el
 * {@code @Transactional(readOnly = true)} de la clase fallaba). Ese método devuelve los cobros en
 * ${payments.awaitingStates.join(', ')} cuyo ${payments.record.awaitingSince} es anterior a {@link #staleBefore},
 * ya RECLAMADOS —con ${payments.record.awaitingSince} renovado y confirmado—, y el handler llama aquí con cada uno.${
   scheduledByTimer(model, payments.reconciliation.sweep)
     ? `
 *
 * <p>El barrido lo dispara el cronómetro en una réplica por tick, y el tick DRENA: el reclamo generado ya avisa del
 * lote lleno con {@code SweepPass.claimed(...)}, así que el tick repetirá la pasada sin que el handler haga nada.`
     : ''
 }
 */
@Component
public class PaymentReconciliation {

    private final PaymentGateway gateway;
    private final PaymentOutcomeApplier applier;
    private final long unansweredAfterSeconds;
    private final int batchSize;

    public PaymentReconciliation(PaymentGateway gateway, PaymentOutcomeApplier applier,
            ${sweepThresholdValue(model)} long unansweredAfterSeconds,
            @Value("\${${PAYMENT_SWEEP_PARAMETERS.batchSize.key}:${PAYMENT_SWEEP_PARAMETERS.batchSize.default}}") int batchSize) {
        if (unansweredAfterSeconds < 1 || batchSize < 1) {
            throw new IllegalArgumentException("El umbral y el lote del barrido de pagos tienen que ser positivos");
        }
        this.gateway = gateway;
        this.applier = applier;
        this.unansweredAfterSeconds = unansweredAfterSeconds;
        this.batchSize = batchSize;
    }

    /** El corte del barrido: un cobro que espera desde antes de este instante lleva demasiado sin desenlace. */
    public Instant staleBefore(Instant now) {
        return now.minusSeconds(unansweredAfterSeconds);
    }

    /**
     * Cuántos cobros consulta una pasada como máximo ({@code ${PAYMENT_SWEEP_PARAMETERS.batchSize.key}}): capacidad, no
     * diseño. Sin cota, una tanda con miles de atascados son miles de llamadas a la pasarela en una sola pasada.
     */
    public int batchSize() {
        return batchSize;
    }

    /**
     * @return el estado que dio la pasarela. Con PENDING no se aplica nada: el cobro se queda para la
     *         siguiente pasada. Con NOT_FOUND solo se aplica notReceived si el cobro no tiene id de la pasarela. Con el estado del que salió una acción de seguimiento (AUTHORIZED tras
     *         capturing o canceling, CAPTURED tras refunding), la acción no llegó a hacerse y el
     *         handler devuelve el cobro a ese estado.
     */
    public GatewayStatus consult(String reference, String gatewayPaymentId) {
        GatewayOutcome outcome = gateway.status(reference, gatewayPaymentId);
        if (outcome.status() == GatewayStatus.NOT_FOUND) {
            // Sin id de la pasarela, la petición no llegó nunca: el cobro falló sin que nadie cobrara nada. Con id, la
            // pasarela lo conoció y ya no lo encuentra (un cobro en vuelo de una captura, una anulación o una
            // devolución): no se da por fallido aquí; lo decide el handler con las reglas del barrido.
            if (gatewayPaymentId == null || gatewayPaymentId.isEmpty()) {
                applier.apply(GatewayOutcome.failed(reference, null, ${payments.record.failureReasonType}.${notReceived}));
            }
            return GatewayStatus.NOT_FOUND;
        }
        if (outcome.status() != GatewayStatus.PENDING) {
            applier.apply(outcome);
        }
        return outcome.status();
    }${tracksRefundInFlight(payments) ? `

    /**
     * La consulta de un cobro en ${payments.refund.inFlight}: el desenlace de SU devolución en vuelo, no el del cobro, que solo
     * sabe el acumulado devuelto (corrida payment-spring).
     *
     * @param refundReference la referencia de la devolución pendiente del cobro (${payments.refund.reference})
     * @param alreadyRefunded lo que el registro ya cuenta como devuelto, sin esa devolución
     * @return REFUNDED (ya aplicado, con el importe de ESA devolución), PENDING (sigue en ${payments.refund.inFlight}) o
     *         CAPTURED: la devolución no llegó a la pasarela o la rechazó, y el handler devuelve el cobro a ese estado
     */
    public GatewayStatus consultRefund(String reference, String refundReference, String gatewayPaymentId, BigDecimal alreadyRefunded) {
        GatewayOutcome outcome = gateway.refundStatus(reference, refundReference, gatewayPaymentId, alreadyRefunded);
        if (outcome.status() == GatewayStatus.REFUNDED) {
            applier.apply(outcome);
        }
        return outcome.status();
    }` : ''}
}`;
  return file(
    model,
    APP_PKG,
    'PaymentReconciliation',
    [
      `${base}.${DOMAIN_PKG}.GatewayOutcome`,
      `${base}.${DOMAIN_PKG}.GatewayStatus`,
      `${base}.${ENUMS_PKG}.${payments.record.failureReasonType}`,
      `${base}.${PORT_PKG}.PaymentGateway`,
      ...(tracksRefundInFlight(payments) ? ['java.math.BigDecimal'] : []),
      'java.time.Instant',
      'org.springframework.beans.factory.annotation.Value',
      'org.springframework.stereotype.Component'
    ],
    body
  );
}

// ─── Infraestructura común ───────────────────────────────────────────────────

function renderProperties(model) {
  const body = `/**
 * La configuración de la pasarela. Los valores son dato de despliegue: en producción la credencial y
 * el secreto de firma vienen del entorno sin default (las variables están en
 * parameters/production/payments.yaml), y en local la URL apunta a la pasarela de prueba de infra/.
 *
 * @param baseUrl                 la URL de la API de la pasarela
 * @param apiKey                  la credencial con la que se le habla
 * @param webhookSecret           el secreto con el que firma sus avisos
 * @param connectTimeout          cuánto se espera para conectar
 * @param readTimeout             cuánto se espera la respuesta; superado, la acción queda EN DUDA
 * @param noticeToleranceSeconds  la antigüedad máxima de un aviso firmado (contra la repetición)
 */
@ConfigurationProperties(prefix = "payments.gateway")
public record PaymentGatewayProperties(String baseUrl, String apiKey, String webhookSecret, Duration connectTimeout,
        Duration readTimeout, long noticeToleranceSeconds) {
}`;
  return file(model, INFRA_PKG, 'PaymentGatewayProperties', ['java.time.Duration', 'org.springframework.boot.context.properties.ConfigurationProperties'], body);
}

function renderHttpConfig(model) {
  const body = `/**
 * El cliente HTTP de la pasarela. Sin reintentos a propósito: reintentar una escritura que la
 * pasarela pudo haber hecho es cobrar dos veces. Una respuesta que no llega deja la acción en duda,
 * y eso lo resuelve el barrido preguntando.
 *
 * <p>El HttpClient del JDK lo construye la política de direcciones salientes (filtro anti-SSRF,
 * HTTP/1.1, sin seguir redirecciones). Un host filtrado lanza FilteredHostException, que NO es un
 * RestClientException: no deja la acción en duda, porque no salió nada; se propaga como error de
 * configuración.
 */
@Configuration
@EnableConfigurationProperties(PaymentGatewayProperties.class)
public class PaymentGatewayHttpConfig {

    @Bean
    public RestClient paymentGatewayRestClient(PaymentGatewayProperties properties,
            ${OUTBOUND_POLICY_CLASS} outboundAddressPolicy) {
        JdkClientHttpRequestFactory requestFactory =
                new JdkClientHttpRequestFactory(outboundAddressPolicy.httpClient(properties.connectTimeout()));
        requestFactory.setReadTimeout(properties.readTimeout());
        return RestClient.builder()
                .baseUrl(properties.baseUrl())
                .requestFactory(requestFactory)
                .build();
    }
}`;
  return file(
    model,
    INFRA_PKG,
    'PaymentGatewayHttpConfig',
    [
      outboundPolicyImport(model),
      'org.springframework.boot.context.properties.EnableConfigurationProperties',
      'org.springframework.context.annotation.Bean',
      'org.springframework.context.annotation.Configuration',
      'org.springframework.http.client.JdkClientHttpRequestFactory',
      'org.springframework.web.client.RestClient'
    ],
    body
  );
}

/** Las monedas vigentes de ISO 4217 en el DOMINIO (G5): la misma tabla en los cuatro generadores, que lee MoneyAmounts. */
export const CURRENCIES_CLASS = 'Currencies';

/** Lo que la nota del handler dice de la tabla (currencyNote de keel-core), con los nombres de Java. */
export const CURRENCY_NOTE_NAMES = Object.freeze({
  table: `${DOMAIN_PKG}.${CURRENCIES_CLASS}`,
  digits: `${CURRENCIES_CLASS}.minorUnits(currency)`,
  fits: `${CURRENCIES_CLASS}.fitsScale(amount, currency)`,
  absent: '-1',
  platform: 'java.util.Currency, que acepta monedas retiradas y no conoce UYW'
});

function renderCurrencies(model) {
  const entries = Object.entries(CURRENCY_MINOR_UNITS)
    .reduce((lines, [code, digits], index) => {
      if (index % 6 === 0) lines.push([]);
      lines[lines.length - 1].push(`Map.entry("${code}", ${digits})`);
      return lines;
    }, [])
    .map((line) => `            ${line.join(', ')}`)
    .join(',\n');
  const body = `/**
 * Las monedas vigentes de ISO 4217 (List One publicada el ${CURRENCY_TABLE_PUBLISHED}) y los decimales de su unidad menor.
 * Es la tabla de keel-core, la misma en los cuatro generadores, escrita aquí tal cual a propósito: java.util.Currency
 * acepta monedas retiradas (ESP, DEM…) y no conoce UYW. Con ella decide el dominio si una moneda es vigente y si un
 * importe se escribe en ella sin redondear; MoneyAmounts la lee para convertir el importe para la pasarela.
 */
public final class ${CURRENCIES_CLASS} {

    private static final Map<String, Integer> MINOR_UNITS = Map.ofEntries(
${entries});

    private ${CURRENCIES_CLASS}() {
    }

    /** Los decimales de la unidad menor de la moneda, o -1 si no es un código vigente (se compara tal cual: «eur» no es EUR). */
    public static int minorUnits(String currency) {
        Integer digits = currency == null ? null : MINOR_UNITS.get(currency);
        return digits == null ? -1 : digits;
    }

    /** Si la moneda es un código vigente de ISO 4217 con unidad menor. */
    public static boolean isCurrent(String currency) {
        return minorUnits(currency) >= 0;
    }

    /** Si el importe se escribe en la moneda sin redondear: 12.500 EUR sí (los ceros a la derecha no cuentan), 12.505 EUR no. */
    public static boolean fitsScale(BigDecimal amount, String currency) {
        int digits = minorUnits(currency);
        return digits >= 0 && amount != null && amount.stripTrailingZeros().scale() <= digits;
    }
}`;
  return file(model, DOMAIN_PKG, CURRENCIES_CLASS, ['java.math.BigDecimal', 'java.util.Map'], body);
}

function renderMoneyAmounts(model) {
  const body = `/**
 * La conversión entre el importe del diseño (decimal en unidades mayores) y el de la pasarela.
 * Nunca redondea: un importe con más decimales de los que admite la moneda es un error, no un
 * céntimo que se pierde. Los decimales de cada moneda son los de ${CURRENCIES_CLASS}, la tabla del dominio.
 */
public final class MoneyAmounts {

    private MoneyAmounts() {
    }

    /** 12.50 EUR → 1250. */
    public static long toMinorUnits(BigDecimal amount, String currency) {
        int digits = digitsOf(currency);
        try {
            return amount.setScale(digits, RoundingMode.UNNECESSARY).movePointRight(digits).longValueExact();
        } catch (ArithmeticException tooPrecise) {
            throw new IllegalArgumentException(
                    "El importe " + amount + " tiene más decimales de los que admite " + currency, tooPrecise);
        }
    }

    /** 1250 EUR → 12.50. */
    public static BigDecimal fromMinorUnits(long minor, String currency) {
        return BigDecimal.valueOf(minor, digitsOf(currency));
    }

    /** El importe como lo escribe una pasarela que trabaja en unidades mayores: "12.50". */
    public static String toMajorUnits(BigDecimal amount, String currency) {
        int digits = digitsOf(currency);
        try {
            return amount.setScale(digits, RoundingMode.UNNECESSARY).toPlainString();
        } catch (ArithmeticException tooPrecise) {
            throw new IllegalArgumentException(
                    "El importe " + amount + " tiene más decimales de los que admite " + currency, tooPrecise);
        }
    }

    /** Los decimales de la moneda; una que no es vigente no se cobra. */
    private static int digitsOf(String currency) {
        int digits = ${CURRENCIES_CLASS}.minorUnits(currency);
        if (digits < 0) {
            throw new IllegalArgumentException("Moneda desconocida: " + currency);
        }
        return digits;
    }
}`;
  return file(model, INFRA_PKG, 'MoneyAmounts', ['java.math.BigDecimal', 'java.math.RoundingMode', `${model.service.basePackage}.${DOMAIN_PKG}.${CURRENCIES_CLASS}`], body);
}

function renderNoticeVerifierPort(model) {
  const body = `/**
 * Verifica un aviso de la pasarela y dice de qué cobro habla. Cada pasarela firma a su manera; la
 * implementación es la de la pasarela elegida.
 */
public interface PaymentNoticeVerifier {

    /**
     * @param body    el cuerpo CRUDO, tal como llegó: la firma se calcula sobre estos bytes, no sobre
     *                un JSON re-serializado
     * @param headers las cabeceras de la petición
     * @param query   los parámetros de la URL
     * @return el id de la pasarela del cobro del que habla el aviso, o vacío si es un aviso válido que
     *         no habla de ningún cobro
     * @throws InvalidPaymentNoticeException si la firma no verifica o el aviso es demasiado antiguo
     */
    Optional<String> verify(byte[] body, HttpHeaders headers, Map<String, String> query);
}`;
  return file(model, INFRA_PKG, 'PaymentNoticeVerifier', ['java.util.Map', 'java.util.Optional', 'org.springframework.http.HttpHeaders'], body);
}

function renderInvalidNotice(model) {
  const body = `/** Un aviso que no firma la pasarela, o que llega fuera de su ventana. */
public class InvalidPaymentNoticeException extends RuntimeException {

    public InvalidPaymentNoticeException(String message) {
        super(message);
    }
}`;
  return file(model, INFRA_PKG, 'InvalidPaymentNoticeException', [], body);
}

function renderNoticeController(model) {
  const base = model.service.basePackage;
  const body = `/**
 * El aviso de la pasarela. Entra sin credencial —quien llama es la pasarela, que no tiene identidad
 * aquí— y lo protege la FIRMA: se verifica sobre el cuerpo crudo antes de hacer nada. Un aviso que
 * no verifica se responde con 401 y no se consulta nada; uno que verifica tampoco decide nada: el
 * desenlace se le pregunta a la pasarela (PaymentNotices).
 */
@RestController
@RequestMapping("${PAYMENT_NOTICE_PATH}")
public class PaymentNoticeController {

    private static final Logger log = LoggerFactory.getLogger(PaymentNoticeController.class);

    private final PaymentNoticeVerifier verifier;
    private final PaymentNotices notices;

    public PaymentNoticeController(PaymentNoticeVerifier verifier, PaymentNotices notices) {
        this.verifier = verifier;
        this.notices = notices;
    }

    @PostMapping
    public ResponseEntity<Void> receive(@RequestBody(required = false) byte[] body, @RequestHeader HttpHeaders headers,
            @RequestParam Map<String, String> query) {
        Optional<String> gatewayPaymentId;
        try {
            gatewayPaymentId = verifier.verify(body == null ? new byte[0] : body, headers, query);
        } catch (InvalidPaymentNoticeException invalid) {
            log.warn("Aviso de la pasarela rechazado: {}", invalid.getMessage());
            return ResponseEntity.status(HttpStatus.UNAUTHORIZED).build();
        }
        gatewayPaymentId.ifPresent(notices::onNotice);
        return ResponseEntity.ok().build();
    }
}`;
  return file(
    model,
    INFRA_PKG,
    'PaymentNoticeController',
    [
      `${base}.${APP_PKG}.PaymentNotices`,
      'java.util.Map',
      'java.util.Optional',
      'org.slf4j.Logger',
      'org.slf4j.LoggerFactory',
      'org.springframework.http.HttpHeaders',
      'org.springframework.http.HttpStatus',
      'org.springframework.http.ResponseEntity',
      'org.springframework.web.bind.annotation.PostMapping',
      'org.springframework.web.bind.annotation.RequestBody',
      'org.springframework.web.bind.annotation.RequestHeader',
      'org.springframework.web.bind.annotation.RequestMapping',
      'org.springframework.web.bind.annotation.RequestParam',
      'org.springframework.web.bind.annotation.RestController'
    ],
    body
  );
}

// ─── Utilidades ──────────────────────────────────────────────────────────────

function file(model, subpackage, className, imports, body) {
  return { path: javaPath(model, subpackage, className), content: javaFile(subPackage(model, subpackage), imports, body) };
}

/** El nombre de la clase del adaptador de la pasarela elegida (lo usan readme, skills y tests). */
export function adapterClass(model) {
  return `${pascalCase(model.payments.gateway.id)}PaymentGateway`;
}

/**
 * Lo que los dos adaptadores escriben igual al guardar un medio (DSL 2.33, G9): el resumen de la tarjeta leído de las
 * rutas de su traducción (`savedCard` de keel-core/gen/payment-gateways.js) y la clasificación de un 4xx entre la
 * autenticación que pide (3DS, `saveAuthenticationCodes`) y el rechazo del medio. Las rutas son DATOS de keel-core: el
 * doble de prueba (`savedCardResponse`) las usa para escribir la respuesta, así que leen lo mismo.
 */
export function savedMethodJava(translation, gatewayName) {
  const path = (route) => `saved${route.split('.').map((key) => `.path("${key}")`).join('')}`;
  const { brand, last4, expMonth, expYear } = translation.savedCard;
  const codes = translation.saveAuthenticationCodes;
  const authentication = codes.length
    ? `
    /** El 4xx al guardar que dice que la tarjeta exige autenticar (3DS): no es un rechazo del medio. */
    private boolean asksAuthentication(RestClientResponseException rejected) {
        JsonNode error = json(rejected.getResponseBodyAsString()).path("error");
        String code = error.path("decline_code").asString(error.path("code").asString(""));
        return ${codes.map((code) => `"${code}".equals(code)`).join(' || ')};
    }
`
    : '';
  return {
    rejection: codes.length
      ? `            if (asksAuthentication(rejected)) {
                throw new PaymentMethodAuthenticationRequiredException("${gatewayName} exige autenticar al cliente para guardar el medio", rejected);
            }
            throw new PaymentMethodRejectedException("${gatewayName} no acepta el medio de pago: " + rejected.getStatusText(), rejected);`
      : `            throw new PaymentMethodRejectedException("${gatewayName} no acepta el medio de pago: " + rejected.getStatusText(), rejected);`,
    helpers: `
    /** El resumen de la tarjeta guardada, de donde lo trae ${gatewayName}; un campo que no informa llega null. */
    private static SavedCard savedCardOf(JsonNode saved) {
        return new SavedCard(textOrNull(${path(brand)}), textOrNull(${path(last4)}),
                intOrNull(${path(expMonth)}), intOrNull(${path(expYear)}));
    }

    private static String textOrNull(JsonNode node) {
        return node.isValueNode() && !node.isNull() ? node.asString() : null;
    }

    private static Integer intOrNull(JsonNode node) {
        return node.isIntegralNumber() ? node.intValue() : null;
    }
${authentication}`,
    imports: (domainPkg) => [
      `${domainPkg}.SavedCard`,
      `${domainPkg}.SavedPaymentMethod`,
      `${domainPkg}.PaymentMethodRejectedException`,
      ...(codes.length ? [`${domainPkg}.PaymentMethodAuthenticationRequiredException`] : [])
    ]
  };
}
