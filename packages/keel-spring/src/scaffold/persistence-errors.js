// La traducción de un fallo de PERSISTENCIA al error que el diseño nombra, y la versión que el agregado leyó contra la
// que tiene la fila: `PersistenceErrors`, en `infrastructure.persistence`.
//
// Hay dos lectores, y por eso es una clase aparte y no un trozo del ApiExceptionHandler:
//
//   · el ApiExceptionHandler, que traduce lo que llega al borde (la violación que salta en el commit del mediator);
//   · el save() de los adaptadores cuando abre él SU transacción, que es el caso de las operaciones que se despachan
//     sin transacción (`dispatchWithoutTransaction`: pagos, una salida HTTP tras confirmar). Ahí el handler llama al
//     puerto, el fallo salta dentro del save y el handler tiene que recibir el error del DISEÑO para decidir (releer
//     al ganador de la carrera de una clave natural, descartar un desenlace que otro ya aplicó). Sin traducir le llegaba
//     un DataIntegrityViolationException de Spring, que la capa de aplicación no puede nombrar; los agentes lo
//     traducían a mano dentro del adaptador (corrida payment-spring, 2026-11-28). keel-nest (`persistence-errors.ts`,
//     `{ translate: asContractError }`), keel-dotnet y keel-go ya lo hacían así: SOLO si el save abre la transacción;
//   · el CommandDispatcherAdapter (`dispatched`), cuando el despacho de otra operación abre la transacción del mediator:
//     el save de dentro va en ella (ajena, no traduce) y el fallo salta en ese commit (corrida payment-spring, 2026-11-30).
//
// La versión (expectVersion): save() parte de la fila GESTIONADA y le volcaba la versión del dominio, pero Hibernate
// prohíbe a la aplicación tocar el @Version de una entidad gestionada y compara con la que él cargó. Dentro de una sola
// transacción da igual (la caché de primer nivel devuelve la instancia que se leyó). Cuando el save abre la suya, la
// fila se acaba de leer fresca y una escritura que se confirmó entre la lectura del handler y el guardado se pisaba sin
// conflicto: dos capturas del mismo cobro escribían las dos. Ahora se compara a mano, como hacen los otros tres.

import { constraintErrors, declaredConcurrencyError, CONCURRENT_MODIFICATION_MESSAGE } from '@keel-system/keel-core/gen/constraint-errors';
import { FRAMEWORK_ERRORS } from '@keel-system/keel-core';
import { javaFile, javaPath, subPackage } from './render.js';
import { escapeJava } from '../lib/type-mapper.js';

export const PERSISTENCE_ERRORS_PKG = 'infrastructure.persistence';
export const PERSISTENCE_ERRORS_CLASS = 'PersistenceErrors';

export function usesPersistenceErrors(model) {
  return Boolean(model.layersPresent?.persistence);
}

export function persistenceErrorsImport(model) {
  return `${subPackage(model, PERSISTENCE_ERRORS_PKG)}.${PERSISTENCE_ERRORS_CLASS}`;
}

export function generate(model) {
  if (!usesPersistenceErrors(model)) return [];
  return [render(model)];
}

/** La excepción del conflicto de versión de cada modelo: la misma que captura el ApiExceptionHandler. */
function optimisticException(model) {
  return model.persistenceKind === 'document'
    ? { simple: 'OptimisticLockingFailureException', fqn: 'org.springframework.dao.OptimisticLockingFailureException' }
    : { simple: 'ObjectOptimisticLockingFailureException', fqn: 'org.springframework.orm.ObjectOptimisticLockingFailureException' };
}

function render(model) {
  const pkg = subPackage(model, PERSISTENCE_ERRORS_PKG);
  const errorsPkg = subPackage(model, 'domain.errors');
  const imports = new Set([
    'org.springframework.dao.DataIntegrityViolationException',
    'org.springframework.transaction.NoTransactionException',
    'org.springframework.transaction.interceptor.TransactionAspectSupport',
    // dispatched(): la excepción de versión de la rama `dao`, padre de la de spring-orm, compila en los dos modelos.
    'org.springframework.dao.OptimisticLockingFailureException',
    'org.springframework.transaction.support.TransactionSynchronizationManager',
    'java.util.function.Supplier',
    `${errorsPkg}.DomainException`
  ]);
  const entries = constraintErrors(model);
  for (const { declared } of entries) if (declared) imports.add(`${errorsPkg}.${declared.exceptionClass}`);
  if (entries.some(({ declared }) => !declared)) imports.add(`${errorsPkg}.ConflictException`);
  if (entries.length > 0) {
    imports.add('java.util.Locale');
    imports.add('java.util.Map');
    imports.add('java.util.function.Supplier');
  }
  const declared = declaredConcurrencyError(model);
  if (declared) imports.add(`${errorsPkg}.${declared.exceptionClass}`);
  else imports.add(`${errorsPkg}.ConflictException`);
  const optimistic = optimisticException(model);
  imports.add(optimistic.fqn);
  // La versión se compara a mano solo en relacional (spring-orm no está en el classpath documental, y allí no hace falta:
  // el documento se construye desde el dominio y Spring Data guarda con la versión que trae).
  const relational = model.persistenceKind !== 'document';
  if (relational) imports.add('org.springframework.orm.ObjectOptimisticLockingFailureException');

  const translateConstraint = entries.length > 0
    ? `        String detail = String.valueOf(exception.getMostSpecificCause().getMessage())
                .concat(" ")
                .concat(String.valueOf(exception.getMessage()))
                .toLowerCase(Locale.ROOT);
        for (Map.Entry<String, Supplier<DomainException>> candidate : CONSTRAINT_TO_ERROR.entrySet()) {
            if (detail.contains(candidate.getKey())) {
                return candidate.getValue().get();
            }
        }
        return null;`
    : `        // El esquema no tiene ninguna constraint con nombre que el diseño traduzca.
        return null;`;

  const concurrency = declared
    ? `        if (error instanceof ${optimistic.simple}) {
            // El diseño declara '${declared.code}' para este conflicto: el mismo que da el ApiExceptionHandler.
            return new ${declared.exceptionClass}("${CONCURRENT_MODIFICATION_MESSAGE}");
        }`
    : `        if (error instanceof ${optimistic.simple}) {
            // El diseño no declara un error para este conflicto: el code CANÓNICO (docs/framework-errors.md), el mismo
            // 409 que da el ApiExceptionHandler. Traducido, porque quien lo recibe está en application, que no puede
            // nombrar las excepciones de Spring: sin esto, el rescate de un barrido no podía distinguir la carrera
            // de cualquier otro fallo (G69).
            return new ConflictException("${CONCURRENT_MODIFICATION_MESSAGE}", "${FRAMEWORK_ERRORS.concurrency.code}", 409, null);
        }`;

  const body = `/**
 * Los fallos de persistencia traducidos al error del diseño, y la comprobación de la versión que el agregado leyó.
 *
 * <p>Los usan el ApiExceptionHandler y el save() de los adaptadores cuando ABRE su transacción (una operación
 * despachada sin transacción): entonces el fallo salta dentro del puerto y el handler tiene que recibir el error que el
 * diseño nombra, no el de Spring. Dentro de una transacción ajena el save no traduce nada: el fallo llega al commit
 * del mediator y lo traduce el ApiExceptionHandler, como siempre.
 */
public final class ${PERSISTENCE_ERRORS_CLASS} {
${entries.length > 0 ? constraintMapConstant(entries) + '\n' : ''}
    private ${PERSISTENCE_ERRORS_CLASS}() {
    }

    /**
     * El error del diseño de una violación de integridad, o null si no es de ninguna constraint conocida. Se mira la
     * causa más específica porque es la que trae el texto del motor (y el nombre de la constraint); el mensaje de
     * Spring solo lo envuelve.
     */
    public static DomainException translateConstraint(DataIntegrityViolationException exception) {
${translateConstraint}
    }

    /**
     * El error del contrato de un fallo de persistencia, o el MISMO fallo si el diseño no tiene nombre para él: una
     * constraint conocida → su error; el conflicto de versión → el error de concurrencia que el diseño declare.
     */
    public static RuntimeException asContractError(RuntimeException error) {
        if (error instanceof DataIntegrityViolationException integrity) {
            DomainException translated = translateConstraint(integrity);
            return translated != null ? translated : error;
        }
${concurrency}
        return error;
    }

    /**
     * ¿Abrió la transacción el propio save? Sí si el @Transactional del método la creó (no había una ambiente), y también
     * si no hay ninguna: entonces cada escritura es la suya. Con una transacción AJENA, no: su commit es del llamante.
     */
    public static boolean opensItsTransaction() {
        try {
            return TransactionAspectSupport.currentTransactionStatus().isNewTransaction();
        } catch (NoTransactionException none) {
            return true;
        }
    }

    /**
     * Un despacho de OTRO caso de uso (CommandDispatcherAdapter). Sin transacción ambiente la abre y la confirma el
     * mediator, y el save de dentro va en ella (ajena para él: no traduce); el conflicto de versión o de clave salta en
     * ese commit, y quien despacha está en application, que no puede nombrar Spring. Aquí se traduce al error del
     * diseño, igual que en el save que abre su transacción. Con una transacción ambiente no se toca: el fallo es del
     * commit del llamante y lo traduce quien la confirme.
     */
    public static <T> T dispatched(Supplier<T> call) {
        if (TransactionSynchronizationManager.isActualTransactionActive()) {
            return call.get();
        }
        try {
            return call.get();
        } catch (OptimisticLockingFailureException | DataIntegrityViolationException failure) {
            throw asContractError(failure);
        }
    }
${relational ? `
    /**
     * La versión que el agregado LEYÓ contra la que tiene la fila que el save acaba de cargar. Hibernate compara con la
     * que él cargó, no con la que se le asigna (la aplicación no puede tocar el @Version de una entidad gestionada),
     * así que, cuando el save abre su transacción, una escritura confirmada entre la lectura del handler y este
     * guardado solo se ve aquí. Sin versión en alguno de los dos lados (un agregado nuevo, una fila que no existía) no
     * hay nada que comparar.
     */
    public static void expectVersion(Number read, Number stored, Class<?> entity, Object id) {
        if (read != null && stored != null && read.longValue() != stored.longValue()) {
            throw new ObjectOptimisticLockingFailureException(entity, id);
        }
    }
` : ''}}
`;
  return { path: javaPath(model, PERSISTENCE_ERRORS_PKG, PERSISTENCE_ERRORS_CLASS), content: javaFile(pkg, imports, body) };
}


export function constraintMapConstant(constraints) {
  const entries = constraints
    .map(({ constraint, entity, fields, declared, raceOnly, conditional, when, reference, named, message: text, code }) => {
      const label = fields.join(', ');
      const message = escapeJava(text);
      if (reference) {
        return `            // Referencia entre AGREGADOS (${reference.table}.${reference.column} → ${reference.refTable}):
            // la FK existe solo en el baseline de migraciones (una asociación navegable entre
            // raíces rompería la frontera del agregado), y la cierra en el borrado del padre.
            // El sentido inverso —alta contra un padre recién borrado— llega a esta MISMA
            // constraint y su error honesto sería otro; lo impide aguas arriba el bloqueo
            // compartido del handler, así que aquí se traduce el desenlace que sí es de negocio.
            Map.entry("${constraint}", () -> new ${declared.exceptionClass}(
                    "${message}"))`;
      }
      const condition = conditional ? `${when.field} = ${JSON.stringify(when.equals)}` : null;
      const why = named
        ? `            // Unicidad de ${entity}.${label}${condition ? ` (${condition})` : ''} → el error que el diseño NOMBRA para ella
            // (naturalKeyError / indexes[].error). No se deduce: lo dijo el diseño.`
        : conditional
        ? `            // Unicidad CONDICIONADA de ${entity}.${label} (${condition}): «como mucho uno en ese
            // estado», no «ya existe». ${raceOnly ? `El diseño no la nombra (keel validate: CHK-PERSIST-CONDITIONAL-UNIQUE-CODE):
            // la regla del caso de uso resuelve el caso normal, así que chocar aquí es una carrera.` : 'Es el error que el diseño declara para ella.'}`
        : raceOnly === 'collection'
        ? `            // Unicidad de ${entity}.${label} ACOTADA A LA COLECCIÓN de su raíz: el índice
            // incluye la relación al padre, así que "único" es "único dentro de ese padre". El
            // padre es implícito en la petición y el resto lo reparte el servicio entre toda la
            // colección, así que romperlo no es "ya existe uno así" —pedir esa posición es
            // legal— sino el estado intermedio del reparto o una carrera. El diseño no la
            // nombra (keel validate: CHK-PERSIST-CHILD-UNIQUE-CODE).`
        : raceOnly
        ? `            // ${entity}.${label} incluye un campo calculado por el servicio, y el agregado
            // lleva bloqueo optimista: nadie PIDIÓ este valor, así que romper la constraint
            // solo puede ser una carrera. Por eso es conflicto de concurrencia y no un "ya
            // existe": el cliente no mandó nada que pueda corregir, lo que toca es reintentar.`
        : `            // Unicidad de ${entity}.${label} → el error que el diseño declara para ella.`;
      if (declared) {
        return `${why}
            Map.entry("${constraint}", () -> new ${declared.exceptionClass}(
                    "${message}"))`;
      }
      if (raceOnly) {
        return `${why}
            Map.entry("${constraint}", () -> new ConflictException(
                    "${message}", "${code}", 409, null))`;
      }
      return `            // Unicidad de ${entity}.${label}: el diseño no nombra un error para ella, así
            // que sale con el code CANÓNICO de la familia uniqueness (docs/framework-errors.md).
            // No es una invención del scaffolding ni un hueco que reportar: es el contrato de
            // este mecanismo cuando el diseño no declara uno propio. Para cambiarlo, decláralo
            // en los errors de la operación que escribe, con 409 y un code de su familia.
            Map.entry("${constraint}", () -> new ConflictException(
                    "${message}", "${code}", 409, null))`;
    })
    .join(',\n');

  return `
    /**
     * Nombre de constraint única → error de negocio que representa violarla.
     * La clave está en minúsculas: el nombre llega con la caja que le dé el
     * dialecto y se compara normalizado.
     */
    private static final Map<String, Supplier<DomainException>> CONSTRAINT_TO_ERROR = Map.ofEntries(
${entries});`;
}

