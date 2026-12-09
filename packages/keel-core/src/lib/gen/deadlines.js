// Los plazos de negocio sobre el estado (DSL 2.26, `lifecycle.deadlines`), como decisiones neutrales.
//
// Un plazo es un estado del que la entidad sale sola cuando pasa un tiempo. Lo dispara el cronómetro del servicio
// (timer-store.js; PLAN-DSL-226-PLAZOS.md § El cronómetro), y el rechazo de una transición tardía lo hace el DOMINIO en el
// instante exacto del vencimiento, con la hora que le da el reloj inyectable: así el contrato no depende de cuándo pase
// el cronómetro. Todo lo que los cuatro generadores tienen que decidir igual se decide aquí, como datos.

/** Los plazos declarados en las capas, uno por estado de origen: `{ entityName, entity, state, deadline }`. */
export function declaredDeadlines(layers) {
  return Object.entries(layers.domain?.entities ?? {}).flatMap(([entityName, entity]) =>
    Object.entries(entity?.lifecycle?.deadlines ?? {}).map(([state, deadline]) => ({ entityName, entity, state, deadline }))
  );
}

// ─── La duración ─────────────────────────────────────────────────────────────

/** Segundos por unidad de `after.unit`. `days` existe solo aquí: un plazo de negocio se mide en días (una invitación). */
export const DEADLINE_UNIT_SECONDS = Object.freeze({ seconds: 1, minutes: 60, hours: 3600, days: 86400 });

/**
 * La duración de un plazo, resuelta: `{ seconds }` si es literal, o `{ parameter, unit, multiplier }` si la da un
 * `service.parameters` (el valor del parámetro por `multiplier` son los segundos). El generador lee el parámetro como ya
 * lee los de `stalledAfter`; aquí solo se fija la aritmética, para que los cuatro la hagan igual.
 */
export function deadlineDuration(deadline) {
  const after = deadline.after ?? {};
  if (Number.isInteger(after.seconds)) return Object.freeze({ seconds: after.seconds });
  return Object.freeze({ parameter: after.parameter, unit: after.unit, multiplier: DEADLINE_UNIT_SECONDS[after.unit] });
}

/**
 * ¿Ha vencido el plazo? `since + after <= now`: vence EN el instante, no después (D3 del plan). Es la regla del rechazo
 * tardío del dominio y la de la revalidación del cronómetro, y la referencia que las pruebas de los cuatro ejecutan.
 * Todo en milisegundos desde la época.
 */
export function isDeadlineDue({ sinceMs, afterSeconds, nowMs }) {
  return sinceMs + afterSeconds * 1000 <= nowMs;
}

// ─── Los plazos del modelo ───────────────────────────────────────────────────

/** El `kind` del temporizador de un plazo en `keel_timer`: `deadline:<Entidad>.<estado>`, con los nombres del diseño. */
export function deadlineKind(entityName, stateName) {
  return `deadline:${entityName}.${stateName}`;
}

/** Los plazos del modelo, con su entidad: `{ entity, deadline, kind, duration }`. */
export function modelDeadlines(model) {
  return (model.entities ?? []).flatMap((entity) =>
    (entity.lifecycle?.deadlines ?? []).map((deadline) => ({
      entity,
      deadline,
      kind: deadlineKind(entity.name, deadline.stateName),
      duration: deadlineDuration(deadline)
    }))
  );
}

/** ¿Declara el servicio algún plazo? */
export function usesDeadlines(model) {
  return modelDeadlines(model).length > 0;
}

/** El plazo que caduca `operation` (es su `by`), o null. */
export function deadlineOf(model, operation) {
  return modelDeadlines(model).find(({ deadline }) => deadline.by === operation.name) ?? null;
}

/**
 * Los rechazos tardíos que el dominio de UNA entidad tiene que hacer: por cada plazo con `lateAction: { error }`, desde
 * qué estado (`from`), qué destino queda exento (`exempt`, el de la caducidad) y con qué `code`. Con `allow` no hay
 * rechazo: la transición tardía se admite mientras la caducidad no haya pasado.
 *
 * El método de transición del dominio recibe el instante actual del reloj inyectable y compara con `isDeadlineDue`: un
 * destino que no es `exempt`, saliendo de `from` con el plazo vencido, es el `code`.
 */
export function lateGuards(entity) {
  const exits = (state) => (entity.lifecycle?.transitions ?? []).find((transition) => transition.from === state)?.to ?? [];
  return (entity.lifecycle?.deadlines ?? [])
    .filter((deadline) => deadline.lateAction && deadline.lateAction !== 'allow' && deadline.lateAction.error)
    // G87 (control de la sonda stock-reservation): las salidas DECLARADAS del estado con plazo, salvo la suya. La guarda
    // (el rechazo tardío y el «usa la variante con la hora») solo mira esos destinos: uno que el lifecycle no declara es
    // la transición inválida de siempre, y no un error de programación. Antes un StockReserved sobre una reserva aún en
    // pending daba un 500 en vez de la transición inválida que el listener trata como carrera resuelta.
    .map((deadline) => ({ deadline, clocked: exits(deadline.state).filter((state) => state !== deadline.to) }))
    .filter(({ clocked }) => clocked.length > 0)
    .map(({ deadline, clocked }) =>
      Object.freeze({
        from: deadline.state,
        exempt: deadline.to,
        clocked: Object.freeze(clocked),
        since: deadline.since,
        duration: deadlineDuration(deadline),
        error: deadline.lateAction.error
      })
    );
}

/**
 * La condición «el destino es una salida con plazo» de una guarda (G87), en la sintaxis de un generador: `render` da el
 * literal de un estado y `eq` el operador de igualdad. Una sola salida va sin paréntesis.
 */
export function towardsClocked(guard, render, eq = '==') {
  const parts = guard.clocked.map((state) => `target ${eq} ${render(state)}`);
  return parts.length === 1 ? parts[0] : `(${parts.join(' || ')})`;
}

/**
 * G88: la línea del TODO de la factory para los campos generados de los que cuenta un plazo (`clockedSince`, del modelo).
 * La misma en los cuatro; `name` pone el nombre del campo en el lenguaje del generador. null si no hay ninguno.
 */
export function clockedSinceNote(entity, name = (field) => field.name) {
  const fields = (entity.fields ?? []).filter((field) => field.clockedSince);
  if (fields.length === 0) return null;
  return (
    `${fields.map((field) => `${name(field)} (el inicio del plazo de '${field.clockedSince}')`).join(', ')} nace con la hora del reloj ` +
    'inyectable: la factory la recibe (now) del handler, que la saca de su reloj, igual que la que compara el rechazo tardío. Nunca la hora del sistema.'
  );
}

/**
 * G89 (segundo control de la sonda stock-reservation): la operación que hace NACER una entidad con un campo `clockedSince`
 * (G88) necesita el reloj inyectable para dárselo a la factory, y build solo lo inyectaba a las que salen de un estado con
 * plazo. spring, nest y dotnet lo añadían a mano; con la hora del sistema, ninguna puerta lo cazaba. Una operación de
 * escritura SIN transiciones sobre esa entidad es la que la crea (la que la mueve declara su transición). La nota, la
 * misma en los cuatro, con `clock` el nombre del reloj en el lenguaje del generador; null si no aplica.
 */
export function clockedCreationNote(model, operation, { clock = 'el reloj inyectable' } = {}) {
  if ((operation.kind ?? 'command') !== 'command' || (operation.transitions ?? []).length > 0 || !operation.targetEntity) return null;
  const entity = (model.entities ?? []).find((candidate) => candidate.name === operation.targetEntity);
  const fields = (entity?.fields ?? []).filter((field) => field.clockedSince);
  if (fields.length === 0) return null;
  return (
    `Reloj al nacer: ${fields.map((field) => field.name).join(', ')} de ${entity.name} es el inicio de un plazo. Si esta operación ` +
    `hace nacer ${entity.name}, pásale a la factory la hora de ${clock} (now), nunca la del sistema: es la misma con la que ` +
    'el rechazo tardío mide el plazo.'
  );
}

// ─── El reloj inyectable ─────────────────────────────────────────────────────
//
// El inventario del incremento 0 lo midió: ninguno de los cuatro tenía reloj en el dominio ni en los handlers (todo es la
// hora de la instancia, leída en el sitio). El rechazo tardío lo necesita para poder probarse: sin él, la prueba del
// segundo exacto del vencimiento (DL-2) no existe. Solo lo usa lo nuevo; migrar el resto de `now()` no lo pide nada.

/** El puerto del reloj, por su nombre neutral: cada generador lo proyecta al tipo de su plataforma. */
export const CLOCK_PORT = Object.freeze({ name: 'Clock', method: 'now' });

// ─── Lo que lee el agente ────────────────────────────────────────────────────

/**
 * La nota del handler de la operación `by` de un plazo, o null. `entityRef` es cómo se nombra la entidad en el lenguaje
 * del generador. La misma en los cuatro.
 */
export function deadlineHandlerNote(model, operation) {
  const found = deadlineOf(model, operation);
  if (!found) return null;
  const { entity, deadline } = found;
  const owner = deadlineOwner(model, entity);
  const child = owner?.child
    ? (() => {
        const { rootField, childField } = childDeadlineMessage(owner);
        return (
          ` ${entity.name} es una hija de ${owner.root.name}: el mensaje trae ${rootField} y ${childField}. Carga el agregado ` +
          `por ${rootField}, aplica la transición sobre la hija ${childField} y guarda la raíz: es el save de ${owner.root.name} el ` +
          'que escribe la hija.'
        );
      })()
    : '';
  return (
    `La despacha el cronómetro del servicio, una vez por cada ${entity.name} cuyo plazo en '${deadline.stateName}' venció ` +
    `(desde ${deadline.since}). El cronómetro ya revalidó con la hora de la base que la entidad sigue en '${deadline.stateName}' ` +
    `y que el plazo venció: aplica la transición ${deadline.stateName} → ${deadline.toName} y lo que el diseño pida al caducar, ` +
    'sin volver a comprobar el plazo con la hora de este proceso. Si la entidad ya no está en ese estado (otra réplica o un ' +
    'cliente se adelantaron), la transición la rechaza el lifecycle y no es un error: no hay nada que caducar. Puede llegar ' +
    'más de una vez (el cronómetro es al menos una vez); la transición condicional hace que el efecto ocurra una sola.' +
    child
  );
}

/**
 * La nota del handler de una operación que saca a la entidad de un estado con plazo hacia OTRO destino, o null: el
 * rechazo tardío no es suyo, es del dominio, pero tiene que darle la hora.
 */
export function lateTransitionNote(model, operation) {
  // Las transiciones de una operación del modelo llevan los nombres del diseño (`operation.transitions` es el YAML).
  const touched = modelDeadlines(model).filter(({ entity, deadline }) =>
    (operation.transitions ?? []).some(
      (transition) =>
        transition.entity === entity.name && (transition.from ?? []).includes(deadline.stateName) && transition.to !== deadline.toName
    )
  );
  if (touched.length === 0) return null;
  return touched
    .map(({ entity, deadline }) => {
      const late =
        deadline.lateAction === 'allow'
          ? 'el diseño la ADMITE mientras la caducidad no haya pasado (lateAction: allow): no la rechaces'
          : `pasado el plazo la rechaza el dominio con ${deadline.lateAction.error}, en el instante exacto del vencimiento`;
      return (
        `${entity.name} tiene un plazo en '${deadline.stateName}' (desde ${deadline.since}): ${late}. ` +
        `Pasa al método de transición la hora del reloj inyectable (${CLOCK_PORT.name}), nunca la de la instancia leída en el ` +
        'sitio: es lo que deja probar el segundo del vencimiento.'
      );
    })
    .join(' ');
}

// ─── El plazo sobre una HIJA del agregado ────────────────────────────────────
//
// G46 (inc. 7a del plan de robustez, room-bookings 2026-12-06): `Booking`, hija de `Room`, caduca sola. Ninguna fixture lo
// declaraba; keel-go lo rechazaba y los otros tres lo aceptaban emitiendo un handler que no compilaba y un save que no
// armaba nada. Lo que los cuatro hacen igual:
//   · el temporizador lleva el id de la HIJA (`entity_id`; un uuid es único en el servicio) y el kind de siempre;
//   · lo arma el save de la RAÍZ, hija a hija, al ENTRAR en el estado (childDeadlineArming), en su misma transacción;
//   · el handler carga la raíz por el id de la hija (`findBy<Hija>Id` en el puerto), busca la hija y despacha `by` con
//     los dos ids (deadlineMessage).

const lowerFirst = (text) => text.charAt(0).toLowerCase() + text.slice(1);

/**
 * Dónde vive el plazo: `{ root, child, relation }`. Para un plazo sobre la raíz, `child` y `relation` son null; para uno
 * sobre una hija directa, la relación uno a muchos de la raíz que la contiene. null si la entidad no es raíz ni hija
 * directa (un nieto): ningún generador lo genera, lo dice `deadlineFrontierErrors`.
 */
export function deadlineOwner(model, entity) {
  if (entity.isAggregateRoot) return Object.freeze({ root: entity, child: null, relation: null });
  const root = (model.entities ?? []).find((candidate) => candidate.name === entity.rootEntity);
  const relation = root?.relations?.find((rel) => rel.entity === entity.name && rel.internal && rel.cardinality === 'one-to-many');
  return root && relation ? Object.freeze({ root, child: entity, relation }) : null;
}

/** ¿Está el plazo sobre una hija? */
export function isChildDeadline(model, entry) {
  return Boolean(deadlineOwner(model, entry.entity)?.child);
}

/**
 * Los campos del mensaje de `by` para un plazo sobre una hija (D4): `<raíz>Id` lleva el id de la raíz cargada y
 * `<hija>Id` el del temporizador. Con los nombres del diseño; cada generador los proyecta.
 */
export function childDeadlineMessage(owner) {
  return Object.freeze({ rootField: `${lowerFirst(owner.root.name)}Id`, childField: `${lowerFirst(owner.child.name)}Id` });
}

/** El método del puerto de la raíz que la carga por el id de una hija (D3), en camelCase neutral: `findBy<Hija>Id`. */
export function rootByChildFinder(owner) {
  return `findBy${owner.child.name}Id`;
}

/**
 * Las hijas que el save de la raíz ARMA (D2): las que están en el estado del plazo después de guardar y no lo estaban
 * antes (nuevas, o con otro estado en la base). `previous` es un Map id → estado de lo que había en la base; `saved`, la
 * lista `{ id, state }` de lo que se guarda. Devuelve los ids, en el orden de `saved`. Sin desarmar: el handler termina si
 * la hija ya salió del estado, como con la raíz.
 */
export function childDeadlineArming({ previous, saved, state }) {
  return saved.filter((child) => child.state === state && previous.get(child.id) !== state).map((child) => child.id);
}

/** Los casos de la referencia: los ejecuta la prueba de cada generador contra su forma de armar. */
export const CHILD_ARMING_CASES = Object.freeze([
  { id: 'CA-1', what: 'una hija nueva en el estado se arma', previous: [], saved: [['b1', 'pending']], arms: ['b1'] },
  { id: 'CA-2', what: 'una hija que ya estaba en el estado no se rearma', previous: [['b1', 'pending']], saved: [['b1', 'pending']], arms: [] },
  { id: 'CA-3', what: 'una hija que sale del estado no se arma', previous: [['b1', 'pending']], saved: [['b1', 'confirmed']], arms: [] },
  { id: 'CA-4', what: 'una hija que VUELVE al estado se arma', previous: [['b1', 'confirmed']], saved: [['b1', 'pending']], arms: ['b1'] },
  { id: 'CA-5', what: 'solo las que entran, entre varias', previous: [['b1', 'pending'], ['b2', 'confirmed']], saved: [['b1', 'pending'], ['b2', 'confirmed'], ['b3', 'pending']], arms: ['b3'] }
]);

/**
 * Lo que ningún generador genera de un plazo sobre una hija, con el mismo mensaje en los cuatro (D4): un nieto, o un
 * `by` cuyo input no son exactamente `<raíz>Id` y `<hija>Id` como uuid. Lee solo las CAPAS (`domain.aggregates` y las
 * relaciones de la raíz), para que las cuatro fronteras la apliquen sin construir un modelo.
 */
export function childDeadlineFrontierErrors(layers, generator) {
  const errors = [];
  const domain = layers.domain ?? {};
  for (const { entityName, state, deadline } of declaredDeadlines(layers)) {
    const aggregate = Object.values(domain.aggregates ?? {}).find((candidate) => (candidate?.entities ?? []).includes(entityName));
    if (!aggregate) continue; // raíz de su agregado
    const where = `domain: ${entityName}.lifecycle.deadlines.${state}`;
    const rootName = aggregate.root;
    const relation = Object.values(domain.entities?.[rootName]?.relations ?? {}).find(
      (rel) => rel?.entity === entityName && rel.cardinality === 'one-to-many'
    );
    if (!relation) {
      errors.push(
        `${where} (plazo de negocio sobre una entidad interna, DSL 2.26): ${generator} lo arma en el save de la raíz y solo ` +
          `para una hija DIRECTA de la raíz por una relación uno a muchos; ${entityName} no lo es. Lleva el plazo a ` +
          'la raíz o a una hija directa.'
      );
      continue;
    }
    const byName = deadline?.by;
    const by = layers['use-cases']?.operations?.[byName];
    if (!by) continue;
    const { rootField, childField } = childDeadlineMessage({ root: { name: rootName }, child: { name: entityName } });
    const fields = Object.entries((typeof by.input === 'object' ? by.input?.fields : null) ?? {});
    const names = fields.map(([name]) => name).sort();
    const uuids = fields.every(([, spec]) => spec?.type === 'uuid');
    if (names.length !== 2 || names[0] !== [rootField, childField].sort()[0] || names[1] !== [rootField, childField].sort()[1] || !uuids) {
      errors.push(
        `${where} (plazo de negocio sobre una hija, DSL 2.26): el cronómetro despacha ${byName} con el id de la raíz y el ` +
          `de la hija, así que su input tiene que ser exactamente ${rootField} y ${childField}, los dos uuid ` +
          `(tiene ${names.join(', ') || 'nada'}). ${generator} no deja un TODO en un handler que es código generado.`
      );
    }
  }
  return errors;
}

// ─── Lo que se mide ──────────────────────────────────────────────────────────

/** Los casos del plazo: qué afirma cada uno. Los ejecutan las redes de cada generador con sus sujetos. */
export const DEADLINE_CASES = Object.freeze([
  { id: 'DL-1', what: 'dentro del plazo, la transición tardía sale' },
  { id: 'DL-2', what: 'en el instante exacto del vencimiento, la transición tardía se rechaza con el code de lateAction' },
  { id: 'DL-3', what: 'pasado el plazo, la transición hacia el destino de la caducidad sale' },
  { id: 'DL-4', what: 'entrar en el estado arma el temporizador en la misma transacción; si revierte, no queda ninguno' },
  { id: 'DL-5', what: 'el reclamo devuelve solo lo vencido, en orden de due_at' },
  { id: 'DL-6', what: 'dos réplicas a la vez no reclaman el mismo temporizador' },
  { id: 'DL-7', what: 'un arriendo vencido lo retoma otra réplica' },
  { id: 'DL-8', what: 'el temporizador de una entidad que ya salió del estado se descarta sin transición' },
  { id: 'DL-9', what: 'con el plazo alargado después de armar, se rearma y no dispara' },
  { id: 'DL-10', what: 'el sondeador duerme hasta el siguiente vencimiento, despierta antes si su réplica arma uno más próximo, y aparca tras max-attempts fallos' }
]);

/** Los sabotajes que falsan los casos: cada uno tiene que caer en exactamente los suyos. */
export const DEADLINE_SABOTAGES = Object.freeze({
  'dl-boundary': { breaks: ['DL-2'], what: 'compara con < en vez de <=: el segundo exacto pasa' },
  'dl-no-guard': { breaks: ['DL-2'], what: 'el dominio no hace el rechazo tardío' },
  'dl-wrong-field': { breaks: ['DL-2', 'DL-9'], what: 'cuenta el plazo desde otra marca' },
  'dl-no-revalidate': { breaks: ['DL-8', 'DL-9'], what: 'dispara sin mirar el estado ni el plazo vigente' },
  'dl-no-lease': { breaks: ['DL-6', 'DL-7'], what: 'reclama sin arriendo: otra réplica se lleva lo arrendado' },
  'dl-app-clock': { breaks: ['DL-5'], what: 'el reclamo compara con la hora de la instancia en vez de la de la base' },
  'dl-outside-tx': { breaks: ['DL-4'], what: 'arma el temporizador fuera de la transacción de la entidad' }
});
