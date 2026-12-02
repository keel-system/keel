// El reclamo de un barrido: llevarse un lote de filas pendientes de forma que dos
// réplicas nunca se lleven la misma.
//
// Por qué lo genera build y no el agente. Un `@Scheduled` corre en TODAS las réplicas
// —es «una vez por instancia», no «una vez en el clúster»—, así que el barrido que LEE
// su lote y lo marca después deja que las N instancias se lleven las mismas filas. El
// camino de menor resistencia para quien escribe el handler a mano es exactamente esa
// lectura (`findByStatusOrderBy…`), y sale verde en una máquina de desarrollo con una
// sola instancia: el fallo aparece en producción, multiplicado por réplicas, sobre
// efectos que no se pueden retirar. Con el método ya generado, no usarlo cuesta más que
// usarlo — el mismo argumento que sostiene el RefResolver.
//
// La forma tiene dos capas y conviene no confundirlas:
//
//   · Llevarse la fila: `UPDATE … SET estado = :to WHERE id = :id AND estado IN :from`.
//     Una fila afectada = es mía; cero = otra réplica llegó antes. Atómico en los seis
//     motores, sin ayuda de nadie. Y la marca es el PROPIO estado de destino que el
//     diseño declara, así que no hace falta inventar ninguna columna `claimed_at` en
//     paralelo al lifecycle: sobrevive al commit y es visible para las demás réplicas,
//     que es lo que exige un barrido con una llamada externa en medio.
//
//   · Elegir a qué filas tirarle: ahí entra SKIP LOCKED, por el lock pesimista con hint
//     `jakarta.persistence.lock.timeout = -2` (el mismo que ya usa OutboxRelay). Es una
//     OPTIMIZACIÓN: sin él el reclamo sigue siendo correcto, solo que las N réplicas
//     compiten por la misma página y N-1 tiran su ciclo. Ver lib/claim-sql.js.
//
// Y hay DOS sujetos, no uno. El de arriba es la COLA: filas que esperan a que alguien
// las tome. El otro es el RESCATE de un estado EN VUELO: filas que otra réplica se llevó
// y dejó a medias al morir. Comparten toda la mecánica y se separan en una sola cosa —el
// rescate lleva encima una cota temporal («lleva más de N ahí»), sin la cual reclamar es
// arrancarle el trabajo de las manos a quien lo está haciendo ahora mismo—. Esa cota
// tiene dos mitades: el reloj lo declara el diseño (el campo `<estado>Since`/`<estado>At`
// de la entidad) y el plazo es del generador (`sweep.<x>.stalled-after-seconds` en
// parameters/), porque es la caducidad de un reclamo y no una decisión de negocio — SALVO
// que el diseño lo enlace a un parámetro (`transitions[].stalledAfter`, DSL 2.18), cuando
// expirar tiene consecuencia de negocio; entonces se lee de ese parámetro. Quien decide si
// hay rescate generable es `rescueClaim()` en lib/model.js; aquí solo se ve el
// `claim.stalled` que dejó.
//
// Y el rescate no cambia el estado: lo ARRIENDA. Su escritura condicional renueva el reloj
// (lo que basta para que otra réplica deje de ver la fila atascada) y la transición al
// destino la hace el dominio, que es quien fija los campos que ese estado exige. Moverla
// aquí dejaba `failed` sin `failureReason` ni `failedAt` (corrida notifications, 2026-09-30).

import { jpqlLive } from './data-lifecycle.js';
import { SWEEP_BATCH_DEFAULT } from '@keel-system/keel-core/gen';
import { claimVersionColumn } from '@keel-system/keel-core/gen/scheduling';
import { sweepPassSignal } from './timer.js';
import { subPackage } from './render.js';
import { screamingSnake } from '../lib/naming.js';
import { claimSelectionSnippet, claimTransaction, supportsSkipLocked, unsupportedClaimWarning } from '../lib/claim-sql.js';
import { usesOutbox } from './outbox.js';
// La derivación del orden se comparte con `claim-check`: ver el porqué en su definición.
import { orderFieldOf } from '../lib/claim-probes.js';

/**
 * Los reclamos de RESCATE de esta entidad: los que sacan filas de un estado en vuelo con
 * una cota temporal encima. Son reclamos normales con un predicado más, y lo que los
 * separa —el reloj y el plazo— lo resolvió `rescueClaim()` en lib/model.js.
 */
function stalledClaimsFor(model, entityName) {
  return claimsFor(model, entityName).filter((claim) => claim.stalled);
}

/** El campo `@Value` del adaptador con el plazo de un rescate. */
const stalledValueField = (claim) => `${claim.suffix.charAt(0).toLowerCase()}${claim.suffix.slice(1)}AfterSeconds`;

/**
 * El campo `@Value` del adaptador con la cota del lote, que es de la OPERACIÓN.
 *
 * Por eso lo nombra `claim.sweepKey` y no `claim.suffix`: los dos reclamos de un mismo
 * barrido —la cola y el rescate— comparten pasada y comparten cota, así que comparten campo.
 */
const batchField = (claim) => `${camelCase(claim.sweepKey)}BatchSize`;

/** `dispatch-queued-orders` → `dispatchQueuedOrders`. */
const camelCase = (kebab) => kebab.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());

/** Cota por defecto de una pasada de barrido, si nadie la ajusta por entorno: la de keel-core, la misma de keel-nest. */
export { SWEEP_BATCH_DEFAULT };

/**
 * El plazo de cada rescate, leído de `parameters/<perfil>/sweep.yaml` que config.js
 * emite. Va en el ADAPTADOR y no en el handler por el mismo reparto de siempre: el
 * handler vive en `application`, que por constitución no importa Spring.
 */
export function adapterValueFields(model, entity) {
  // La cota del lote, una por operación de barrido: dos reclamos de la misma pasada
  // comparten campo, y declararlo dos veces no compilaría.
  const batchKeys = [...new Set(claimsFor(model, entity.name).map((claim) => claim.sweepKey))];
  const batchFields = batchKeys.map(
    (key) => `    /**
     * Cuánto trabajo cabe en UNA pasada del barrido ${camelCase(key)}.
     *
     * NO lo declara el diseño: es capacidad, la familia de los backoffs, y se ajusta con datos
     * de producción delante. Sin cota, una tanda con 50.000 filas atrasadas son 50.000 en una
     * sola pasada. Misma decisión —y mismo sitio— que outbox.relay.batch-size.
     */
    @Value("\${sweep.${key}.batch-size:${SWEEP_BATCH_DEFAULT}}")
    private int ${camelCase(key)}BatchSize;
`
  );
  return batchFields.concat(
    stalledClaimsFor(model, entity.name).map((claim) =>
      claim.stalled.parameter
        ? `    /**
     * Cuánto puede llevar un ${entity.name} en ${claim.stalled.state} antes de darlo por abandonado, en
     * segundos. Lo DECLARA el diseño: es el parámetro {@code ${claim.stalled.parameter.name}}
     * (en ${claim.stalled.parameter.unit}), porque expirar aquí tiene consecuencia de negocio. Se lee de la
     * MISMA propiedad que puebla el record de parámetros: no hay un segundo plazo que ajustar.
     */
    @Value("#{\${${claim.stalled.parameter.property}} * ${claim.stalled.parameter.unitSeconds}}")
    private long ${stalledValueField(claim)};
`
        : `    /**
     * Cuánto puede llevar un ${entity.name} en ${claim.stalled.state} antes de darlo por abandonado.
     * NO lo declara el diseño: es la caducidad de un reclamo —«la réplica que lo tomó murió»—,
     * misma familia que outbox.relay.claim-timeout-ms. Dimensiónalo por encima de lo que tarda
     * un ciclo completo, o el rescate se llevará trabajo que sigue vivo.
     */
    @Value("\${sweep.${claim.stalled.configKey}.stalled-after-seconds:${claim.stalled.defaultSeconds}}")
    private long ${stalledValueField(claim)};
`
    )
  );
}

/** Todos los reclamos que apuntan a esta entidad, venga de la operación que venga. */
export function claimsFor(model, entityName) {
  return (model.services ?? [])
    .flatMap((service) => service.operations ?? [])
    .flatMap((operation) => operation.claim ?? [])
    .filter((claim) => claim.entity === entityName);
}

/**
 * El aviso de dialecto, una sola vez por build y para TODOS los mecanismos que leen
 * candidatos desde varias réplicas a la vez. Se emite aquí —y no en claim-sql.js—
 * porque es aquí donde se sabe qué hay generado de verdad en ESTE diseño, y va junto
 * porque repetir el mismo párrafo tres veces lo convierte en ruido que se salta.
 */
export function warnUnsupportedDialect(model) {
  if (model.persistenceKind === 'document') return;
  const database = model.stack?.database;
  if (!database || supportsSkipLocked(database)) return;

  const mechanisms = [
    ...(model.services ?? [])
      .flatMap((service) => service.operations ?? [])
      .flatMap((operation) => operation.claim ?? [])
      .map((claim) => `${claim.method}()`),
    ...reconciliationClaims(model).map((claim) => `${claim.method}()`),
    ...(usesOutbox(model) ? ['OutboxRelay.findPending()'] : []),
    // Y los barridos cuyo reclamo NO pudo generar build (rescatan filas EN VUELO, con una
    // cota temporal que vive en la prosa de `rules`). Son los que MÁS necesitan el aviso:
    // ahí el SELECT de candidatos lo escribe el agente, y nadie le va a decir que en SQL
    // Server el hint es otro, ni que un motor fuera de CLAIM_DIALECTS puede aceptar la
    // sintaxis y limitarse a ignorarla —le pasaba a H2, y fue una de las razones de
    // retirarlo del catálogo—. Antes quedaban fuera
    // porque esta lista solo miraba los reclamos generados, que es justo lo que no hay.
    ...unclaimedSweeps(model).map((operation) => `${operation.name} (barrido cuyo reclamo escribes tú)`)
  ];
  if (mechanisms.length === 0) return;
  model.warnings.push(unsupportedClaimWarning(database, mechanisms));
}

/**
 * Los barridos marcados como tales a los que build NO les generó reclamo.
 *
 * `model.js` marca `sweep` a toda operación con `schedule` que actúa sobre lo que encuentra,
 * pero solo emite `claim` cuando la transición sale de una COLA (un estado al que no llega
 * ninguna transición). Rescatar filas en vuelo no cumple eso, y entonces las DOS capas del
 * reclamo —la escritura condicional y la selección de candidatos— las escribe el agente.
 */
function unclaimedSweeps(model) {
  return (model.services ?? [])
    .flatMap((service) => service.operations ?? [])
    .filter((operation) => operation.sweep && (operation.claim ?? []).length === 0);
}

/** Los reclamos de reconciliación que build pudo generar, de todos los barridos. */
function reconciliationClaims(model) {
  return (model.services ?? [])
    .flatMap((service) => service.operations ?? [])
    .flatMap((operation) => operation.reconciles ?? [])
    .map((reconcile) => reconcile.claim)
    .filter(Boolean);
}

/**
 * La subida de la versión dentro del UPDATE del reclamo (claimVersionColumn): un UPDATE de JPQL no toca el @Version por su
 * cuenta. En documental no hace falta: MongoTemplate.findAndModify la sube solo (lo mide GV-1 de claim-check).
 */
const versionBump = (entity, claim) => (claimVersionColumn(entity, claim) ? ', e.lockVersion = e.lockVersion + 1' : '');

const enumConstant = (state) => screamingSnake(state);

/**
 * Cómo se llama el mecanismo del reclamo en el modelo que se está generando.
 *
 * El PUERTO es el mismo en las dos ramas —`List<E> claimForXxx()`—, pero lo que hay debajo no:
 * un UPDATE condicional con su JPQL en el relacional, un findAndModify con su Criteria en el
 * documental. El javadoc del puerto y la nota del stub son lo que el AGENTE lee, así que
 * nombrar ahí el mecanismo del otro motor no es un detalle de redacción: manda a buscar un
 * @Modifying donde hay un findAndModify, y el camino de menor resistencia de esa búsqueda es
 * escribir un segundo mecanismo en paralelo al que build ya generó.
 *
 * Vive aquí y lo importa services.js —que redacta la nota del stub— por la regla de siempre:
 * una forma se redacta en UN solo sitio, o la primera que cambie deja a la otra nombrando la
 * anterior.
 */
export function claimMechanism(model) {
  return model.persistenceKind === 'document'
    ? { conditional: 'un findAndModify condicional', write: 'findAndModify' }
    : { conditional: 'un UPDATE condicional', write: 'UPDATE' };
}

const stateList = (claim, enumType) =>
  claim.from.map((state) => `${enumType}.${enumConstant(state)}`).join(', ');

/**
 * La coletilla del reloj, común a los dos javadoc: quien lea el puerto tiene que saber que
 * la marca ya viene puesta, porque el camino de menor resistencia —estamparla en el
 * handler, después— es justo el que abre la ventana que este reclamo cerró.
 */
function describeStamp(model, claim) {
  if (!claim.stamps) return '';
  return `
     *
     * <p><b>Devuelve las filas con {@code ${claim.stamps.field}} ya estampado</b>: va dentro del propio
     * ${claimMechanism(model).write}, porque ${claim.stamps.reason} consulta esa marca. NO la vuelvas a poner desde el
     * handler — hacerlo ahí es una segunda escritura, y una caída entre las dos deja la fila con la
     * marca a NULL, invisible para siempre a quien la buscaba por {@code < :staleBefore}.`;
}

function describe(model, claim, entityName) {
  if (claim.stalled) return describeStalled(model, claim, entityName);
  const dueDoc = claim.due
    ? ` Solo los que ya vencieron ({@code ${claim.due.field} <= ahora}): el predicado sale del índice [estado, ${claim.due.field}] del diseño, y sin él se llevaría también los vigentes.`
    : '';
  return `Reclama hasta {@code batchSize} ${entityName} en estado ${claim.from.join(' o ')} y los pasa a ${claim.to}.${dueDoc}
     *
     * <p><b>Reclama, no lee.</b> Puede correr a la vez en varias réplicas: con
     * {@code @Scheduled}, en todas; con el cronómetro, cuando un tick se repite al vencer su arriendo. La lista
     * que devuelve son SOLO las filas que ESTA instancia se llevó: el paso a ${claim.to} va
     * en ${claimMechanism(model).conditional}, así que la fila que otra réplica reclamó antes no aparece
     * aquí. Leer el lote con un finder normal y marcarlo después se lo daría entero a todas.
     *
     * <p>El reclamo se COMMITEA antes de volver (transacción propia): eso es lo que lo hace
     * visible a las demás. Actúa sobre lo que devuelve FUERA de esta llamada — sostener una
     * transacción durante un envío o una llamada a un proveedor es justo lo que este método
     * existe para evitar.${describeStamp(model, claim)}`;
}

/**
 * El javadoc del RESCATE. Dice dos cosas que el del reclamo de una cola no necesita: que
 * hay una cota temporal y de dónde sale, y que lo que devuelve es trabajo ABANDONADO —
 * porque tratarlo como trabajo nuevo es exactamente lo que produce el efecto doble.
 */
function describeStalled(model, claim, entityName) {
  return `Rescata hasta {@code batchSize} ${entityName} ATASCADOS en ${claim.stalled.state}: los devuelve SIGUIENDO en ${claim.stalled.state}, con {@code ${claim.stalled.stampField}} renovado, para que el handler los pase a ${claim.to}.
     *
     * <p><b>Reclama, no lee.</b> Puede correr a la vez en varias réplicas: con
     * {@code @Scheduled}, en todas; con el cronómetro, cuando un tick se repite al vencer su arriendo. El reclamo es
     * ${claimMechanism(model).conditional} que solo casa si la fila sigue atascada, y renueva el reloj en
     * la misma escritura: la fila que otra réplica rescató antes ya no parece atascada y no
     * aparece aquí. Se COMMITEA antes de volver (transacción propia).
     *
     * <p><b>No cambia el estado: lo arrienda.</b> La transición a ${claim.to} es del DOMINIO —es la
     * que fija los campos que ese estado exige (un motivo, un instante)— y la hace el handler
     * con el agregado que esto devuelve. Moverla aquí dejaba la fila en ${claim.to} sin esos
     * campos, violando el invariante en el estado que la base ya expone (corrida notifications,
     * 2026-09-30). Y si el ciclo muere entre el reclamo y la transición, la fila sigue en
     * ${claim.stalled.state} con el reloj renovado: otro rescate la recoge pasado el plazo.
     *
     * <p><b>Y solo se lleva lo ABANDONADO.</b> ${claim.stalled.state} es un estado EN VUELO: hay
     * una instancia trabajando en esas filas ahora mismo. Entran solo las filas cuyo
     * {@code ${claim.stalled.stampField}} es más viejo que ${stalledDeadlineDoc(claim)}.
     * Ese plazo tiene que quedar por encima de lo que tarda un ciclo completo.
     *
     * <p>Lo que devuelve es trabajo que alguien dejó a medias, no trabajo nuevo: si el ciclo que
     * murió ya produjo un efecto externo irreversible, repetirlo lo duplica. Actúa en consecuencia.${describeStamp(model, claim)}`;
}

/** De dónde sale el plazo de un rescate, dicho en el javadoc. */
function stalledDeadlineDoc(claim) {
  return claim.stalled.parameter
    ? `el parámetro del diseño {@code ${claim.stalled.parameter.name}} (en ${claim.stalled.parameter.unit})`
    : `{@code sweep.${claim.stalled.configKey}.stalled-after-seconds}, que se ajusta por entorno`;
}

/** Métodos del puerto <E>Repository. */
export function portMethods(model, entity, imports) {
  const claims = claimsFor(model, entity.name);
  if (claims.length === 0) return [];
  imports.add('java.util.List');
  return claims.map(
    (claim) => `    /**
     * ${describe(model, claim, entity.name)}
     */
    List<${entity.name}> ${claim.method}();`
  );
}

/** Métodos de la interfaz Spring Data <E>JpaRepository (modelo relacional). */
export function jpaRepositoryMethods(model, entity, imports) {
  const claims = claimsFor(model, entity.name);
  if (claims.length === 0) return [];

  const { enumType, field } = entity.lifecycle;
  // La decisión de dialecto no se toma aquí: sale de lib/claim-sql.js, que es la misma
  // que consultan el relay del outbox y el reclamo de la reconciliación.
  const selection = claimSelectionSnippet({
    database: model.stack?.database,
    subject: 'el reclamo'
  });

  if (claims.some((claim) => claim.stalled || claim.stamps || claim.due)) imports.add('java.time.Instant');
  imports.add('java.util.List');
  imports.add('java.util.UUID');
  imports.add('org.springframework.data.domain.Pageable');
  imports.add('org.springframework.data.jpa.repository.Modifying');
  imports.add('org.springframework.data.jpa.repository.Query');
  imports.add('org.springframework.data.repository.query.Param');
  imports.add(`${subPackage(model, 'domain.enums')}.${enumType}`);
  for (const imported of selection.imports) imports.add(imported);

  return claims.flatMap((claim) => {
    const orderField = orderFieldOf(entity, claim);
    // El predicado de la cota, en las DOS consultas. En el UPDATE no es redundante con
    // el del SELECT: entre uno y otro puede haber pasado cualquier cosa, y sin él una
    // fila que acabe de entrar en el estado —porque otra réplica la tomó legítimamente
    // en esa ventana— se rescataría igual.
    // Con `due`, solo las filas cuyo plazo ya venció: el predicado de selección que el diseño
    // deja derivar de su índice [estado, plazo]. Sin él el reclamo se llevaba las vigentes.
    const stale =
      (claim.stalled ? ` and e.${claim.stalled.stampField} < :staleBefore` : '') +
      (claim.due ? ` and e.${claim.due.field} <= :now` : '');
    const staleParam =
      (claim.stalled ? ', @Param("staleBefore") Instant staleBefore' : '') +
      (claim.due ? ', @Param("now") Instant now' : '');
    // El reloj del estado de DESTINO, estampado en el MISMO SET que el cambio de estado.
    // No es un adorno: si se estampa después, en otra escritura, la réplica que muera en
    // medio deja la fila con el reloj a NULL, y quien vendría a recogerla filtra por
    // `reloj < :staleBefore` — donde NULL no es «viejo», es UNKNOWN. La fila se queda ahí
    // para siempre. Aquí va en la misma sentencia atómica y sale gratis.
    const stamp = claim.stamps ? `, e.${claim.stamps.field} = :claimedAt` : '';
    const stampParam = claim.stamps ? ', @Param("claimedAt") Instant claimedAt' : '';
    // El RESCATE no mueve el estado: renueva su reloj (un arriendo). La transición la hace el
    // dominio, que es quien fija los campos que el estado de destino exige.
    const update = claim.stalled
      ? `update ${entity.name}Jpa e set e.${claim.stalled.stampField} = :leasedAt where e.id = :id and e.${field} in :states${stale}`
      : `update ${entity.name}Jpa e set e.${field} = :to${stamp}${versionBump(entity, claim)} where e.id = :id and e.${field} in :states${stale}`;
    const updateParams = claim.stalled
      ? `@Param("id") UUID id, @Param("states") List<${enumType}> states${staleParam}, @Param("leasedAt") Instant leasedAt`
      : `@Param("id") UUID id, @Param("states") List<${enumType}> states, @Param("to") ${enumType} to${staleParam}${stampParam}`;
    return [
      `${selection.annotations}
    @Query("select e.id from ${entity.name}Jpa e where e.${field} in :states${stale}${jpqlLive(entity)} order by e.${orderField} asc")
    List<UUID> candidatesFor${claim.suffix}(@Param("states") List<${enumType}> states${staleParam}, Pageable pageable);`,

      `    /**
     * El reclamo propiamente dicho: ${
       claim.stalled
         ? `renueva {@code ${claim.stalled.stampField}} SOLO si la fila sigue en ${claim.stalled.state} y sigue
     * atascada; NO cambia el estado, porque la transición a ${claim.to} es del dominio`
         : `pasa la fila a ${claim.to} SOLO si sigue en su estado
     * de partida`
     }. Devuelve 1 si esta instancia se la llevó y 0 si otra llegó
     * antes. Esa comparación en el WHERE es toda la exclusión mutua, y no depende del motor.${
       claim.stamps
         ? `
     *
     * <p><b>Y estampa {@code ${claim.stamps.field}} en el MISMO UPDATE</b>, porque ${claim.stamps.reason}
     * consulta esa marca para decidir qué recoger. Estamparla después, en otra escritura, deja una
     * ventana: este reclamo ya está commiteado (transacción propia), así que una réplica que muera
     * ahí deja la fila en ${claim.to} con la marca a NULL — y {@code NULL < :staleBefore} no es
     * falso, es UNKNOWN, así que la fila no vuelve a entrar en ningún lote nunca más. No la
     * vuelvas a estampar desde el handler: ya viene puesta.`
         : ''
     }
     */
    @Modifying
    @Query("${update}")
    int ${claim.method}(${updateParams});`
    ];
  });
}

/** Métodos del adaptador <E>RepositoryImpl (modelo relacional). */
export function adapterMethods(model, entity, imports, jpaField) {
  const claims = claimsFor(model, entity.name);
  if (claims.length === 0) return [];

  const { enumType } = entity.lifecycle;
  imports.add('java.util.ArrayList');
  imports.add('java.util.List');
  imports.add('java.util.UUID');
  imports.add('org.springframework.data.domain.PageRequest');
  // La transacción del reclamo, con su nivel de aislamiento: lo decide el motor, y sale
  // del mismo módulo que decide SKIP LOCKED. Los imports son condicionales.
  const claimTx = claimTransaction(model.stack?.database);
  for (const imported of claimTx.imports) imports.add(imported);
  imports.add(`${subPackage(model, 'domain.enums')}.${enumType}`);
  // El @Value lo pide CUALQUIER reclamo, no solo el rescate: todos leen su cota del
  // adaptador (`sweep.<op>.batch-size`). Condicionarlo al rescate dejaba un @Value huérfano
  // en un barrido de COLA sin rescate, y el proyecto no compilaba desde cero — así llegó la
  // sexta corrida. El plazo del rescate es lo único que añade además el Instant.
  imports.add('org.springframework.beans.factory.annotation.Value');
  if (claims.some((claim) => claim.stalled || claim.due)) imports.add('java.time.Instant');
  if (claims.some((claim) => claim.stamps)) imports.add('java.time.Instant');

  return claims.map((claim) => {
    // El instante se calcula UNA vez y se pasa a las dos consultas: recalcularlo dentro
    // del bucle movería la cota entre el select y el update de cada fila.
    const staleBefore = claim.stalled
      ? `        // La cota del rescate: solo lo que lleva atascado más que el plazo configurado.
        Instant staleBefore = Instant.now().minusSeconds(${stalledValueField(claim)});
`
      : '';
    const staleArg = (claim.stalled ? ', staleBefore' : '') + (claim.due ? ', now' : '');
    const dueNow = claim.due
      ? `        // El predicado del plazo: solo lo que ya venció (${claim.due.field} <= ahora).
        Instant now = Instant.now();
`
      : '';
    // El instante del reclamo, también uno por tanda: dos filas de la misma pasada las
    // tomó la misma instancia en el mismo momento, y darles relojes distintos solo haría
    // que el rescate las recogiera en pasadas distintas sin ninguna razón.
    const claimedAt = claim.stamps
      ? `        // El reloj que ${claim.stamps.reason} va a consultar. Se estampa DENTRO del reclamo.
        Instant claimedAt = Instant.now();
`
      : '';
    const stampArg = claim.stamps ? ', claimedAt' : '';
    // El rescate arrienda: su UPDATE recibe el instante con el que renueva el reloj, y no el
    // estado de destino. Uno por tanda, igual que claimedAt.
    const leaseAt = claim.stalled
      ? `        // El reloj renovado: el rescate ARRIENDA la fila, no la mueve de estado.
        Instant leasedAt = Instant.now();
`
      : '';
    const claimArgs = claim.stalled
      ? `id, states${staleArg}, leasedAt`
      : `id, states, ${enumType}.${enumConstant(claim.to)}${staleArg}${stampArg}`;
    return `    /**
     * ${describe(model, claim, entity.name)}
     */
    @Override
${claimTx.annotation}
    public List<${entity.name}> ${claim.method}() {
${staleBefore}${dueNow}${claimedAt}${leaseAt}        List<${enumType}> states = List.of(${stateList(claim, enumType)});
        List<UUID> candidates = ${jpaField}.candidatesFor${claim.suffix}(states${staleArg}, PageRequest.of(0, ${batchField(claim)}));
        List<${entity.name}> claimed = new ArrayList<>();
        for (UUID id : candidates) {
            // 1 = la fila era mía; 0 = otra réplica la reclamó entre el select y el update.
            if (${jpaField}.${claim.method}(${claimArgs}) == 1) {
                ${jpaField}.findById(id).map(this::toDomain).ifPresent(claimed::add);
            }
        }
${sweepPassSignal(model, claim, imports, 'candidates.size()', batchField(claim))}        return claimed;
    }`;
  });
}

/**
 * Métodos del adaptador documental. En MongoDB no hay SKIP LOCKED y no hace falta:
 * `findAndModify` filtra y marca en la MISMA operación atómica sobre el documento, así
 * que dos réplicas no pueden llevarse el mismo. Es la forma que ya usa el relay
 * documental del outbox.
 */
export function documentAdapterMethods(model, entity, imports) {
  const claims = claimsFor(model, entity.name);
  if (claims.length === 0) return [];

  const { enumType, field } = entity.lifecycle;
  imports.add('java.util.ArrayList');
  imports.add('java.util.List');
  imports.add('org.springframework.data.mongodb.core.FindAndModifyOptions');
  imports.add('org.springframework.data.mongodb.core.query.Criteria');
  imports.add('org.springframework.data.mongodb.core.query.Query');
  imports.add('org.springframework.data.mongodb.core.query.Update');
  imports.add(`${subPackage(model, 'domain.enums')}.${enumType}`);
  // Sort va SIEMPRE: todo reclamo documental ordena, con cota temporal o sin ella.
  imports.add('org.springframework.data.domain.Sort');
  // El @Value lo pide CUALQUIER reclamo, no solo el rescate: todos leen su cota del
  // adaptador (`sweep.<op>.batch-size`). Condicionarlo al rescate dejaba un @Value huérfano
  // en un barrido de COLA sin rescate, y el proyecto no compilaba desde cero — así llegó la
  // sexta corrida. El plazo del rescate es lo único que añade además el Instant.
  imports.add('org.springframework.beans.factory.annotation.Value');
  if (claims.some((claim) => claim.stalled || claim.due)) imports.add('java.time.Instant');
  if (claims.some((claim) => claim.stamps)) imports.add('java.time.Instant');

  return claims.map((claim) => {
    const staleBefore = claim.stalled
      ? `        // La cota del rescate: solo lo que lleva atascado más que el plazo configurado.
        Instant staleBefore = Instant.now().minusSeconds(${stalledValueField(claim)});
`
      : '';
    // El mismo reloj que en la rama relacional, y por la misma razón: aquí entra en el
    // `Update` del findAndModify, así que se estampa en la MISMA operación atómica que
    // el cambio de estado. Fuera de ella habría una ventana, y un documento que la pille
    // se queda con la marca a nulo — invisible para siempre a quien filtra por `lt`.
    const claimedAt = claim.stamps
      ? `        // El reloj que ${claim.stamps.reason} va a consultar. Se estampa DENTRO del reclamo.
        Instant claimedAt = Instant.now();
`
      : '';
    const stampUpdate = claim.stamps ? `.set("${claim.stamps.field}", claimedAt)` : '';
    // El rescate arrienda: renueva el reloj en el MISMO findAndModify que comprueba que sigue
    // atascado, y no toca el estado (la transición es del dominio).
    const leaseAt = claim.stalled
      ? `        // El reloj renovado: el rescate ARRIENDA el documento, no lo mueve de estado.
        Instant leasedAt = Instant.now();
`
      : '';
    const updateExpr = claim.stalled
      ? `new Update().set("${claim.stalled.stampField}", leasedAt)`
      : `new Update().set("${field}", ${enumType}.${enumConstant(claim.to)})${stampUpdate}`;
    // El criterio temporal va DENTRO del findAndModify, que es lo que lo hace atómico:
    // filtrar por atascado y marcar en la misma operación no deja ventana entre las dos.
    const staleCriteria =
      (claim.stalled
        ? `
                    .and("${claim.stalled.stampField}").lt(staleBefore)`
        : '') + (claim.due ? `
                    .and("${claim.due.field}").lte(now)` : '');
    const dueNow = claim.due
      ? `        // El predicado del plazo: solo lo que ya venció (${claim.due.field} <= ahora).
        Instant now = Instant.now();
`
      : '';
    // El más viejo primero, y aquí hay que pedirlo: findAndModify sin orden devuelve lo
    // que el motor tenga a mano, así que con más candidatos que batchSize los más
    // antiguos podrían no reclamarse nunca.
    //
    // Y vale para los DOS sujetos, no solo para el rescate. Esto ordenaba únicamente cuando
    // había cota temporal, mientras la rama relacional ordena SIEMPRE (`order by e.<campo>
    // asc`, con el campo que elige `orderFieldOf`). Esa asimetría no era una diferencia del
    // motor: era el mismo argumento de arriba aplicado a medias — una cola sin orden deja
    // filas viejas al fondo indefinidamente en cuanto hay más de las que caben en un lote.
    const order = `.with(Sort.by(Sort.Direction.ASC, "${orderFieldOf(entity, claim)}"))`;
    return `    /**
     * ${describe(model, claim, entity.name)}
     */
    @Override
    public List<${entity.name}> ${claim.method}() {
${staleBefore}${dueNow}${claimedAt}${leaseAt}        List<${entity.name}> claimed = new ArrayList<>();
        FindAndModifyOptions options = FindAndModifyOptions.options().returnNew(true);
        for (int i = 0; i < ${batchField(claim)}; i++) {
            Query query = Query.query(Criteria.where("${field}").in(List.of(${stateList(claim, enumType)}))${staleCriteria})${order};
            Update update = ${updateExpr};
            ${entity.name}Document document = mongoTemplate.findAndModify(query, update, options, ${entity.name}Document.class);
            // Sin candidatos el lote se acaba antes que el batchSize, que es lo normal.
            if (document == null) {
                break;
            }
            claimed.add(toDomain(document));
        }
${sweepPassSignal(model, claim, imports, 'claimed.size()', batchField(claim))}        return claimed;
    }`;
  });
}

// ─── La guarda de una fila con un efecto externo irreversible ────────────────
//
// Otro reclamo, y no una variante del anterior: aquí no se elige un lote, se asegura
// UNA fila que el llamante ya eligió. Lo que comparten es lo único que importa —una
// escritura condicional que dice cuántas filas se llevó, y un commit propio— y lo que
// los separa es que este existe porque después viene un correo, que no lo deshace
// ningún rollback. Ver classifyGuardClaims() en lib/model.js.

/** El reclamo de guarda que apunta a esta entidad, si alguna operación lo declara. */
export function guardClaimsFor(model, entityName) {
  return (model.services ?? [])
    .flatMap((service) => service.operations ?? [])
    .map((operation) => operation.guardClaim)
    .filter((claim) => claim && claim.entity === entityName);
}

function describeGuard(claim, entityName) {
  return `Reclama ESTE ${entityName} para ${claim.operation}: lo pasa a ${claim.to} solo si sigue
     * en ${claim.from.join(' o ')}${claim.stampField ? `, y estampa ${claim.stampField}` : ''}. Devuelve
     * el agregado ya reclamado, o vacío si otra ejecución llegó antes.
     *
     * <p><b>Y confirma antes de volver</b> (transacción propia). Eso es lo que lo hace una
     * guarda y no una anotación en memoria: ${claim.operation} produce un efecto externo que
     * NO se deshace, así que la marca tiene que existir para todo el mundo ANTES de
     * producirlo. Si el proceso cae después del efecto y antes del commit final, la fila se
     * queda en ${claim.to} —que es justo lo que busca el rescate del barrido— en vez de volver
     * a ${claim.from.join(' o ')} y repetirse.
     *
     * <p>El vacío es la carrera perdida, y se traduce al error que el diseño declare para
     * «ya no está disponible». No es un caso excepcional: es el caso normal cuando dos
     * ejecuciones coinciden.`;
}

/** Método del puerto <E>Repository para el reclamo de guarda. */
export function guardPortMethods(model, entity, imports) {
  const claims = guardClaimsFor(model, entity.name);
  if (claims.length === 0) return [];
  imports.add('java.util.Optional');
  imports.add('java.util.UUID');
  return claims.map(
    (claim) => `    /**
     * ${describeGuard(claim, entity.name)}
     */
    Optional<${entity.name}> ${claim.method}(UUID id);`
  );
}

/** Métodos de la interfaz Spring Data <E>JpaRepository para el reclamo de guarda. */
export function guardJpaRepositoryMethods(model, entity, imports) {
  const claims = guardClaimsFor(model, entity.name);
  if (claims.length === 0) return [];

  const { enumType, field } = entity.lifecycle;
  imports.add('java.util.List');
  imports.add('java.util.UUID');
  imports.add('org.springframework.data.jpa.repository.Modifying');
  imports.add('org.springframework.data.jpa.repository.Query');
  imports.add('org.springframework.data.repository.query.Param');
  imports.add(`${subPackage(model, 'domain.enums')}.${enumType}`);

  return claims.map((claim) => {
    const stamp = claim.stampField ? `, e.${claim.stampField} = :now` : '';
    const stampParam = claim.stampField ? `, @Param("now") Instant now` : '';
    if (claim.stampField) imports.add('java.time.Instant');
    return `    /**
     * La guarda de ${claim.operation}: pasa la fila a ${claim.to} SOLO si sigue en su estado
     * de partida. Devuelve 1 si esta ejecución se la llevó y 0 si otra llegó antes. Esa
     * comparación en el WHERE es toda la exclusión mutua, y no depende del motor.
     */
    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query("update ${entity.name}Jpa e set e.${field} = :to${stamp}${versionBump(entity, claim)} where e.id = :id and e.${field} in :states")
    int ${claim.method}(@Param("id") UUID id, @Param("states") List<${enumType}> states, @Param("to") ${enumType} to${stampParam});`;
  });
}

/** Métodos del adaptador <E>RepositoryImpl para el reclamo de guarda (relacional). */
export function guardAdapterMethods(model, entity, imports, jpaField) {
  const claims = guardClaimsFor(model, entity.name);
  if (claims.length === 0) return [];

  const { enumType } = entity.lifecycle;
  imports.add('java.util.List');
  imports.add('java.util.Optional');
  imports.add('java.util.UUID');
  imports.add('org.springframework.transaction.annotation.Propagation');
  imports.add('org.springframework.transaction.annotation.Transactional');
  imports.add(`${subPackage(model, 'domain.enums')}.${enumType}`);

  return claims.map((claim) => {
    const stampArg = claim.stampField ? ', Instant.now()' : '';
    if (claim.stampField) imports.add('java.time.Instant');
    return `    /**
     * ${describeGuard(claim, entity.name)}
     */
    @Override
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public Optional<${entity.name}> ${claim.method}(UUID id) {
        // REQUIRES_NEW, y no la transacción del llamante: si la marca esperase al commit de
        // aquella, no existiría para nadie durante el efecto externo, que es cuando hace falta.
        int claimed = ${jpaField}.${claim.method}(
                id, List.of(${stateList(claim, enumType)}), ${enumType}.${enumConstant(claim.to)}${stampArg});
        if (claimed == 0) {
            return Optional.empty();
        }
        return ${jpaField}.findById(id).map(this::toDomain);
    }`;
  });
}

/** Métodos del adaptador documental para el reclamo de guarda. */
export function guardDocumentAdapterMethods(model, entity, imports) {
  const claims = guardClaimsFor(model, entity.name);
  if (claims.length === 0) return [];

  const { enumType, field } = entity.lifecycle;
  imports.add('java.util.List');
  imports.add('java.util.Optional');
  imports.add('java.util.UUID');
  imports.add('org.springframework.data.mongodb.core.FindAndModifyOptions');
  imports.add('org.springframework.data.mongodb.core.query.Criteria');
  imports.add('org.springframework.data.mongodb.core.query.Query');
  imports.add('org.springframework.data.mongodb.core.query.Update');
  imports.add(`${subPackage(model, 'domain.enums')}.${enumType}`);

  return claims.map((claim) => {
    const stamp = claim.stampField ? `.set("${claim.stampField}", Instant.now())` : '';
    if (claim.stampField) imports.add('java.time.Instant');
    return `    /**
     * ${describeGuard(claim, entity.name)}
     */
    @Override
    public Optional<${entity.name}> ${claim.method}(UUID id) {
        // findAndModify filtra y marca en la MISMA operación atómica sobre el documento: no
        // hay ventana entre comprobar el estado y llevárselo, y tampoco hace falta abrir
        // transacción para que la marca sea visible.
        Query query = Query.query(Criteria.where("_id").is(id)
                .and("${field}").in(List.of(${stateList(claim, enumType)})));
        Update update = new Update().set("${field}", ${enumType}.${enumConstant(claim.to)})${stamp};
        ${entity.name}Document document = mongoTemplate.findAndModify(
                query, update, FindAndModifyOptions.options().returnNew(true), ${entity.name}Document.class);
        return Optional.ofNullable(document).map(this::toDomain);
    }`;
  });
}
