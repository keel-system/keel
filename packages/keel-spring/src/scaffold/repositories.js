// Persistencia hexagonal completa (patrón del prototipo): por cada raíz de
// agregado persistida se generan (1) el puerto <E>Repository en
// domain/repository, (2) la interfaz Spring Data <E>JpaRepository y (3) el
// adaptador <E>RepositoryImpl con el mapeo domain↔JPA inline (toDomain/toJpa),
// derivado campo a campo de los mismos miembros que usan dominio y Jpa.

import { childPages } from '@keel-system/keel-core/gen/child-pages';
const lowerFirst = (name) => name.charAt(0).toLowerCase() + name.slice(1);
import { deleteLoadedJpa, deleteLoadedPort, deletesLoaded, loadExpectingAdapter, loadExpectingPort, loadsExpecting } from './conditional-writes.js';
import { javaFile, javaPath, subPackage } from './render.js';
import { domainMembers, domainSubPackage, domainTypeImport, capitalize } from './entities.js';
import { jpaMembers, backReferenceTo, JPA_PKG } from './persistence-entities.js';
import { idBatchReason, listedIdQueries } from '@keel-system/keel-core/gen/ref-targets';
import { inverseFindersOf } from '@keel-system/keel-core/gen/inverse-collections';
import { refIdJava } from './persistence-members.js';
import { pluralize } from '../lib/naming.js';
import * as claim from './claim.js';
import { adapterArming } from './timer.js';
import { saveGuardLine } from './entity-checks.js';
import * as reconciliationClaim from './reconciliation-claim.js';
import * as paymentSweepClaim from './payment-sweep-claim.js';
import * as conditionalUniqueness from './conditional-uniqueness.js';
import { textFoldImport } from './text-fold.js';
import { entityFinders, finderFields, jpaFinderMethods, likePatternHelper, portFinderMethods } from './finders.js';
import { isScopedRoot, readScopeJpaMethods, readScopePortMethods } from './read-scope.js';
import { childScopedOwners } from '@keel-system/keel-core/gen/read-scope';
import { listsUnscoped } from '@keel-system/keel-core/gen/features';
import { partialUniqueIndexes } from './persistence-members.js';
import { collectInternalEntities, keyShadow, naturalKeyBatchReason, naturalKeyIsIdentity, uniqueFields } from '@keel-system/keel-core/gen/relational';
import { childIdDocumentPath, internalUniqueKeys } from '@keel-system/keel-core/gen/internal-unique';
import { deadlineOwner, modelDeadlines, rootByChildFinder } from '@keel-system/keel-core/gen/deadlines';
import { childReliefs, childReliefNote } from '@keel-system/keel-core/gen';
import * as lifecycle from './data-lifecycle.js';
import * as history from './history.js';
import { persistenceErrorsImport } from './persistence-errors.js';
import { JAVA_PROJECTION } from '../lib/java-projection.js';

export const PORT_PKG = 'domain.repository';
export const REPO_PKG = 'infrastructure.persistence.repositories';

export function generate(model) {
  if (!model.layersPresent.persistence || model.persistenceKind === 'document') return [];

  const files = [];
  for (const entity of model.entities.filter((e) => e.persisted && e.isAggregateRoot)) {
    const paginated = model.services.some(
      (group) => group.entity === entity.name && group.operations.some((op) => op.paginated)
    );
    // Un listado acotado (DSL 2.27) no da el list(pageable) sin scope: la única puerta paginada de esa raíz es su
    // finder, que exige el ReadScope. Dejar la otra al lado es dejar el camino que no filtra a un import de distancia.
    const listed = listsUnscoped(model, entity);
    // Lectura por lote: solo las raíces que algún payload embebe (`embed`) la
    // necesitan, y solo ellas la reciben — un puerto no se ensancha con métodos
    // que nadie llama. Es lo que permite resolver los embeds de una página con
    // una consulta por agregado en vez de una por elemento (N+1).
    const batchLookup = Boolean(idBatchReason(model, entity));
    files.push(renderPort(model, entity, listed, batchLookup));
    files.push(renderJpaRepository(model, entity));
    files.push(renderAdapter(model, entity, paginated, batchLookup, listed));
  }
  return files;
}

/**
 * Parámetros del finder de la clave natural, resueltos contra los MIEMBROS del
 * agregado y no contra sus campos escalares.
 *
 * La diferencia la marca una clave natural que atraviesa una referencia a otro
 * agregado (`naturalKey: [owner, slug]`): el diseño la nombra `owner`, pero ni el
 * dominio ni el espejo tienen esa propiedad — guardan `ownerId`, un `UUID`. Spring
 * Data valida los finders derivados al construir el contexto, así que un
 * `findByOwnerAndSlug(String, …)` no falla al compilar: **tumba el arranque** con
 * PropertyReferenceException, y solo se ve al levantar la aplicación.
 */
export function naturalKeyParams(model, entity) {
  const members = domainMembers(model, entity);
  return (entity.naturalKey ?? []).map((fieldName) => {
    // Por nombre propio (campo escalar) o por el nombre de la relación que el
    // diseño usa (`owner` → miembro `ownerId`).
    const member = members.find((m) => m.name === fieldName || m.relation?.name === fieldName);
    if (member) {
      // Un miembro escalar ENVUELVE al campo resuelto, y los imports del tipo
      // (java.time.LocalDate, java.math.BigDecimal…) viven ahí dentro: tomarlos
      // solo del miembro deja el finder citando un tipo que nadie importa.
      //
      // Y un enum no trae import propio (lo pone el paquete del proyecto): sin él, el finder de una clave natural
      // enum no compilaba en el puerto, en Spring Data ni en el adaptador (corrida notifications-spring, 2026-12-02).
      const typeImport = member.field ? domainTypeImport(model, member.field) : null;
      const imports = member.imports ?? member.field?.imports ?? [];
      return {
        name: member.name,
        javaType: member.javaType,
        imports: typeImport && !imports.includes(typeImport) ? [...imports, typeImport] : imports,
        fold: member.field ? keyShadow(member.field) : null
      };
    }

    const field = entity.fields.find((f) => f.name === fieldName);
    if (!field) {
      model.warnings.push(
        `persistence.entities.${entity.name}: la clave natural nombra "${fieldName}", que no es un campo ni una relación del agregado; el finder derivado se genera con ese nombre tal cual y Spring Data lo rechazará al arrancar.`
      );
    }
    return { name: fieldName, javaType: field?.javaType ?? 'String', imports: field?.imports ?? [] };
  });
}

/**
 * El finder de la clave natural, POR LOTE.
 *
 * Existe por el caso simétrico al del `embed`: un command cuya entrada trae una lista
 * acotada (`maxItems`) y cuyo handler tiene que consultar algo una vez por elemento. Los
 * resolvers por lote salen de un `embed` en la SALIDA; aquí la lista está en la ENTRADA,
 * así que el puerto solo traía el finder de un elemento y el camino de menor resistencia
 * era el bucle. Ocurrió tal cual: un handler comprobando la lista de supresión con un
 * `findByApplicationIdAndAddress(...)` por destinatario, hasta 20 consultas por petición
 * (`conventions/read-composition.md`). Añadir el método era territorio del agente de
 * código; el pase de calidad, que tiene prohibido cambiar firmas, solo pudo reportarlo.
 *
 * El enlace es mecánico y no una corazonada: el último componente de la clave natural y
 * los elementos de esa lista son **el mismo value type declarado** (`EmailAddress`), que
 * es precisamente lo que el diseño dice al ponerle nombre. Dos `string` no se atarían —
 * por eso se exige un tipo con nombre y no un primitivo.
 */
export function naturalKeyBatchFinder(model, entity) {
  // Por los parámetros de la clave y no por `naturalKeyFinder`: una réplica cuyo `keyField` es el id no tiene finder
  // sencillo (lo cubre `findById`) y su lectura por lote sigue haciendo falta.
  const params = naturalKeyParams(model, entity);
  if (params.length === 0) return null;
  const finder = { params };
  // Cuándo hace falta lo decide keel-core, igual para keel-nest: una lista del mismo value type
  // en la entrada, o la copia de una réplica que lee una operación de listado.
  const reason = naturalKeyBatchReason(model, entity);
  if (!reason) return null;
  // Un campo plegado se busca por su sombra, y el lote no la conoce todavía: mejor sin lote
  // que un lote que compara el valor crudo.
  if (finder.params[finder.params.length - 1].fold) return null;

  const last = entity.naturalKey[entity.naturalKey.length - 1];
  const field = entity.fields.find((f) => f.name === last);

  const leading = finder.params.slice(0, -1);
  const tail = finder.params[finder.params.length - 1];
  // `address` → `addresses`, no `addresss`: el parámetro se lee en el handler y un plural
  // mal formado es la clase de detalle que se copia de una operación a la siguiente.
  const plural = pluralize(tail.name);
  return {
    reason,
    typeName: field.typeName,
    elementType: field.javaType,
    name: 'findAllBy' + finder.params.map((p) => capitalize(p.name)).join('And') + 'In',
    signature: [...leading.map((p) => `${p.javaType} ${p.name}`), `Collection<${field.javaType}> ${plural}`].join(', '),
    args: [...leading.map((p) => p.name), plural].join(', '),
    imports: finder.params.flatMap((p) => p.imports ?? [])
  };
}

/**
 * Los finders por ELEMENTO de una colección, cuando el diseño declara que un recurso tiene varias
 * credenciales: por HTTP (`security.authentication.callerIdentity.from.resolvedBy`) o por el
 * broker (`messaging.subscriptions.<E>.identity.resolvedBy`, DSL 2.17).
 *
 * Por defecto la correspondencia credencial↔recurso es 1:1 y basta el finder de la clave natural.
 * Cuando no lo es, ese finder resuelve solo la credencial que casualmente coincide con la clave, y
 * las demás acaban en un 403 en el camino feliz — sin excepción, sin log, en la puerta de entrada
 * del servicio. Lo destapó la corrida notification-mailer sobre PostgreSQL: bloqueó nueve
 * escenarios y cinco clases enteras. Por el broker el hueco era el mismo con otro síntoma: el
 * emisor iba a la cola de descartes (hallazgo 1 de R9).
 *
 * Uno por `Entidad.campo` distinto que el diseño nombre para ESTA entidad, y ninguno si no nombra
 * ninguno: es un método que existe por una declaración concreta, no una capacidad que se le da a
 * todos los agregados. Lo normal es uno solo, compartido por las dos puertas.
 */
export function credentialFinders(model, entity) {
  const declared = [
    model.security?.callerIdentity?.resolvedBy,
    ...(model.subscriptions ?? []).map((sub) => resolvedByOf(sub.identity?.resolvedBy))
  ].filter((resolved) => resolved && resolved.entity === entity.name);
  const seen = new Set();
  const finders = [];
  for (const resolved of declared) {
    if (seen.has(resolved.field)) continue;
    seen.add(resolved.field);
    const field = entity.fields.find((candidate) => candidate.name === resolved.field);
    // `crossrefs` ya rechaza que no exista o que no sea lista; aquí solo se comprueba para no
    // emitir un método contra un campo que el modelo no trae.
    if (!field || !field.list) continue;
    finders.push({
      name: credentialFinderName(resolved.field),
      field: resolved.field,
      javaType: field.elementJavaType ?? 'String'
    });
  }
  return finders;
}

/** El nombre del finder de `Entidad.campo`: lo usan también las notas al agente. */
export function credentialFinderName(field) {
  return `findBy${capitalize(field)}Containing`;
}

// `Entidad.campo` de una suscripción, partido como el de callerIdentity (model.js lo parte allí).
function resolvedByOf(raw) {
  if (!raw) return null;
  const [entity, field] = String(raw).split('.');
  return { entity, field };
}

/**
 * El finder de la fila que OCUPA cada índice único condicionado: `findBy<Campos>And<Campo del
 * when>(…, estado)`.
 *
 * build ya generaba `flushPendingWrites()` y la nota de ORDEN de la operación que releva, y las
 * dos presuponen encontrar primero la fila que está en el estado condicionado para retirarla. El
 * puerto no tenía cómo: el agente escribía el finder en el puerto, en Spring Data y en el
 * adaptador (corrida notification-mailer R8). Se emite en las DOS ramas porque el puerto es uno.
 *
 * Solo con un `when` sobre un campo directo: un dot-path no tiene propiedad que derivar. Y no
 * se duplica el de la clave natural si coincidieran.
 */
export function occupantFinders(model, entity) {
  const seen = new Set([naturalKeyFinder(model, entity)?.name].filter(Boolean));
  const finders = [];
  for (const index of partialUniqueIndexes(entity)) {
    if (!index.when?.field || index.when.field.includes('.')) continue;
    const params = naturalKeyParams(model, { ...entity, naturalKey: [...index.fields, index.when.field] });
    const name = 'findBy' + params.map((p) => capitalize(p.name)).join('And');
    if (seen.has(name)) continue;
    seen.add(name);
    finders.push({
      params,
      name,
      state: index.when.equals,
      signature: params.map((p) => `${p.javaType} ${p.name}`).join(', '),
      args: params.map((p) => p.name).join(', '),
      store: storeQuery(params)
    });
  }
  return finders;
}

/**
 * El finder de cada campo `unique` suelto de la raíz (`checksum: { unique: true }` → `findByChecksum`).
 *
 * La unicidad tiene su constraint y su error declarado, y el traductor de errores ya mapea la
 * violación; pero el caso de uso suele comprobarla ANTES de un efecto que no se deshace con la
 * transacción —subir el binario al almacenamiento, llamar a un proveedor—, y para eso el puerto solo
 * traía el finder de la clave natural. Lo escribieron a mano las tres corridas de asset-vault
 * (`findByChecksum`, `existsByChecksum`), en los dos generadores. Mismos campos que reciben un `uk_`
 * propio (`uniqueFields` de keel-core), así que el que es por sí solo la clave natural no se repite.
 */
export function uniqueFieldFinders(model, entity) {
  const seen = new Set(
    [naturalKeyFinder(model, entity)?.name, ...occupantFinders(model, entity).map((finder) => finder.name)].filter(Boolean)
  );
  const finders = [];
  for (const field of uniqueFields(entity)) {
    if (field.list) continue;
    const params = naturalKeyParams(model, { ...entity, naturalKey: [field.name] });
    const name = 'findBy' + params.map((p) => capitalize(p.name)).join('And');
    if (seen.has(name)) continue;
    seen.add(name);
    finders.push({
      params,
      name,
      field: field.name,
      signature: params.map((p) => `${p.javaType} ${p.name}`).join(', '),
      args: params.map((p) => p.name).join(', '),
      store: storeQuery(params)
    });
  }
  return finders;
}

/**
 * Las claves únicas GLOBALES de las hijas del agregado (`internalUniqueKeys` de keel-core): `existsBy<Campo>` en el puerto
 * de la raíz, para comprobarlas antes de un efecto que la transacción no deshace, como `uniqueFieldFinders` con las de la
 * raíz. Sin él, el agente lo escribía a mano en el puerto y el adaptador generados (corrida payment-dotnet,
 * `ExistsByRefundRequestId`). El mismo criterio que keel-nest, keel-dotnet y keel-go. En JPA es una consulta sobre la
 * entidad de la hija y en MongoDB sobre la ruta del array embebido: ninguna depende del nombre de la colección.
 */
export function internalUniqueFinders(model, entity) {
  if (!entity.isAggregateRoot) return [];
  const taken = new Set(
    [naturalKeyFinder(model, entity), ...occupantFinders(model, entity), ...uniqueFieldFinders(model, entity)].filter(Boolean).map((finder) => finder.name)
  );
  return internalUniqueKeys(model, entity)
    .map((key) => {
      const typeImport = domainTypeImport(model, key.field);
      return {
        ...key,
        name: `existsBy${capitalize(key.field.name)}`,
        param: key.field.name,
        javaType: key.field.javaType,
        imports: [...(key.field.imports ?? []), ...(typeImport ? [typeImport] : [])],
        storeType: key.shadow ? 'String' : key.field.javaType,
        storeArg: key.shadow ? `TextFold.${key.shadow.accents ? 'foldCaseAndAccents' : 'foldCase'}(${key.field.name})` : key.field.name,
        property: key.shadow?.name ?? key.field.name
      };
    })
    .filter((finder) => !taken.has(finder.name));
}

/**
 * `findBy<Hija>Id` en el puerto de una raíz con hijas que tienen un plazo (DSL 2.26 sobre una hija, G46): el handler del
 * cronómetro solo tiene el id de la HIJA (es el `entity_id` de su temporizador) y carga la raíz por él (keel-core,
 * `deadlines.js`, D3). Uno por hija, aunque declare varios plazos.
 */
export function childDeadlineFinders(model, entity) {
  if (!entity.isAggregateRoot) return [];
  const seen = new Set();
  // Las hijas con un plazo (G46) y las que se leen acotadas (G55): las dos se cargan por la raíz con el id de la hija.
  return [...modelDeadlines(model).map(({ entity: owned }) => deadlineOwner(model, owned)), ...childScopedOwners(model, entity.name)]
    .filter((owner) => owner?.child && owner.root.name === entity.name && !seen.has(owner.child.name) && seen.add(owner.child.name))
    .map((owner) => ({
      owner,
      name: rootByChildFinder(owner),
      param: `${owner.child.name.charAt(0).toLowerCase()}${owner.child.name.slice(1)}Id`,
      javaType: owner.child.idField?.javaType ?? 'UUID',
      childId: owner.child.idField?.name ?? 'id',
      relation: owner.relation.name,
      documentPath: childIdDocumentPath(model, owner)
    }));
}

export function naturalKeyFinder(model, entity) {
  // Una clave que es la identidad no da finder propio: ya está `findById` en el puerto.
  if (naturalKeyIsIdentity(entity)) return null;
  const params = naturalKeyParams(model, entity);
  if (params.length === 0) return null;
  return {
    params,
    name: 'findBy' + params.map((p) => capitalize(p.name)).join('And'),
    signature: params.map((p) => `${p.javaType} ${p.name}`).join(', '),
    args: params.map((p) => p.name).join(', '),
    store: storeQuery(params)
  };
}

/**
 * La consulta que el finder hace al ALMACÉN, que no siempre es la del puerto. Un campo con
 * `compare: ignore-case` se busca por su sombra plegada, que es lo que la unicidad indexa: por el
 * valor crudo, «Tools» no encuentra la categoría «tools» que el índice dice que ya existe (corrida
 * catalog de keel-nest). El puerto sigue recibiendo el valor tal cual; el adaptador lo pliega.
 */
export function storeQuery(params) {
  const folds = params.some((p) => p.fold);
  return {
    folds,
    name: 'findBy' + params.map((p) => capitalize(p.fold ? p.fold.name : p.name)).join('And'),
    signature: params.map((p) => (p.fold ? `String ${p.fold.name}` : `${p.javaType} ${p.name}`)).join(', '),
    args: params.map((p) => (p.fold ? `TextFold.${p.fold.accents ? 'foldCaseAndAccents' : 'foldCase'}(${p.name})` : p.name)).join(', ')
  };
}

/**
 * La identidad de una raíz tal como la declara el diseño: tipo Java, imports y getter.
 *
 * Fuente única para el puerto, Spring Data, los dos adaptadores y el resolver de referencias.
 * Hasta la corrida user-profile (2026-10-01) los cinco escribían `UUID id` y `getId()` a
 * mano, y una raíz cuya identidad es natural —la lápida `DeletedSubject`, con `subject: String`
 * como `id: true`— salía con un puerto que no compilaba contra su propio espejo, que sí la
 * mapeaba bien. Sin campo id (no debería pasar: crossrefs exige uno) cae al `UUID id` de siempre.
 */
export function rootId(entity) {
  const field = entity.idField;
  if (!field) return { name: 'id', javaType: 'UUID', imports: ['java.util.UUID'], getter: 'getId' };
  return {
    name: field.name,
    javaType: field.javaType,
    imports: field.imports ?? [],
    getter: `get${capitalize(field.name)}`
  };
}

// Puerto de salida del dominio: interfaz sin dependencia de JPA (usa
// Page/Pageable de Spring Data como pragmatismo, igual que el prototipo).
//
// Es agnóstico del motor por construcción —nombra el dominio y Page/Pageable, nada
// más—, así que la rama documental lo REUTILIZA en vez de tener uno propio: el
// contrato que ve el dominio no puede depender de dónde se guarda el agregado.
export function renderPort(model, entity, paginated, batchLookup) {
  const imports = new Set([
    `${subPackage(model, domainSubPackage(entity))}.${entity.name}`,
    'java.util.Optional',
    'java.util.UUID'
  ]);

  const id = rootId(entity);
  for (const name of id.imports) imports.add(name);
  const methods = [`    Optional<${entity.name}> findById(${id.javaType} ${id.name});`];
  // La carga que compara la versión (api.concurrency, D4): la de las raíces que escribe alguna escritura condicional.
  if (loadsExpecting(model, entity)) {
    imports.add('java.util.List');
    methods.push(loadExpectingPort(entity, id));
  }
  // El borrado de una escritura condicional, con la versión cargada (G116).
  if (deletesLoaded(model, entity)) methods.push(deleteLoadedPort(entity));
  // La carga acotada (DSL 2.27, D5): por id o por la clave natural de la ruta (T7).
  methods.push(...readScopePortMethods(model, entity, imports));
  if (batchLookup) {
    imports.add('java.util.Collection');
    imports.add('java.util.List');
    methods.push(`    /**
     * Carga en UNA consulta las raíces de la colección de ids. El orden de salida
     * NO está garantizado y los ids inexistentes simplemente no aparecen: quien
     * llama indexa por id${idBatchReason(model, entity) === 'embed' ? ` (ver ${entity.name}RefResolver)` : ''}.${idBatchReason(model, entity) === 'listed-ids' ? `
     *
     * <p>La usa ${listedIdQueries(model, entity).map((op) => op.name).join(', ')}, que recibe la lista de ids: leerlos en un
     * bucle es una consulta por elemento.` : ''}
     */
    List<${entity.name}> findAllById(Collection<${id.javaType}> ids);`);
  }
  methods.push(...inversePortMethods(model, entity, imports));
  const finder = naturalKeyFinder(model, entity);
  if (finder) {
    for (const param of finder.params) for (const name of param.imports) imports.add(name);
    methods.push(`    Optional<${entity.name}> ${finder.name}(${finder.signature});`);
  }
  for (const occupant of occupantFinders(model, entity)) {
    for (const param of occupant.params) for (const name of param.imports) imports.add(name);
    methods.push(`    /**
     * La fila que OCUPA el índice único condicionado sobre '${occupant.state}': como mucho una por
     * clave, que es justo lo que el índice garantiza. La operación que releva la busca aquí para
     * retirarla antes de activar la nueva.
     */
    Optional<${entity.name}> ${occupant.name}(${occupant.signature});`);
  }
  for (const unique of uniqueFieldFinders(model, entity)) {
    for (const param of unique.params) for (const name of param.imports) imports.add(name);
    methods.push(`    /**
     * El ${entity.name} que ya tiene este ${unique.field}, que es único: para comprobarlo antes de un
     * efecto que la transacción no deshace. La carrera la sigue arbitrando la constraint.
     */
    Optional<${entity.name}> ${unique.name}(${unique.signature});`);
  }
  for (const page of childPages(model, entity.name)) {
    imports.add('org.springframework.data.domain.Page');
    imports.add('org.springframework.data.domain.Pageable');
    imports.add(`${model.service.basePackage}.domain.entity.${page.owner.child.name}`);
    methods.push(`    /**
     * La página de los ${page.owner.child.name} de un ${entity.name} (${page.operations.join(', ')}): con el orden del Pageable
     * —el del diseño si el cliente no pide otro— y el desempate por id, y el total de las suyas. G60.
     */
    Page<${page.owner.child.name}> ${page.method}(${entity.idField?.javaType ?? 'UUID'} ${lowerFirst(entity.name)}Id, Pageable pageable);`);
  }
  for (const child of childDeadlineFinders(model, entity)) {
    imports.add('java.util.Optional');
    methods.push(`    /**
     * El ${entity.name} que contiene el ${child.owner.child.name} con este id: lo usan el plazo de la hija (el cronómetro
     * solo tiene su id) y la lectura acotada de la hija, que la carga por la raíz.
     */
    Optional<${entity.name}> ${child.name}(${child.javaType} ${child.param});`);
  }
  for (const exists of internalUniqueFinders(model, entity)) {
    for (const name of exists.imports) imports.add(name);
    methods.push(`    /**
     * ¿Hay ya un ${exists.entity.name} con este ${exists.field.name}, en cualquier ${entity.name}? Es único en todos: para
     * comprobarlo antes de un efecto que la transacción no deshace. La carrera la sigue arbitrando la constraint.
     */
    boolean ${exists.name}(${exists.javaType} ${exists.param});`);
  }
  for (const credential of credentialFinders(model, entity)) {
    methods.push(`    /**
     * Resuelve el agregado a partir de UNA de sus credenciales.
     *
     * <p>Existe porque el diseño declara que un mismo ${entity.name} tiene varias
     * ({@code resolvedBy: ${entity.name}.${credential.field}}), así que la que trae el token o el mensaje no tiene por qué ser
     * clave natural. Buscar por la clave natural resolvería solo una de ellas y las demás no
     * encontrarían nada — un 403 en el camino feliz.
     */
    Optional<${entity.name}> ${credential.name}(${credential.javaType} ${credential.field.replace(/s$/, '')});`);
  }
  const batchFinder = naturalKeyBatchFinder(model, entity);
  if (batchFinder) {
    imports.add('java.util.Collection');
    imports.add('java.util.List');
    for (const name of batchFinder.imports) imports.add(name);
    methods.push(`    /**
     * El mismo finder, para una colección de ${batchFinder.typeName}: UNA consulta en vez
     * de una por elemento. ${batchFinder.reason === 'replica-listing'
      ? `Es la copia local de una réplica y la lee una operación de listado: leerla en un bucle
     * es N consultas por página, el mismo coste que la réplica existe para no pagar.`
      : batchFinder.reason === 'scope-claim'
        ? `Es el recurso sobre el que se acota el acceso (scoping.over): el claim del token
     * enumera los valores que el llamante puede ver, y el listado acotado los resuelve aquí de una vez.`
        : `Alguna operación recibe esos valores en una lista acotada de su
     * entrada, y comprobarlos en un bucle es N consultas por petición.`}
     *
     * <p>El orden de salida NO está garantizado y lo que no exista simplemente no aparece:
     * quien llama indexa por ${batchFinder.typeName} lo que le vuelve.
     */
    List<${entity.name}> ${batchFinder.name}(${batchFinder.signature});`);
  }
  if (paginated) {
    imports.add('org.springframework.data.domain.Page');
    imports.add('org.springframework.data.domain.Pageable');
    methods.push(`    Page<${entity.name}> list(Pageable pageable);`);
  }
  // El reclamo de los barridos. Va en el puerto —y no en un servicio aparte— porque es
  // una consulta de persistencia como las demás, y porque su forma correcta depende del
  // motor: dejarla fuera es dejar que la escriba quien no sabe contra qué corre.
  // Los finders de las búsquedas con todos sus inputs enlazados (DSL 2.22, keel-core/gen/query-filters.js).
  methods.push(...portFinderMethods(model, entity, imports));
  methods.push(...claim.portMethods(model, entity, imports));
  // Y la guarda de una fila con un efecto externo irreversible detrás: mismo argumento,
  // sujeto distinto (una fila que el llamante ya eligió, no un lote que se elige aquí).
  methods.push(...claim.guardPortMethods(model, entity, imports));
  // El del barrido de reconciliación es otro reclamo distinto —marca persistida con
  // caducidad, no transición del lifecycle— y por eso vive en su propio módulo.
  methods.push(...reconciliationClaim.portMethods(model, entity, imports));
  // El reclamo del barrido de pagos (G11 de la corrida payment de prueba-gelsa): lo escribía el agente.
  methods.push(...paymentSweepClaim.portMethods(model, entity, imports));
  // Y el drenaje explícito que exige un índice único condicionado: no es una consulta, es la
  // única forma de ORDENAR dos escrituras sobre la misma clave desde `application`, que no puede
  // importar Spring. Ver conditional-uniqueness.js.
  methods.push(...conditionalUniqueness.portMethods(model, entity));
  methods.push(`    ${entity.name} save(${entity.name} entity);`, lifecycle.deletePortMethod(model, entity, id));
  // La restauración de un borrado lógico (DSL 2.28, D6): la borrada por su clave y la restauración por id.
  methods.push(...lifecycle.restorePortMethods(model, entity, id, finder, imports));
  // El historial de cambios (DSL 2.29, D7): su lectura carga la raíz como su ficha.
  methods.push(...history.historyPortMethods(model, entity, imports));

  const body = `/**
 * Puerto de persistencia del agregado ${entity.name}; el adaptador JPA vive en
 * infrastructure/persistence/repositories.
 */
public interface ${entity.name}Repository {

${methods.join('\n\n')}
}`;

  return {
    path: javaPath(model, PORT_PKG, `${entity.name}Repository`),
    content: javaFile(subPackage(model, PORT_PKG), [...imports], body)
  };
}

function renderJpaRepository(model, entity) {
  const imports = new Set([
    `${subPackage(model, JPA_PKG)}.${entity.name}Jpa`,
    'org.springframework.data.jpa.repository.JpaRepository',
    'java.util.UUID'
  ]);
  const id = rootId(entity);
  for (const name of id.imports) imports.add(name);

  // Colecciones hijas del agregado: se traen EN LA MISMA consulta al leer UN solo
  // agregado. Con @BatchSize costarían una consulta extra por colección; con el grafo,
  // ninguna.
  //
  // Y solo aquí: un @EntityGraph sobre una consulta PAGINADA obliga a Hibernate a traer
  // todas las filas y paginar EN MEMORIA (HHH000104), que es cambiar dos consultas
  // acotadas por una que crece con la tabla. Para el listado, el lote.
  const childCollections = jpaMembers(model, entity)
    .filter((member) => member.kind === 'relationMany')
    .map((member) => member.name);
  let graph = '';
  if (childCollections.length > 0) {
    imports.add('org.springframework.data.jpa.repository.EntityGraph');
    const paths = childCollections.map((name) => JSON.stringify(name)).join(", ");
    graph = `    @EntityGraph(attributePaths = { ${paths} })` + String.fromCharCode(10);
  }

  let methods = '';
  const finder = naturalKeyFinder(model, entity);
  if (finder) {
    imports.add('java.util.Optional');
    for (const param of finder.params) for (const name of param.imports) imports.add(name);
    // La clave natural es la otra lectura de UN agregado: mismo grafo, misma razón.
    methods = `\n\n${graph}    Optional<${entity.name}Jpa> ${lifecycle.liveFinder(entity, finder.store.name)}(${finder.store.signature});`;
  }
  for (const occupant of occupantFinders(model, entity)) {
    imports.add('java.util.Optional');
    for (const param of occupant.params) for (const name of param.imports) imports.add(name);
    methods += `\n\n${graph}    Optional<${entity.name}Jpa> ${lifecycle.liveFinder(entity, occupant.store.name)}(${occupant.store.signature});`;
  }
  for (const unique of uniqueFieldFinders(model, entity)) {
    imports.add('java.util.Optional');
    for (const param of unique.params) for (const name of param.imports) imports.add(name);
    methods += `\n\n${graph}    Optional<${entity.name}Jpa> ${lifecycle.liveFinder(entity, unique.store.name)}(${unique.store.signature});`;
  }
  for (const child of childDeadlineFinders(model, entity)) {
    imports.add('java.util.Optional');
    imports.add('org.springframework.data.jpa.repository.Query');
    imports.add('org.springframework.data.repository.query.Param');
    // Por la colección de la raíz, con el mismo grafo que findById: el handler del plazo lee la hija de la raíz cargada.
    methods += `\n\n${graph}    @Query("select r from ${entity.name}Jpa r join r.${child.relation} c where c.${child.childId} = :${child.param}")
    Optional<${entity.name}Jpa> ${child.name}(@Param("${child.param}") ${child.javaType} ${child.param});`;
  }
  for (const exists of internalUniqueFinders(model, entity)) {
    imports.add('org.springframework.data.jpa.repository.Query');
    imports.add('org.springframework.data.repository.query.Param');
    if (!exists.shadow) for (const name of exists.imports) imports.add(name);
    // Sobre la entidad de la HIJA y no derivado por la colección de la raíz: la clave es única en todas las raíces, así
    // que la vida de la raíz no cuenta (la constraint tampoco la mira).
    methods += `\n\n    @Query("select case when count(c) > 0 then true else false end from ${exists.entity.name}Jpa c where c.${exists.property} = :${exists.param}")
    boolean ${exists.name}(@Param("${exists.param}") ${exists.storeType} ${exists.param});`;
  }
  for (const credential of credentialFinders(model, entity)) {
    imports.add('java.util.Optional');
    // `Containing` sobre una colección: Spring Data lo deriva como «la colección contiene este
    // elemento». Es la consulta que la clave natural no puede hacer.
    methods += `

${graph}    Optional<${entity.name}Jpa> ${lifecycle.liveFinder(entity, credential.name)}(${credential.javaType} ${credential.field.replace(/s$/, '')});`;
  }
  for (const inverse of inverseFindersOf(model, entity.name)) {
    const owner = refIdJava(model, inverse.owner);
    imports.add('java.util.List');
    for (const name of owner.imports) imports.add(name);
    // Derivado sobre la columna de la FK inversa (`<relación>Id`), que es un miembro del espejo.
    methods += `\n\n    List<${entity.name}Jpa> ${lifecycle.liveFinder(entity, inverse.finder)}(${owner.javaType} ${inverse.relation}Id);`;
  }
  const batchFinder = naturalKeyBatchFinder(model, entity);
  if (batchFinder) {
    imports.add('java.util.Collection');
    imports.add('java.util.List');
    for (const name of batchFinder.imports) imports.add(name);
    // Derivado por Spring Data igual que el unitario: el sufijo `In` sobre el último
    // componente de la clave es lo único que cambia.
    methods += `\n\n${graph}    List<${entity.name}Jpa> ${lifecycle.liveFinder(entity, batchFinder.name)}(${batchFinder.signature});`;
  }

  // findById lo hereda de JpaRepository: su grafo hay que declararlo sobrescribiendo la
  // firma, y es la lectura de un agregado más frecuente de todas.
  if (graph) {
    imports.add('java.util.Optional');
    methods += `

${graph}    @Override
    Optional<${entity.name}Jpa> findById(${id.javaType} ${id.name});`;
  }

  // El ciclo de vida del dato (DSL 2.28): la carga y el listado vivos, la carga de la borrada y lo vencido.
  const listed = listsUnscoped(model, entity) && model.services.some((group) => group.entity === entity.name && group.operations.some((op) => op.paginated));
  const lifecycleMethods = [
    ...lifecycle.jpaRepositoryMethods(model, entity, id, graph, finder, listed, imports),
    ...lifecycle.dueQueryMethod(model, entity, imports)
  ];
  if (lifecycleMethods.length > 0) methods += `\n\n${lifecycleMethods.join('\n\n')}`;

  const claimMethods = [
    ...claim.jpaRepositoryMethods(model, entity, imports),
    ...claim.guardJpaRepositoryMethods(model, entity, imports),
    ...reconciliationClaim.jpaRepositoryMethods(model, entity, imports),
    ...paymentSweepClaim.jpaRepositoryMethods(model, entity, imports)
  ];
  if (claimMethods.length > 0) methods += `\n\n${claimMethods.join('\n\n')}`;

  // Los finders de las búsquedas (DSL 2.22) son Specification: el repositorio las ejecuta si las sabe ejecutar. Y
  // también cuando una query de la raíz se queda SIN finder de build (`finderGaps`): la nota manda al agente escribir la
  // búsqueda, y su forma natural es una Specification. Sin esto tenía que cambiar la línea `extends` de este archivo,
  // que es de build (G39, corrida de control notifications-spring del plan de robustez, 2026-12-05).
  const agentSearch = model.services.some((group) => group.entity === entity.name && group.operations.some((op) => op.finderGaps?.length > 0));
  const specifications = entityFinders(model, entity).length > 0 || isScopedRoot(model, entity) || agentSearch;
  if (specifications) imports.add('org.springframework.data.jpa.repository.JpaSpecificationExecutor');
  const body = `public interface ${entity.name}JpaRepository extends JpaRepository<${entity.name}Jpa, ${id.javaType}>${specifications ? `, JpaSpecificationExecutor<${entity.name}Jpa>` : ''} {${methods}\n}`;

  return {
    path: javaPath(model, REPO_PKG, `${entity.name}JpaRepository`),
    content: javaFile(subPackage(model, REPO_PKG), [...imports], body)
  };
}

// Adaptador: implementa el puerto delegando en Spring Data y mapeando
// domain↔JPA de forma explícita (sin reflexión ni mappers externos).
/**
 * El RELEVO de un índice único condicionado sobre una HIJA (`childReliefs` de keel-core, G12 de la corrida payment-dotnet):
 * antes de volcar el agregado sobre la instancia gestionada, cada hija escribe su campo de la condición con un UPDATE JPQL
 * que solo toca la fila si aún la tenía. Va ANTES de `applyToJpa` a propósito: con el contexto de persistencia todavía sin
 * cambios, el flush automático que Hibernate hace antes de una consulta no escribe nada, y el UPDATE deja en la base las que
 * SALEN de la condición antes de que el flush del save escriba las que entran. Sin esto, cambiar el medio preferente de un
 * Wallet muere con la unicidad del diseño en el camino feliz (medido con relief-check, `--sabotage=child-relief`). El
 * UPDATE masivo no toca la instancia gestionada: el flush del save escribe después el mismo valor.
 */
function reliefLines(model, entity, imports) {
  return childReliefs(model, entity)
    .map((relief) => {
      const field = relief.child.fields.find((candidate) => candidate.name === relief.field);
      const { code: inside, imports: needed } = JAVA_PROJECTION.valueLiteral(field, relief.stored, { model });
      for (const imp of needed) imports.add(imp);
      const idGetter = `get${capitalize(entity.idField?.name ?? 'id')}`;
      return `        // ${childReliefNote(relief)}
        if (jpa.${idGetter}() != null) {
            for (var child : entity.get${capitalize(relief.collection)}()) {
                entityManager.createQuery("update ${relief.child.name}Jpa c set c.${relief.field} = :kept where c.${relief.idName} = :id and c.${relief.field} = :inside")
                        .setParameter("kept", child.get${capitalize(relief.field)}())
                        .setParameter("id", child.get${capitalize(relief.idName)}())
                        .setParameter("inside", ${inside})
                        .executeUpdate();
            }
        }
`;
    })
    .join('');
}

function renderAdapter(model, entity, paginated, batchLookup, listed = paginated) {
  const imports = new Set([
    `${subPackage(model, PORT_PKG)}.${entity.name}Repository`,
    `${subPackage(model, JPA_PKG)}.${entity.name}Jpa`,
    'java.util.Optional',
    'java.util.UUID',
    'org.springframework.stereotype.Component'
  ]);

  // Entidades involucradas: la raíz + sus entidades internas (transitivo).
  const involved = collectInternalEntities(model, entity);
  for (const involvedEntity of involved) {
    imports.add(`${subPackage(model, domainSubPackage(involvedEntity))}.${involvedEntity.name}`);
    if (involvedEntity !== entity) imports.add(`${subPackage(model, JPA_PKG)}.${involvedEntity.name}Jpa`);
  }

  const jpaField = `${entity.name[0].toLowerCase()}${entity.name.slice(1)}JpaRepository`;
  const id = rootId(entity);
  for (const name of id.imports) imports.add(name);

  const methods = [
    `    @Override
    public Optional<${entity.name}> findById(${id.javaType} ${id.name}) {
        return ${jpaField}.${lifecycle.liveFinder(entity, 'findById')}(${id.name}).map(this::toDomain);
    }`
  ];
  if (loadsExpecting(model, entity)) methods.push(loadExpectingAdapter(model, entity, id, imports));
  if (batchLookup) {
    imports.add('java.util.Collection');
    imports.add('java.util.List');
    methods.push(`    @Override
    public List<${entity.name}> findAllById(Collection<${id.javaType}> ids) {
        return ${jpaField}.findAllById(ids).stream().map(this::toDomain).toList();
    }`);
  }
  methods.push(...inverseAdapterMethods(model, entity, jpaField, imports, lifecycle.liveFinder(entity, '')));
  const finder = naturalKeyFinder(model, entity);
  if (finder) {
    for (const param of finder.params) for (const name of param.imports) imports.add(name);
    if (finder.store.folds) imports.add(textFoldImport(model));
    methods.push(`    @Override
    public Optional<${entity.name}> ${finder.name}(${finder.signature}) {
        return ${jpaField}.${lifecycle.liveFinder(entity, finder.store.name)}(${finder.store.args}).map(this::toDomain);
    }`);
  }
  for (const occupant of occupantFinders(model, entity)) {
    for (const param of occupant.params) for (const name of param.imports) imports.add(name);
    if (occupant.store.folds) imports.add(textFoldImport(model));
    methods.push(`    @Override
    public Optional<${entity.name}> ${occupant.name}(${occupant.signature}) {
        return ${jpaField}.${lifecycle.liveFinder(entity, occupant.store.name)}(${occupant.store.args}).map(this::toDomain);
    }`);
  }
  for (const unique of uniqueFieldFinders(model, entity)) {
    for (const param of unique.params) for (const name of param.imports) imports.add(name);
    if (unique.store.folds) imports.add(textFoldImport(model));
    methods.push(`    @Override
    public Optional<${entity.name}> ${unique.name}(${unique.signature}) {
        return ${jpaField}.${lifecycle.liveFinder(entity, unique.store.name)}(${unique.store.args}).map(this::toDomain);
    }`);
  }
  for (const page of childPages(model, entity.name)) {
    const child = page.owner.child.name;
    const rootId = `${lowerFirst(entity.name)}Id`;
    for (const name of ['org.springframework.data.domain.Page', 'org.springframework.data.domain.PageImpl', 'org.springframework.data.domain.Pageable', 'org.springframework.data.domain.Sort', 'jakarta.persistence.criteria.CriteriaBuilder', 'jakarta.persistence.criteria.CriteriaQuery', 'jakarta.persistence.criteria.Join', 'jakarta.persistence.criteria.Root', 'java.util.List', `${model.service.basePackage}.domain.entity.${child}`, `${model.service.basePackage}.infrastructure.persistence.entities.${child}Jpa`]) imports.add(name);
    methods.push(`    /**
     * G60: la página de los ${child} de un ${entity.name}, con la Criteria API desde la raíz (la relación es unidireccional:
     * la hija no sabe de su raíz). El orden se aplica sobre la HIJA, el del Pageable más el desempate por id, y el total es
     * una consulta aparte que cuenta solo las suyas.
     */
    @Override
    public Page<${child}> ${page.method}(${entity.idField?.javaType ?? 'UUID'} ${rootId}, Pageable pageable) {
        CriteriaBuilder cb = entityManager.getCriteriaBuilder();
        CriteriaQuery<${child}Jpa> query = cb.createQuery(${child}Jpa.class);
        Root<${entity.name}Jpa> root = query.from(${entity.name}Jpa.class);
        Join<${entity.name}Jpa, ${child}Jpa> child = root.join("${page.owner.relation.name}");
        Sort sort = pageable.getSort().getOrderFor("id") == null ? pageable.getSort().and(Sort.by("id")) : pageable.getSort();
        query.select(child)
                .where(cb.equal(root.get("${entity.idField?.name ?? 'id'}"), ${rootId}))
                .orderBy(sort.stream().map(order -> order.isAscending() ? cb.asc(child.get(order.getProperty())) : cb.desc(child.get(order.getProperty()))).toList());
        List<${child}Jpa> rows = entityManager.createQuery(query)
                .setFirstResult((int) pageable.getOffset())
                .setMaxResults(pageable.getPageSize())
                .getResultList();
        CriteriaQuery<Long> count = cb.createQuery(Long.class);
        Root<${entity.name}Jpa> countRoot = count.from(${entity.name}Jpa.class);
        count.select(cb.count(countRoot.join("${page.owner.relation.name}")))
                .where(cb.equal(countRoot.get("${entity.idField?.name ?? 'id'}"), ${rootId}));
        return new PageImpl<>(rows.stream().map(this::toDomain).toList(), pageable, entityManager.createQuery(count).getSingleResult());
    }`);
  }
  for (const child of childDeadlineFinders(model, entity)) {
    imports.add('java.util.Optional');
    methods.push(`    @Override
    public Optional<${entity.name}> ${child.name}(${child.javaType} ${child.param}) {
        return ${jpaField}.${child.name}(${child.param}).map(this::toDomain);
    }`);
  }
  for (const exists of internalUniqueFinders(model, entity)) {
    for (const name of exists.imports) imports.add(name);
    if (exists.shadow) imports.add(textFoldImport(model));
    methods.push(`    @Override
    public boolean ${exists.name}(${exists.javaType} ${exists.param}) {
        return ${jpaField}.${exists.name}(${exists.storeArg});
    }`);
  }
  for (const credential of credentialFinders(model, entity)) {
    const arg = credential.field.replace(/s$/, '');
    methods.push(`    @Override
    public Optional<${entity.name}> ${credential.name}(${credential.javaType} ${arg}) {
        return ${jpaField}.${lifecycle.liveFinder(entity, credential.name)}(${arg}).map(this::toDomain);
    }`);
  }
  const batchFinder = naturalKeyBatchFinder(model, entity);
  if (batchFinder) {
    imports.add('java.util.Collection');
    imports.add('java.util.List');
    for (const name of batchFinder.imports) imports.add(name);
    methods.push(`    @Override
    public List<${entity.name}> ${batchFinder.name}(${batchFinder.signature}) {
        return ${jpaField}.${lifecycle.liveFinder(entity, batchFinder.name)}(${batchFinder.args}).stream().map(this::toDomain).toList();
    }`);
  }
  if (paginated) {
    imports.add('org.springframework.data.domain.Page');
    imports.add('org.springframework.data.domain.Pageable');
    imports.add('org.springframework.data.domain.PageRequest');
    imports.add('org.springframework.data.domain.Sort');
    if (listed) {
      methods.push(`    @Override
    public Page<${entity.name}> list(Pageable pageable) {
        return ${lifecycle.listCall(entity, jpaField)}.map(this::toDomain);
    }`);
    }
    methods.push(`    /**
     * Añade el id como último criterio de orden si no está ya. Sin desempate, dos
     * páginas consecutivas de la misma consulta pueden repetir una fila y omitir
     * otra: cuando el ORDER BY empata, la base de datos no garantiza un orden
     * estable entre consultas. Se aplica también al orden que pida el cliente,
     * que es justo el caso que un @PageableDefault no cubre.
     */
    private static Pageable withStableOrder(Pageable pageable) {
        Sort sort = pageable.getSort();
        if (sort.getOrderFor("${entity.idField?.name ?? 'id'}") != null) {
            return pageable;
        }
        return PageRequest.of(pageable.getPageNumber(), pageable.getPageSize(), sort.and(TIE_BREAKER));
    }`);
  }
  // Los finders de las búsquedas (DSL 2.22): los filtros del diseño sobre el espejo JPA, y solo esos.
  methods.push(...jpaFinderMethods(model, entity, imports, jpaField));
  // La lectura acotada (DSL 2.27): las cargas y el predicado que los finders acotados suman a su Specification.
  methods.push(...readScopeJpaMethods(model, entity, imports, jpaField));
  const likePattern = likePatternHelper(model, entity);
  if (likePattern) methods.push(likePattern);
  methods.push(...claim.adapterMethods(model, entity, imports, jpaField));
  methods.push(...claim.guardAdapterMethods(model, entity, imports, jpaField));
  methods.push(...reconciliationClaim.adapterMethods(model, entity, imports, jpaField));
  methods.push(...paymentSweepClaim.adapterMethods(model, entity, imports, jpaField));
  methods.push(...conditionalUniqueness.adapterMethods(model, entity, jpaField));
  // Drenaje de eventos de dominio: save() es el único punto por el que pasa
  // todo cambio persistido del agregado, así que aquí se publican los eventos
  // que la raíz acumuló. Va dentro de la transacción: el bridge decide después
  // si se escriben al outbox (misma transacción) o se envían tras el commit.
  const emitsEvents = model.events.some((event) => event.aggregates.includes(entity.name));
  if (emitsEvents) {
    imports.add('org.springframework.context.ApplicationEventPublisher');
  }
  // Se parte de la instancia GESTIONADA cuando el agregado ya existe: guardar un
  // grafo reconstruido a mano es un merge sobre entidades detached, y con @Version
  // eso falla con ObjectOptimisticLockingFailureException aunque no haya
  // concurrencia ninguna. Cargarla también es lo que permite reconciliar las
  // colecciones hijas por identidad en vez de recrearlas (ver applyToJpa).
  // El armado del plazo (DSL 2.26): el estado que la fila tenía ANTES de volcar el agregado dice si ENTRA en el estado.
  // Las hijas con plazo (G46) se leen de la colección de la fila GESTIONADA, antes de volcar el agregado encima.
  const arming = adapterArming(model, entity, imports, entity.lifecycle ? `jpa.get${capitalize(entity.lifecycle.field)}()` : null, (owner) => ({
    expr: `jpa.get${capitalize(owner.relation.name)}()`,
    type: 'var'
  }));
  // Cuando el save abre SU transacción (una operación despachada sin transacción), la fila se acaba de leer fresca y
  // Hibernate compara con ESA versión, no con la que trae el dominio (la aplicación no puede tocar el @Version de una
  // entidad gestionada): una escritura confirmada entre la lectura del handler y este guardado se pisaría sin conflicto.
  // Se compara aquí, como hacen los otros tres generadores (persistence-errors.js). Dentro de una transacción ajena no
  // hace falta: la instancia gestionada es la que se leyó y su UPDATE ya lleva esa versión.
  const versionCheck = entity.usesOptimisticLocking
    ? `        if (ownTransaction) {
            PersistenceErrors.expectVersion(entity.getLockVersion(), jpa.getLockVersion(), ${entity.name}Jpa.class, entity.${id.getter}());
        }
`
    : '';
  const loadManaged = `        ${entity.name}Jpa jpa = entity.${id.getter}() != null
                ? ${jpaField}.findById(entity.${id.getter}()).orElseGet(${entity.name}Jpa::new)
                : new ${entity.name}Jpa();
${arming ? `${arming.before}\n` : ''}${versionCheck}${reliefLines(model, entity, imports)}        applyToJpa(entity, jpa);`;
  // El listener de auditoría escribe @LastModifiedDate/@LastModifiedBy en el FLUSH,
  // no en el save: sobre una instancia gestionada, save() no fuerza flush y el
  // toDomain() de vuelta devolvería los valores anteriores. Solo importa cuando el
  // diseño proyecta esos campos al dominio ('declared'), que es justo cuando pueden
  // acabar en la respuesta de la operación.
  //
  // Lo mismo con la escritura condicional (api.concurrency): @Version sube en el FLUSH, así que sin él el agregado que
  // devuelve save() lleva la versión de ANTES, el ETag de la respuesta va un número por detrás y la siguiente edición
  // encadenada da 412 sin conflicto (T1, CW-4).
  const versioned = loadsExpecting(model, entity);
  const save = entity.projectsManagedAudit || versioned ? 'saveAndFlush' : 'save';
  // Y cada escritura aceptada es una versión NUEVA, también la que no cambia nada: Hibernate no vuelca una entidad sin
  // cambios y su @Version se quedaría quieta, mientras que los otros tres generadores la suben siempre (medido en
  // precondition-check, CW-4). forceNewVersion la sube con la misma comprobación de versión.
  // Con la transacción propia, el flush va DENTRO del save: la violación de una clave y el conflicto de versión saltan
  // aquí, donde se traducen al error del diseño, y no en el commit del proxy, fuera de su alcance. Y el agregado que
  // vuelve lleva la versión nueva, la que exigirá el siguiente save encadenado.
  const write = save === 'saveAndFlush' ? `${jpaField}.saveAndFlush(jpa)` : `(ownTransaction ? ${jpaField}.saveAndFlush(jpa) : ${jpaField}.save(jpa))`;
  const persisted = versioned ? `forceNewVersion(entity, ${write})` : write;
  const saveBody = `${saveGuardLine(entity)}${emitsEvents || arming
    ? `${loadManaged}
        ${entity.name} saved = toDomain(${persisted});
${arming ? `${arming.after}\n` : ''}${emitsEvents ? '        entity.pullDomainEvents().forEach(eventPublisher::publishEvent);\n' : ''}        return saved;`
    : `${loadManaged}
        return toDomain(${persisted});`}`;
  if (versioned) {
    imports.add('jakarta.persistence.EntityManager');
    imports.add('jakarta.persistence.LockModeType');
    imports.add('jakarta.persistence.OptimisticLockException');
    imports.add('org.springframework.orm.ObjectOptimisticLockingFailureException');
    methods.push(`    /**
     * La escritura condicional (api.concurrency) promete que cada escritura aceptada da un ETag nuevo. Si el flush no
     * subió la versión —el agregado no cambió—, se sube aquí comprobando la que se cargó: otra escritura confirmada en
     * medio es el mismo conflicto de concurrencia (409) que el de un flush con cambios.
     */
    private ${entity.name}Jpa forceNewVersion(${entity.name} entity, ${entity.name}Jpa persisted) {
        Number before = entity.getLockVersion();
        Number after = persisted.getLockVersion();
        if (before == null || after == null || before.longValue() != after.longValue()) {
            return persisted;
        }
        try {
            entityManager.lock(persisted, LockModeType.PESSIMISTIC_FORCE_INCREMENT);
        } catch (OptimisticLockException conflict) {
            throw new ObjectOptimisticLockingFailureException(${entity.name}Jpa.class, entity.${id.getter}(), conflict);
        }
        return persisted;
    }`);
  }

  // Las escrituras llevan @Transactional SIEMPRE, no solo cuando drenan eventos: la clase
  // es readOnly y sin la anotación de método una escritura sin transacción ambiente iría
  // contra una transacción de solo lectura. Con transacción ambiente (el caso normal) la
  // propagación por defecto se une a ella y no cambia nada.
  imports.add('org.springframework.transaction.annotation.Transactional');
  // Menos en UN caso, y es el de la copia local de una dependencia `replicated`: ahí el
  // save() se invoca desde la HIDRATACIÓN (onMiss), que ocurre dentro del camino de
  // LECTURA — el query handler ya abrió su transacción como readOnly=true, y unirse a ella
  // es escribir dentro de una transacción física de solo lectura. Es genérico del patrón
  // `replicated`, no de un dominio concreto: donde hay onMiss hay escritura en la lectura.
  const isReplica = Boolean(entity.replicaOf);
  if (isReplica) {
    imports.add('org.springframework.transaction.annotation.Propagation');
  }
  const saveTransaction = isReplica
    ? `    /**
     * Guarda la copia local en su PROPIA transacción.
     *
     * <p>{@code REQUIRES_NEW} no es decoración: a este método se llega también desde la
     * hidratación de la réplica ({@code onMiss}), que corre dentro de una consulta — y esa
     * transacción es {@code readOnly = true}. Unirse a ella con la propagación por defecto
     * sería escribir en una transacción física de solo lectura. Suspenderla y abrir una
     * propia es lo único que hace la escritura posible ahí.
     *
     * <p>Contrapartida deliberada: la copia queda commiteada aunque la lectura que la
     * provocó falle después. Es lo que se quiere — la réplica es un dato cacheado de otro
     * servicio, no parte del resultado de esta consulta.
     */
    @Override
    @Transactional(propagation = Propagation.REQUIRES_NEW)`
    : `    @Override
    @Transactional`;
  // El historial (DSL 2.29): save escribe su entrada en la misma transacción, con lo que había leído de la fila gestionada.
  // Y traduce al error del diseño lo que falla cuando abre su transacción (translatingSave).
  const translated = translatingSave(model, entity, imports);
  const saveMethods = history.recordsHistory(entity)
    ? history.wrapSave(model, entity, { annotations: saveTransaction, signature: `public ${entity.name} save(${entity.name} entity)`, body: translated.body, loadPrevious: `${jpaField}.findById(entity.${id.getter}()).map(this::toDomain)` }, imports)
    : [
        `${saveTransaction}
    public ${entity.name} save(${entity.name} entity) {
${translated.body}
    }`
      ];
  saveMethods.push(translated.store(saveBody));
  methods.push(
    ...saveMethods,
    ...(lifecycle.jpaAdapterMethods(model, entity, id, jpaField, finder, imports) ?? [
      history.recordsHistory(entity)
        ? `    @Override
    @Transactional
    public void deleteById(${id.javaType} ${id.name}) {
        // Una baja deja su entrada (DSL 2.29), solo si había fila.
        if (${jpaField}.existsById(${id.name})) {
            ${jpaField}.deleteById(${id.name});
${history.historyRecordLine(model, entity, 'deleted', id.name, imports, '            ')}        }
    }`
        : `    @Override
    @Transactional
    public void deleteById(${id.javaType} ${id.name}) {
        ${jpaField}.deleteById(${id.name});
    }`
    ]),
    ...history.historyAdapterMethods(model, entity, imports)
  );
  if (deletesLoaded(model, entity)) methods.push(deleteLoadedJpa(entity, id, jpaField, imports));

  // Entidades que alguien construye desde cero al mapear (relación one-to-one
  // interna): solo esas necesitan el atajo `toJpa`. El resto se vuelca sobre una
  // instancia existente con `applyToJpa`, y emitir la fábrica igualmente dejaría un
  // método privado sin usar en cada adaptador.
  const builtFresh = new Set(
    involved.flatMap((involvedEntity) =>
      jpaMembers(model, involvedEntity)
        .filter((member) => member.kind === 'relationOne' && !member.relation?.backReference)
        .map((member) => member.relation.entity)
    )
  );

  const mappers = involved.flatMap((involvedEntity) => [
    renderToDomain(model, involvedEntity, imports),
    renderToJpa(model, involvedEntity, imports, builtFresh.has(involvedEntity.name))
  ]);

  const fields = [];
  if (paginated) {
    // Desempate universal del agregado: el orden declarado en el diseño es por
    // operación (lo aplica el controller), pero esto vale para toda consulta
    // paginada de esta raíz, venga el orden de donde venga.
    fields.push(
      `    private static final Sort TIE_BREAKER = Sort.by(Sort.Order.asc("${entity.idField?.name ?? 'id'}"));\n`
    );
  }
  fields.push(...finderFields(model, entity));
  fields.push(...claim.adapterValueFields(model, entity));
  fields.push(...reconciliationClaim.adapterValueFields(model, entity));
  fields.push(`    private final ${entity.name}JpaRepository ${jpaField};`);
  const ctorParams = [`${entity.name}JpaRepository ${jpaField}`];
  const ctorAssigns = [`        this.${jpaField} = ${jpaField};`];
  // La tienda del reclamo de reconciliación, solo donde hay uno: es la que arbitra qué
  // réplica se lleva cada candidato.
  const claimStore = reconciliationClaim.adapterCollaborator(model, entity);
  if (claimStore) {
    fields.push(`    private final ${claimStore.type} ${claimStore.field};`);
    ctorParams.push(`${claimStore.type} ${claimStore.field}`);
    ctorAssigns.push(`        this.${claimStore.field} = ${claimStore.field};`);
  }
  if (arming) {
    fields.push(...arming.fields);
    ctorParams.push(...arming.params);
    ctorAssigns.push(...arming.assigns);
  }
  // El EntityManager: lo usan la versión forzada de la escritura condicional y el relevo de un índice condicionado de una hija.
  if (versioned || childReliefs(model, entity).length > 0 || childPages(model, entity.name).length > 0) {
    imports.add('jakarta.persistence.EntityManager');
    fields.push('    private final EntityManager entityManager;');
    ctorParams.push('EntityManager entityManager');
    ctorAssigns.push('        this.entityManager = entityManager;');
  }
  const historyStore = history.adapterCollaborator(model, entity, imports);
  if (historyStore) {
    fields.push(historyStore.field);
    ctorParams.push(historyStore.param);
    ctorAssigns.push(historyStore.assign);
  }
  if (emitsEvents) {
    fields.push('    private final ApplicationEventPublisher eventPublisher;');
    ctorParams.push('ApplicationEventPublisher eventPublisher');
    ctorAssigns.push('        this.eventPublisher = eventPublisher;');
  }

  const body = `/**
 * Adaptador del puerto ${entity.name}Repository.
 *
 * <p>El {@code @Transactional(readOnly = true)} de clase hace que este adaptador se baste solo.
 * Casi siempre es un no-op: los caminos normales (REST, listeners) llegan aquí dentro de la
 * transacción que abrió el {@code UseCaseMediator}, y la propagación por defecto se une a ella
 * ignorando el flag. Importa en el único camino que NO trae transacción: el barrido de
 * reconciliación, que se despacha con {@code dispatchWithoutTransaction} justo para poder colocar
 * sus commits. Sin esto, una consulta que devuelva un agregado con colecciones LAZY reventaría
 * ahí con {@code LazyInitializationException}.
 *
 * <p>Por eso mismo, <b>toda escritura lleva su {@code @Transactional} de método</b>: sin él
 * heredaría el {@code readOnly} de la clase. Si añades una consulta de escritura a este
 * adaptador, anótala — el fallo es en caliente y no silencioso, que es lo que se busca.
 */
@Component
@Transactional(readOnly = true)
public class ${entity.name}RepositoryImpl implements ${entity.name}Repository {

${fields.join('\n')}

    public ${entity.name}RepositoryImpl(${ctorParams.join(', ')}) {
${ctorAssigns.join('\n')}
    }

${methods.join('\n\n')}

    // ── Mapeo domain ↔ JPA ───────────────────────────────────────────────────

${mappers.join('\n\n')}
}`;

  return {
    path: javaPath(model, REPO_PKG, `${entity.name}RepositoryImpl`),
    content: javaFile(subPackage(model, REPO_PKG), [...imports], body)
  };
}

// La raíz y sus entidades internas: lectura del diseño, en keel-core/gen (relational.js).
export { collectInternalEntities };

function renderToDomain(model, entity, imports) {
  const args = domainMembers(model, entity).map((member) => {
    if (member.kind === 'field' && member.field.list) {
      // Colección (list): escalar/enum copia directa; VO reconstruido desde su XxxJpa.
      const getter = `jpa.get${capitalize(member.name)}()`;
      if (member.field.kind !== 'composite') return getter;
      const vo = model.valueObjects.find((v) => v.name === member.field.elementJavaType);
      if (!vo || vo.fields.some((sub) => sub.kind === 'composite')) {
        return `${getter}.stream().map(e -> null /* TODO (agente): reconstruir ${member.field.elementJavaType} (value object anidado) */).toList()`;
      }
      imports.add(`${subPackage(model, 'domain.valueobject')}.${vo.name}`);
      const subs = vo.fields.map((sub) => `e.get${capitalize(sub.name)}()`);
      return `${getter}.stream().map(e -> new ${vo.name}(${subs.join(', ')})).toList()`;
    }
    if (member.kind === 'field' && member.field.kind === 'composite') {
      const vo = model.valueObjects.find((v) => v.name === member.field.javaType);
      if (!vo) return `null /* TODO (agente): mapear ${member.field.javaType} */`;
      // Con un value object anidado, la Jpa dejó un TODO en vez de columnas: no hay
      // getters de subcampos que reconstruir aquí; lo completa el agente.
      if (vo.fields.some((sub) => sub.kind === 'composite')) {
        return `null /* TODO (agente): reconstruir ${member.field.javaType} (value object anidado, ver skill keel-spring-database) */`;
      }
      imports.add(`${subPackage(model, 'domain.valueobject')}.${vo.name}`);
      const jpaSubs = vo.fields.map((sub) => `jpa.get${capitalize(member.name)}${capitalize(sub.name)}()`);
      // Un value object OPCIONAL ausente se devuelve como null, no como un objeto con todo a
      // null. La diferencia no es estética: `producto.precio()` devolviendo un Money vacío
      // hace que cualquier `!= null` del dominio mienta, y desde que el constructor compacto
      // exige los campos `required` del tipo, construirlo ahí directamente lanza.
      //
      // La marca de presencia es un campo REQUIRED del propio value object: si el objeto
      // está, ese campo está, porque es su invariante. Sin ninguno no hay marca posible —y
      // tampoco hace falta: un value object sin campos obligatorios tolera los nulls—.
      // La rama documental ya lo hacía (`doc == null ? null : ...`); esta era la que faltaba.
      const marca = vo.fields.find((sub) => sub.required);
      if (member.field.required || !marca) {
        return `new ${vo.name}(${jpaSubs.join(', ')})`;
      }
      const presente = `jpa.get${capitalize(member.name)}${capitalize(marca.name)}()`;
      return `${presente} == null ? null : new ${vo.name}(${jpaSubs.join(', ')})`;
    }
    if (member.kind === 'relationMany') {
      return `jpa.get${capitalize(member.name)}().stream().map(this::toDomain).toList()`;
    }
    if (member.kind === 'relationOne') {
      return `jpa.get${capitalize(member.name)}() != null ? toDomain(jpa.get${capitalize(member.name)}()) : null`;
    }
    return `jpa.get${capitalize(member.name)}()`;
  });

  // Versión de concurrencia optimista: último arg del constructor (solo raíz; si el
  // diseño declara el nombre lockVersion, ya viene entre los args).
  if (entity.usesOptimisticLocking && !entity.declaresLockVersion) args.push('jpa.getLockVersion()');

  return `    private ${entity.name} toDomain(${entity.name}Jpa jpa) {
        return new ${entity.name}(
                ${args.join(',\n                ')});
    }`;
}

function renderToJpa(model, entity, imports, needsFactory = false) {
  const lines = [];
  for (const member of jpaMembers(model, entity)) {
    if (member.kind === 'vo') {
      const getter = `domain.get${capitalize(member.name)}()`;
      for (const sub of member.subs) {
        // Sub compuesto (value object anidado): sin columna aplanada en la Jpa.
        if (sub.subKind === 'composite') {
          lines.push(`        // TODO (agente): mapear ${member.field.javaType}.${sub.voAccessor} (value object anidado).`);
          continue;
        }
        lines.push(`        jpa.set${capitalize(sub.name)}(${getter} != null ? ${getter}.${sub.voAccessor}() : null);`);
      }
      if (member.subs.length === 0) {
        lines.push(`        // TODO (agente): mapear el value object ${member.field.javaType}.`);
      }
    } else if (member.kind === 'elementCollection') {
      imports.add('java.util.ArrayList');
      const getter = `domain.get${capitalize(member.name)}()`;
      if (member.element.kind === 'vo') {
        // VO → su espejo XxxJpa (setters); un VO anidado deja el elemento a medias para el agente.
        imports.add(`${subPackage(model, JPA_PKG)}.${member.element.javaType}`);
        const vo = model.valueObjects.find((v) => v.name === member.field.elementJavaType);
        const nested = !vo || vo.fields.some((sub) => sub.kind === 'composite');
        const jpaType = member.element.javaType;
        const mapping = nested
          ? `${jpaType} e = new ${jpaType}(); /* TODO (agente): copiar campos de ${member.field.elementJavaType} (value object anidado) */ return e;`
          : vo.fields
              .map((sub) => `                    e.set${capitalize(sub.name)}(v.${sub.name}());`)
              .join('\n');
        const lambda = nested
          ? `v -> { ${mapping} }`
          : `v -> {\n                    ${jpaType} e = new ${jpaType}();\n${mapping}\n                    return e;\n                }`;
        // Tipo explícito en ArrayList: el diamante no infiere a través del
        // stream().map(lambda de bloque).toList() encadenado.
        lines.push(
          `        jpa.set${capitalize(member.name)}(new ArrayList<${jpaType}>(${getter}.stream().map(${lambda}).toList()));`
        );
      } else {
        // Escalar/enum: copia directa de la lista.
        lines.push(`        jpa.set${capitalize(member.name)}(new ArrayList<>(${getter}));`);
      }
    } else if (member.kind === 'relationMany') {
      // Lista mutable: Hibernate gestiona la colección.
      imports.add('java.util.ArrayList');
      const inverse = backReferenceTo(model, member.relation.entity, entity.name);
      const childJpa = `${member.relation.entity}Jpa`;
      const getter = `domain.get${capitalize(member.name)}()`;
      const accessor = `jpa.get${capitalize(member.name)}()`;
      imports.add('java.util.List');
      imports.add('java.util.Map');
      imports.add('java.util.HashMap');
      const local = `${member.name}Reconciled`;
      // Reconciliación por identidad sobre la colección GESTIONADA, no un grafo
      // nuevo. Construir hijas con `new` en cada guardado convierte el save() en un
      // merge sobre entidades detached: con @Version, Hibernate ve la versión que
      // trae el grafo recién armado y lanza ObjectOptimisticLockingFailureException
      // (409 CONCURRENT_MODIFICATION) hasta en flujos secuenciales de un solo
      // actor. Se reutiliza la instancia gestionada de cada hija que ya existía y
      // solo son nuevas las que el dominio acaba de añadir; clear()+addAll sobre la
      // colección gestionada deja que orphanRemoval borre las que se fueron.
      lines.push(
        `        Map<UUID, ${childJpa}> ${member.name}Managed = new HashMap<>();`,
        `        for (${childJpa} child : ${accessor}) ${member.name}Managed.put(child.getId(), child);`,
        `        List<${childJpa}> ${local} = new ArrayList<>();`,
        `        for (${member.relation.entity} child : ${getter}) {`,
        `            ${childJpa} childJpa = child.getId() != null ? ${member.name}Managed.get(child.getId()) : null;`,
        `            if (childJpa == null) childJpa = new ${childJpa}();`,
        `            applyToJpa(child, childJpa);`
      );
      if (inverse) {
        // Bidireccional: la hija es dueña de la FK, así que hay que estampar el
        // padre en cada hija. El mapeo de la hija nunca vuelve al padre (sería
        // recursión infinita): el vínculo se cierra aquí, en un solo sentido.
        lines.push(`            childJpa.set${capitalize(inverse)}(jpa);`);
      }
      lines.push(
        `            ${local}.add(childJpa);`,
        '        }',
        `        ${accessor}.clear();`,
        `        ${accessor}.addAll(${local});`
      );
    } else if (member.kind === 'relationOne' && member.relation?.backReference) {
      // La back-reference la estampa el padre al mapear su colección.
      lines.push(`        // ${member.name}: lo estampa ${member.relation.entity}RepositoryImpl al mapear su colección.`);
    } else if (member.kind === 'relationOne') {
      const getter = `domain.get${capitalize(member.name)}()`;
      lines.push(`        jpa.set${capitalize(member.name)}(${getter} != null ? toJpa(${getter}) : null);`);
    } else {
      lines.push(`        jpa.set${capitalize(member.name)}(domain.get${capitalize(member.name)}());`);
      if (member.folded) {
        imports.add(textFoldImport(model));
        lines.push(
          `        jpa.set${capitalize(member.folded.name)}(TextFold.${member.folded.accents ? 'foldCaseAndAccents' : 'foldCase'}(domain.get${capitalize(member.name)}()));`
        );
      }
      if (member.ranked) {
        const value = `domain.get${capitalize(member.name)}()`;
        lines.push(`        jpa.set${capitalize(member.ranked.name)}(${value} != null ? ${value}.ordinal() : null);`);
      }
    }
  }
  // Devuelve la versión al espejo JPA para que Hibernate compruebe la concurrencia
  // optimista al persistir (solo raíz de agregado).
  // (si el diseño declara el nombre lockVersion, el bucle de members ya la copió).
  if (entity.usesOptimisticLocking && !entity.declaresLockVersion) {
    lines.push('        jpa.setLockVersion(domain.getLockVersion());');
  }

  // `applyToJpa` vuelca el dominio sobre una instancia que puede estar GESTIONADA
  // (la que save() cargó, o la hija reutilizada al reconciliar). `toJpa` es solo el
  // atajo para cuando de verdad hace falta una nueva.
  const factory = needsFactory
    ? `    private ${entity.name}Jpa toJpa(${entity.name} domain) {
        ${entity.name}Jpa jpa = new ${entity.name}Jpa();
        applyToJpa(domain, jpa);
        return jpa;
    }

`
    : '';
  return `${factory}    private void applyToJpa(${entity.name} domain, ${entity.name}Jpa jpa) {
${lines.join('\n')}
    }`;
}

/**
 * Los finders por la FK INVERSA que gana el puerto de esta raíz (keel-core/gen/inverse-collections.js): las filas que otra
 * raíz proyecta como su colección (`Cart.products` → `ProductInOrder.cart`), leídas por lote y no una a una.
 */
export function inversePortMethods(model, entity, imports) {
  return inverseFindersOf(model, entity.name).map((inverse) => {
    const owner = refIdJava(model, inverse.owner);
    imports.add('java.util.List');
    for (const name of owner.imports) imports.add(name);
    return `    /**
     * Las raíces cuya relación ${inverse.relation} apunta a ese ${inverse.owner}: la colección que su respuesta lleva y que el
     * agregado ${inverse.owner} no guarda. Una consulta, sea cual sea el número de filas.
     */
    List<${entity.name}> ${inverse.finder}(${owner.javaType} ${inverse.relation}Id);`;
  });
}

/** Su implementación en un adaptador (relacional o documental), delegando en el finder derivado del almacén. */
export function inverseAdapterMethods(model, entity, storeField, imports, liveSuffix = '') {
  return inverseFindersOf(model, entity.name).map((inverse) => {
    const owner = refIdJava(model, inverse.owner);
    imports.add('java.util.List');
    for (const name of owner.imports) imports.add(name);
    return `    @Override
    public List<${entity.name}> ${inverse.finder}(${owner.javaType} ${inverse.relation}Id) {
        return ${storeField}.${inverse.finder}${liveSuffix}(${inverse.relation}Id).stream().map(this::toDomain).toList();
    }`;
  });
}

/**
 * El save que traduce al error del diseño lo que falla cuando ABRE su transacción (persistence-errors.js): `body` es el
 * cuerpo del método público y `store(cuerpo)` el método privado con el guardado de siempre, que recibe `ownTransaction`.
 * Dentro de una transacción ajena no se traduce nada: el fallo llega al commit del mediator y lo traduce el
 * ApiExceptionHandler, como siempre. Lo comparten los dos adaptadores (document-repositories.js).
 */
export function translatingSave(model, entity, imports) {
  imports.add(persistenceErrorsImport(model));
  return {
    body: `        boolean ownTransaction = PersistenceErrors.opensItsTransaction();
        try {
            return store(entity, ownTransaction);
        } catch (RuntimeException failure) {
            throw ownTransaction ? PersistenceErrors.asContractError(failure) : failure;
        }`,
    store: (body) => `    /** El guardado; {@code ownTransaction}: lo abrió el propio save (PersistenceErrors.opensItsTransaction). */
    private ${entity.name} store(${entity.name} entity, boolean ownTransaction) {
${body}
    }`
  };
}
