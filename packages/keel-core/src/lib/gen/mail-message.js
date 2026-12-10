// Las defensas del mensaje de correo que build genera ENTERO en los dos generadores (el contenido de origen
// externo no se le pide al agente: su ausencia no rompe ninguna prueba). Lo que no depende del lenguaje es el
// DATO de cada defensa, y estaba copiado (incremento 1d de PLAN-KEEL-DOTNET.md).

/**
 * Cabeceras que el diseño no puede poner a mano: las escribe el transporte a partir del resto del mensaje, y
 * una cabecera con uno de estos nombres duplicaría o pisaría lo que el mensaje ya dice. Se rechazan al
 * construir. En minúsculas: la comparación no distingue mayúsculas.
 */
export const RESERVED_MAIL_HEADERS = ['from', 'sender', 'to', 'cc', 'bcc', 'reply-to', 'subject', 'date', 'message-id', 'mime-version', 'return-path'];

/** Nombre de cabecera (RFC 5322): imprimibles sin espacio ni dos puntos, como clase de caracteres. */
export const MAIL_HEADER_NAME_CLASS = '[!-9;-~]+';

/**
 * El escapado HTML de las variables, con una tabla CERRADA: el conjunto que basta para escribir un dato como
 * texto dentro de un elemento o de un atributo entrecomillado. No es el de los motores de plantillas por
 * defecto (Handlebars escribe el apóstrofo como `&#x27;` y escapa además `` ` `` y `=`), y por eso un escenario
 * que afirma `O&#39;Hara` puede fallar con un servidor y pasar con el otro. El `&` va primero: escapado
 * después, se comería los demás.
 */
export const HTML_ESCAPES = [
  ['&', '&amp;'],
  ['<', '&lt;'],
  ['>', '&gt;'],
  ['"', '&quot;'],
  ["'", '&#39;']
];

/** Plantillas compiladas que el renderizador conserva en memoria (la clave es la plantilla). */
export const COMPILED_TEMPLATES_LIMIT = 500;

/**
 * Los marcadores simples del renderizador y el texto que les sigue, como DATOS: los ejecutan las redes del correo de los
 * cuatro generadores. Una llave justo detrás de `}}` es texto, pero Handlebars la lee como el cierre de una triple y la
 * plantilla no compila, en los cuatro motores: el diseño la aceptaba al publicar y el correo acababa en fallo (corrida
 * notifications-spring, 2026-12-02). El renderizador compila ese marcador como `{{…~}} }`: el `~` se come el espacio que
 * separa las llaves. Con `--sabotage=marker-brace` caen los tres que llevan llave detrás.
 *
 * Y un marcador ESCAPADO (`\{{name}}`) es texto: el motor lo escribe tal cual, sin la barra. El renderizador reescribía
 * también ese marcador y el correo decía `{{this.[name]}}` (corrida notifications-nest, 2026-12-04, G35: el agente
 * escapaba así los `{{` mal formados de una versión anterior a la regla del diseño). Con `--sabotage=marker-escape` caen
 * MK-5 y MK-6. La barra escapada delante de un marcador (`\\{{name}}`) NO es contrato: Handlebars.js y Handlebars.Net
 * escriben una barra y la variable, y Handlebars.java una barra y el marcador literal (medido en sus mail-check).
 */
export const MARKER_VARIABLES = { amount: '5', log: 'L' };
export const MARKER_CASES = [
  { id: 'MK-1', source: 'Total {{amount}}} y fin }}', text: 'Total 5} y fin }}' },
  { id: 'MK-2', source: '{{ log }}}}', text: 'L}}' },
  { id: 'MK-3', source: '{"x":{{amount}}}', text: '{"x":5}' },
  { id: 'MK-4', source: '{{amount}}{{log}} {{ amount }}', text: '5L 5' },
  { id: 'MK-5', source: '\\{{amount}}', text: '{{amount}}' },
  { id: 'MK-6', source: '\\{{ amount }} y {{log}}', text: '{{ amount }} y L' }
];

/**
 * La parte local de un Message-ID propio (el `messageId` de MailMessage): un subconjunto del dot-atom de RFC 5322 que no
 * hay que escapar en ningún lenguaje y en el que cabe un uuid. La cabecera sigue reservada; el dominio lo pone el adaptador:
 * `mail.message-id-domain` (MAIL_MESSAGE_ID_DOMAIN), y sin él, el del remitente. Lo pide el diseño que asocia el rebote del
 * proveedor con el agregado (corrida notifications-spring, 2026-12-02: el agente sustituyó el JavaMailSender entero para
 * poder ponerlo). Con `--sabotage=message-id` el adaptador lo ignora.
 */
export const MESSAGE_ID_LOCAL_CLASS = '[A-Za-z0-9_-]+([.][A-Za-z0-9_-]+)*';

/**
 * La línea de la nota del handler que manda correo cuando el diseño declara el Reply-To FIJO (`mail.replyTo.source:
 * fixed`): lo pone el adaptador desde la configuración y el del mensaje no se usa. G98 (sonda notification-mailer-mongo,
 * 2026-12-09): el campo del mensaje decía «o nil/null para que se responda al remitente», la nota callaba, y el agente fijó
 * una constante que el adaptador descartaba. La misma frase en los cuatro generadores. null si el Reply-To no es fijo.
 */
export function fixedReplyToNote(mail) {
  if (mail?.replyTo?.source !== 'fixed') return null;
  return (
    `Reply-To: es fijo en el diseño (mail.replyTo.source: fixed${mail.replyTo.address ? `, ${mail.replyTo.address}` : ''}) y lo pone el ` +
    'adaptador desde la configuración (mail.reply-to, MAIL_REPLY_TO): no lo pongas en el mensaje, que ese no sale.'
  );
}

/** Lo que añade el comentario del campo Reply-To del mensaje cuando el diseño lo declara fijo (G98); '' si no. */
export function fixedReplyToFieldClause(mail) {
  return mail?.replyTo?.source === 'fixed' ? ' Con el Reply-To fijo del diseño no se usa: lo pone el adaptador desde la configuración.' : '';
}

/**
 * Qué identifica la clave de la caché de compilación del renderizador, la misma frase en el puerto de los cuatro. G103
 * (control de la sonda mailer-guard-mongo, 2026-12-10): decía «clave y versión», el agente de keel-go la compuso sin la
 * aplicación, y dos inquilinos con `order-shipped/es` en su versión 1 compartían entrada: el correo de uno salía con la
 * plantilla del otro.
 */
export const TEMPLATE_CACHE_KEY_IDENTITY =
  'la VERSIÓN de la plantilla: su id, o su clave natural ENTERA, con el inquilino o la aplicación si los lleva (dos pueden tener la misma clave y versión con contenidos distintos)';

/**
 * Lo que la nota del handler dice de un envío PARCIAL (el relay acepta a unos destinatarios y rechaza a otros), la misma
 * cola en los cuatro tras el nombre del error de su lenguaje (G110, control de mailer-guard-mongo limpia, 2026-12-10).
 * Antes decía «es un correo que SALIÓ para alguien: no lo trates como no salió», que es un desenlace que el generador no
 * puede decidir: tres agentes lo dieron por enviado y uno por fallido, y el diseño acabó decidiéndolo por el destinatario
 * principal. El desenlace es de las reglas de la operación; la nota solo dice dónde está el dato.
 */
export const PARTIAL_DELIVERY_CLAUSE =
  'es un correo que salió para PARTE de los destinatarios (el error dice cuáles aceptó el relay y cuáles rechazó): qué ' +
  'desenlace es lo dicen las reglas de la operación —por ejemplo, el destinatario principal—, y solo si no dicen nada, ' +
  'no lo trates como «no salió»';
