// Aprovisionamiento de la topología de mensajería de prueba (broker: snssqs).
//
// NEUTRAL (keel-core/gen): la misma `infra/init-messaging.sh` para keel-spring y keel-nest, porque los
// nombres de los topics, las colas, sus DLQ y las suscripciones son un CONTRATO entre el código generado
// (la configuración de cada perfil, de la que leen los publishers y los listeners), el arnés de
// integración (que compone la URL de la cola por concatenación) y la infraestructura. Lo único que cambia
// entre generadores son los textos que nombran sus piezas: `platform.messaging` (ver keel-spring
// `SPRING_INFRA` y keel-nest `NEST_INFRA`). Mientras no
// existió este script, nadie creaba esos recursos: la app arrancaba apuntando a un
// topic inexistente y el humo del arnés moría con NonExistentQueue. El equivalente
// para identidad (init-keycloak.sh) y para storage (el sidecar minio-init) ya
// estaban; esto cerraba la asimetría.
//
// Solo aplica a snssqs. Kafka autocrea topics y RabbitMQ declara sus exchanges y
// colas desde la propia aplicación, así que ahí no hay topología que sembrar.

import { deadLetterDestination, subscriptionDestination } from './dead-letter.js';

// Recepciones cuando el diseño NO declara `onFailure.retry`: una. Sin retry el diseño
// dice «sin reintentos», y SQS mueve el mensaje a la DLQ al agotar la cuenta (que
// incluye las reapariciones por visibility timeout). Antes eran 5, un número que el
// diseño no pedía: la corrida asset-vault (R8) lo vio dos veces seguidas en una
// suscripción que declaraba DLQ sin reintento.
const DEFAULT_MAX_RECEIVE = 1;

const ENDPOINT = 'http://localstack:4566';
const REGION = 'us-east-1';
const ACCOUNT = '000000000000';

/** Envuelve un valor como literal seguro entre comillas simples para bash. */
function sq(value) {
  return `'${String(value).replaceAll("'", "'\\''")}'`;
}

/** ¿El stack necesita sembrar topología de mensajería? */
export function needsMessagingProvisioning(model) {
  return Boolean(model.layersPresent?.messaging) && model.stack?.broker === 'snssqs';
}

/**
 * Nombre de la cola que respalda un canal de publicación en la infraestructura de
 * prueba. **Es un contrato con el arnés**: su `publishedMessages` compone
 * la URL de la cola concatenando el nombre del canal (ver integration-tests.js,
 * rama snssqs), así que la cola tiene que llamarse exactamente como el canal.
 *
 * Existe como función y no como literal repartido porque los dos extremos —el
 * script que la crea y el check que la verifica— tienen que derivarla del mismo
 * sitio; mientras el nombre estuvo implícito solo en el Java, el script sembraba
 * las colas de las suscripciones (`<servicio>-<sub>`) y ninguna con el nombre del
 * canal: el humo del arnés moría con NonExistentQueue en todo servicio que
 * publicara sin consumir.
 */
export function harnessQueueName(channel) {
  return channel;
}

/** Colas de arnés que exige el sondeo de eventos: una por canal de publicación. */
export function harnessQueues(model) {
  const { messaging } = model;
  return (messaging.publishChannels ?? []).map((channel) => ({
    name: harnessQueueName(channel),
    // El canal es una agrupación LÓGICA: todo viaja por el destino físico único
    // del servicio y se discrimina por `eventType` (ver model.js § collectChannels).
    // Por eso la cola cuelga de `destinationDefault`, no de un topic por canal.
    topic: messaging.destinationDefault,
    eventTypes: messaging.eventTypesByChannel?.[channel] ?? []
  }));
}

/**
 * infra/init-messaging.sh — topics, colas, DLQ y suscripciones SNS→SQS.
 * Devuelve `null` si el stack no lo necesita.
 */
/**
 * Las colas de las suscripciones, con lo que el script de aprovisionamiento hace con cada una.
 * Exportado porque `broker-check` compara el `maxReceiveCount` vivo con ESTE valor: si lo
 * recalculara por su cuenta, se mediría una copia de sí mismo.
 */
export function subscriptionQueues(model) {
  // Una cola por suscripción, colgada del topic de su fuente. El nombre lo fija el
  // consumidor (este servicio), no la fuente: dos consumidores del mismo topic
  // necesitan colas distintas para recibir ambos el mensaje.
  return (model.subscriptions ?? []).map((sub) => ({
    name: subscriptionDestination('snssqs', model, sub),
    topic: sub.topicDefault,
    eventTypes: [sub.name],
    // `retry` es la retryPolicy del diseño; lo que SQS cuenta es el número de
    // recepciones, es decir, maxAttempts.
    maxReceive: sub.retry?.maxAttempts ?? DEFAULT_MAX_RECEIVE,
    // Lo que el DISEÑO declara, no un default del script. Antes era
    // `sub.deadLetter !== false`, así que SQS creaba una DLQ aunque la suscripción no
    // la pidiera —el schema tiene `default: false`— y ningún otro broker lo hacía: el
    // mismo diseño tenía o no tenía descarte según el stack elegido, y el javadoc del
    // listener solo lo mencionaba en un caso. Con esto los tres brokers dicen lo mismo
    // y el campo del DSL vuelve a significar algo.
    deadLetter: Boolean(sub.deadLetter),
    deadLetterName: deadLetterDestination('snssqs', model, sub)
  }));
}

export function messagingProvisioning(model, platform) {
  if (!needsMessagingProvisioning(model)) return null;
  const texts = platform.messaging;

  const { service, messaging } = model;
  const queues = subscriptionQueues(model);

  // Los topics que hay que crear: el destino físico de este servicio y los de las
  // fuentes que consumimos (en local no hay nadie más que los cree). Los canales
  // NO son topics: son la agrupación lógica dentro del destino único.
  const sourceTopics = [...new Set(queues.map((q) => q.topic))];
  const allTopics = [...new Set([messaging.destinationDefault, ...sourceTopics])];

  // El nombre de la DLQ viaja como ARGUMENTO y no se compone en bash: el arnés lee ese
  // mismo destino para poder afirmar sobre él, y los dos salen de `deadLetterName()`.
  const renderQueue = (queue) =>
    (queue.deadLetter
      ? `create_queue_with_dlq ${sq(queue.name)} ${queue.maxReceive ?? DEFAULT_MAX_RECEIVE} ${sq(queue.deadLetterName)}`
      : `create_queue ${sq(queue.name)}`) +
    `\nsubscribe ${sq(queue.topic)} ${sq(queue.name)}${queue.eventTypes.map((type) => ` ${sq(type)}`).join('')}`;

  const blocks = [
    `echo "== Topics =="
${allTopics.map((topic) => `create_topic ${sq(topic)}`).join('\n')}`
  ];

  const harness = harnessQueues(model);
  if (harness.length > 0) {
    blocks.push(`# Colas de ARNÉS: no las consume la aplicación, existen para que el arnés de
# integración (${texts.harnessReaders}) pueda leer y
# purgar lo que este servicio publica. Una por canal declarado, con el nombre del
# canal y filtrada por los eventos que el diseño enruta a él.
echo "== Colas de arnés (sondeo de lo publicado) =="
${harness.map(renderQueue).join('\n')}`);
  }

  if (queues.length > 0) {
    blocks.push(`echo "== Colas de negocio, DLQ y suscripciones =="
${queues.map(renderQueue).join('\n')}`);
  }

  const content = `#!/usr/bin/env bash
# init-messaging.sh — siembra la topología SNS/SQS de prueba de ${service.name}
# en el LocalStack de infra/docker-compose.yaml: topics, colas, sus DLQ y las
# suscripciones SNS→SQS con raw message delivery.
#
# Generado por ${platform.generator} build a partir de specs/messaging.keel.yaml: los
# nombres son los mismos que llegan al codigo ${texts.codeReads} y los que compone el
# arnes de integracion. No se editan aqui a mano — si algo cambia, cambia en el
# diseno y se regenera.
#
# RAW MESSAGE DELIVERY es obligatorio: sin el, SNS mete el mensaje real dentro de
# su propio sobre ({"Type":"Notification","Message":"..."}) y el listener recibe
# una envoltura que el contrato del diseno no describe. Ver
# la skill ${texts.skill}.
#
# En AWS real esta topologia la crea la plataforma (IaC), no este script.
#
# Idempotente: create-topic y create-queue de AWS devuelven el recurso existente,
# y las suscripciones se comprueban antes de crearse. Se puede reejecutar tras
# cada 'compose up'. Uso (desde la raiz del proyecto; con podman, exporta
# CONTAINER_RUNTIME=podman):
#   bash infra/init-messaging.sh
set -euo pipefail
export MSYS_NO_PATHCONV=1

RUNTIME="\${CONTAINER_RUNTIME:-}"
if [ -z "$RUNTIME" ]; then
  if command -v docker >/dev/null 2>&1; then RUNTIME=docker
  elif command -v podman >/dev/null 2>&1; then RUNTIME=podman
  else echo "No se encontro docker ni podman en el PATH." >&2; exit 2; fi
fi

DEVTOOLS=${sq(`${service.name}-devtools`)}
AWS="aws --endpoint-url ${ENDPOINT} --region ${REGION}"

# Las credenciales dummy las trae el propio contenedor devtools (docker-compose).
run() { $RUNTIME exec "$DEVTOOLS" sh -c "$*"; }

# El JSON de un parametro (RedrivePolicy, FilterPolicy...) NUNCA viaja en el argv:
# podman.exe en Windows reconstruye la linea de comandos antes de reenviarla al
# contenedor y corrompe las comillas dobles anidadas — el mismo problema que ya
# documenta ${texts.copyHelper}, y que aqui llegaba como una politica
# silenciosamente malformada. El JSON entra por stdin a un archivo del contenedor
# y se referencia como file://, que la CLI de aws resuelve igual. 'podman cp' no
# sirve de alternativa: falla al traducir rutas del host en Windows.
put_json() { $RUNTIME exec -i "$DEVTOOLS" sh -c "cat > $1"; }

topic_arn() { echo "arn:aws:sns:${REGION}:${ACCOUNT}:$1"; }
queue_url() { echo "${ENDPOINT}/${ACCOUNT}/$1"; }
queue_arn() { echo "arn:aws:sqs:${REGION}:${ACCOUNT}:$1"; }

create_topic() {
  run "$AWS sns create-topic --name $1" >/dev/null
  echo "  topic   $1"
}

create_queue() {
  run "$AWS sqs create-queue --queue-name $1" >/dev/null
  echo "  cola    $1"
}

# Cola + su DLQ, enlazadas por RedrivePolicy. maxReceiveCount sale del
# onFailure.retry del diseno: agotado, SQS mueve el mensaje a la DLQ sin que haya
# codigo de reintento que escribir.
create_queue_with_dlq() {
  queue="$1"; max_receive="$2"; dlq="$3"
  create_queue "$dlq"
  create_queue "$queue"
  # El valor de RedrivePolicy es a su vez una cadena JSON: de ahi las comillas
  # escapadas. En un heredoc SIN comillas la barra invertida solo es especial ante
  # $, \` y \\, asi que \\" llega literal al archivo.
  put_json /tmp/keel-redrive.json <<JSON
{"RedrivePolicy":"{\\"deadLetterTargetArn\\":\\"$(queue_arn "$dlq")\\",\\"maxReceiveCount\\":\\"\${max_receive}\\"}"}
JSON
  run "$AWS sqs set-queue-attributes --queue-url $(queue_url "$queue") \\
        --attributes file:///tmp/keel-redrive.json" >/dev/null
  echo "  redrive $queue -> $dlq (maxReceiveCount=\${max_receive})"
}

# Suscripcion SNS -> SQS con raw delivery y filtro por eventType: un unico topic
# fisico hace fan-out a varias colas, y cada una recibe solo los tipos de evento
# que se le pasen. Sin tipos, la cola recibe todo lo del topic.
#   subscribe <topic> <cola> [eventType...]
subscribe() {
  topic="$1"; queue="$2"; shift 2
  arn=$(topic_arn "$topic")
  endpoint=$(queue_arn "$queue")
  existing=$(run "$AWS sns list-subscriptions-by-topic --topic-arn $arn \\
        --query \\"Subscriptions[?Endpoint=='\${endpoint}'].SubscriptionArn\\" --output text" | tr -d '\\r')
  if [ -n "$existing" ] && [ "$existing" != "None" ]; then
    echo "  sub     $topic -> $queue (ya existia)"
    return
  fi
  sub_arn=$(run "$AWS sns subscribe --topic-arn $arn --protocol sqs \\
        --notification-endpoint $endpoint --query SubscriptionArn --output text" | tr -d '\\r')
  # Los atributos se fijan de uno en uno y despues de suscribir: --attributes es un
  # mapa con sintaxis abreviada Clave=Valor,Clave=Valor y no admite un valor con
  # comas, que es justo lo que tiene el JSON del filtro.
  run "$AWS sns set-subscription-attributes --subscription-arn $sub_arn \\
        --attribute-name RawMessageDelivery --attribute-value true" >/dev/null
  if [ "$#" -eq 0 ]; then
    echo "  sub     $topic -> $queue (raw, sin filtro)"
    return
  fi
  types=""
  for event_type in "$@"; do
    if [ -n "$types" ]; then types="\${types},"; fi
    types="\${types}\\"\${event_type}\\""
  done
  put_json /tmp/keel-filter.json <<JSON
{"eventType":[\${types}]}
JSON
  run "$AWS sns set-subscription-attributes --subscription-arn $sub_arn \\
        --attribute-name FilterPolicy --attribute-value file:///tmp/keel-filter.json" >/dev/null
  echo "  sub     $topic -> $queue (raw, eventType in [\${types}])"
}

# G135 (control de stock-reservation, 2026-12-11): justo despues de 'compose up' LocalStack aun no responde, y
# el script moria con «Could not connect to the endpoint URL»: validate-infra.sh daba los topics y las colas por
# ausentes y el agente perdia minutos hasta repetirlo. Espera a que SNS y SQS contesten (como mucho
# INIT_MESSAGING_WAIT_SECONDS, 120 por defecto) y, si no, falla diciendo por que.
wait_ready() {
  local deadline=$(( $(date +%s) + \${INIT_MESSAGING_WAIT_SECONDS:-120} ))
  until run "$AWS sns list-topics" >/dev/null 2>&1 && run "$AWS sqs list-queues" >/dev/null 2>&1; do
    if [ "$(date +%s)" -ge "$deadline" ]; then
      echo "LocalStack no respondio a SNS/SQS en \${INIT_MESSAGING_WAIT_SECONDS:-120} s: comprueba 'bash infra/up.sh' y su log." >&2
      exit 1
    fi
    sleep 2
  done
}

echo "Esperando a que LocalStack responda…"
wait_ready
echo "Sembrando topologia SNS/SQS de ${service.name}…"

${blocks.join('\n\n')}

echo "Topologia lista. Verifica con:"
echo "  bash infra/validate-infra.sh"
`;

  return { path: 'infra/init-messaging.sh', content };
}

/**
 * Checks de `validate-infra.sh` para la topología: que cada topic y cada cola
 * EXISTAN, no solo que LocalStack responda. El check del catálogo (`sns
 * list-topics`) da verde con la lista vacía, que es justo el estado roto.
 */
export function messagingTopologyChecks(model) {
  if (!needsMessagingProvisioning(model)) return [];

  const { service, messaging, subscriptions = [] } = model;
  const aws = `aws --endpoint-url ${ENDPOINT} --region ${REGION}`;
  // El destino físico que publicamos y los de las fuentes que consumimos: en local
  // nadie más los crea, y una suscripción colgada de un topic ausente no da error
  // visible.
  const topics = [
    ...new Set([messaging.destinationDefault, ...subscriptions.map((sub) => sub.topicDefault)])
  ];
  const checks = topics.map((topic) => ({
    label: `topic ${topic}`,
    cmd: `${aws} sns get-topic-attributes --topic-arn arn:aws:sns:${REGION}:${ACCOUNT}:${topic}`
  }));

  const queues = [
    // Las de arnés van primero porque su ausencia tumba la suite entera (el humo
    // del arnés) y no solo un flujo de negocio.
    ...harnessQueues(model).map((queue) => queue.name),
    ...subscriptions.map((sub) => subscriptionDestination('snssqs', model, sub)),
    // Y el descarte de quien lo declara: si la RedrivePolicy no llegó a aplicarse, la
    // cola de negocio existe igual y el sondeo daría verde con el descarte ausente —
    // justo el estado en el que un mensaje agotado se pierde en silencio.
    ...subscriptions.filter((sub) => sub.deadLetter).map((sub) => deadLetterDestination('snssqs', model, sub))
  ];
  for (const queue of queues) {
    checks.push({
      label: `cola ${queue}`,
      cmd: `${aws} sqs get-queue-url --queue-name ${queue}`
    });
  }
  return checks;
}
