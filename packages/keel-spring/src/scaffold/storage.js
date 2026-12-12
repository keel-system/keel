// Object storage (capa storage): solo el contrato transversal. Build genera el
// puerto de dominio FileStorage; el adaptador (S3/MinIO u otro) y el bean del
// cliente dependen del proveedor elegido (keel-stack.json) y los escribe el
// agente siguiendo la skill keel-spring-s3, parametrizados
// por storage.yaml por perfil.

import { FRAMEWORK_ERRORS } from '@keel-system/keel-core';
import { FRAMEWORK_RESPONSES as FW } from '@keel-system/keel-core/gen/api-errors';
import { declaredErrorFor, effectiveErrorCode } from '@keel-system/keel-core/gen/declared-errors';
import { restrictsContentTypes } from '@keel-system/keel-core/gen/buckets';
import { MEDIA_TYPE_ALLOWED, MEDIA_TYPE_CASES } from '@keel-system/keel-core/gen/content-signatures';
import { screamingSnake } from '../lib/naming.js';
import { javaFile, javaPath, subPackage } from './render.js';

const DOMAIN_PKG = 'domain.storage';
const INFRA_PKG = 'infrastructure.storage';

export function generate(model) {
  if (!model.layersPresent.storage) return [];
  return [
    renderStoredObject(model),
    renderPort(model),
    renderBucketPolicy(model),
    renderContentSignature(model),
    renderPolicyPort(model),
    renderProperties(model),
    renderPolicyConfig(model),
    ...renderUnsupportedContentType(model),
    ...renderBucketPolicyTest(model)
  ];
}

/**
 * La prueba emitida de la política del bucket (G138, tanda 1 de file-vault): los casos MT-* de keel-core. El tipo declarado
 * se compara y se busca su firma por su tipo base, sin parámetros ni mayúsculas. Solo si algún bucket de subida restringe
 * tipos; la ejecuta `./gradlew test`, la puerta del proyecto.
 */
function renderBucketPolicyTest(model) {
  if (!restrictsContentTypes(model)) return [];
  const bytes = (content) => `new byte[] {${content.map((byte) => (byte > 0x7f ? `(byte) 0x${byte.toString(16).toUpperCase()}` : `0x${byte.toString(16).toUpperCase().padStart(2, '0')}`)).join(', ')}}`;
  const tests = MEDIA_TYPE_CASES.map(
    (c) => `    @Test
    void ${c.id.replace('-', '').toLowerCase()}_${c.admits ? 'admite' : 'rechaza'}() {
        assertEquals(${JSON.stringify(c.base)}, BucketPolicy.baseType(${JSON.stringify(c.declared)}));
        ${c.admits ? 'assertTrue' : 'assertFalse'}(POLICY.allowsContent(${bytes(c.content)}, ${JSON.stringify(c.declared)}));
    }`
  );
  const body = `/**
 * La política del bucket compara el tipo declarado, y busca su firma, por su TIPO BASE: sin parámetros ni mayúsculas
 * (casos MT-* de keel-core, gen/content-signatures.js; G138).
 */
class BucketPolicyTest {

    private static final BucketPolicy POLICY = new BucketPolicy("files", "files", false, null, List.of(${MEDIA_TYPE_ALLOWED.map((type) => JSON.stringify(type)).join(', ')}), 600);

${tests.join('\n\n')}
}`;
  return [
    {
      path: javaPath(model, DOMAIN_PKG, 'BucketPolicyTest', 'test'),
      content: javaFile(
        subPackage(model, DOMAIN_PKG),
        ['java.util.List', 'org.junit.jupiter.api.Test', 'static org.junit.jupiter.api.Assertions.assertEquals', 'static org.junit.jupiter.api.Assertions.assertFalse', 'static org.junit.jupiter.api.Assertions.assertTrue'],
        body
      )
    }
  ];
}

/**
 * El 415 del tipo rechazado (UNSUPPORTED_CONTENT_TYPE, o el que declare el diseño de su familia), ya hecho para el
 * handler: sin él, cada agente lo inventaba (corrida catalog de 2026-11-07: keel-spring respondió 400
 * UNSUPPORTED_CONTENT_TYPE y keel-nest 400 VALIDATION_ERROR para el mismo diseño). Solo si algún bucket de subida declara
 * `allowedContentTypes` y el diseño no trae su propio error: entonces el handler lanza el suyo.
 */
export const UNSUPPORTED_CONTENT_TYPE = 'UnsupportedContentTypeException';

export function unsupportedContentTypeRaise(model) {
  if (!restrictsContentTypes(model)) return null;
  const declared = declaredErrorFor(model, FRAMEWORK_ERRORS.unsupportedContentType);
  return {
    code: effectiveErrorCode(model, FRAMEWORK_ERRORS.unsupportedContentType),
    raise: declared ? `new ${declared.exceptionClass}(...)` : `new ${UNSUPPORTED_CONTENT_TYPE}()`
  };
}

function renderUnsupportedContentType(model) {
  if (!restrictsContentTypes(model) || declaredErrorFor(model, FRAMEWORK_ERRORS.unsupportedContentType)) return [];
  const error = FW.unsupportedContentType;
  const body = `/**
 * El archivo subido no es de ningún tipo que admita su bucket (storage.buckets.<b>.allowedContentTypes): ni el que
 * declara la petición ni el que dice su firma. Lo lanza el handler tras {@code BucketPolicy.allowsContent(...)}.
 */
public class ${UNSUPPORTED_CONTENT_TYPE} extends DomainException {

    public static final String CODE = ${JSON.stringify(FRAMEWORK_ERRORS.unsupportedContentType.code)};
    public static final int STATUS = ${error.status};
    public static final String DEFAULT_MESSAGE = ${JSON.stringify(error.message)};

    public ${UNSUPPORTED_CONTENT_TYPE}() {
        super(DEFAULT_MESSAGE, CODE, STATUS, null);
    }
}`;
  return [{ path: javaPath(model, 'domain.errors', UNSUPPORTED_CONTENT_TYPE), content: javaFile(subPackage(model, 'domain.errors'), [], body) }];
}

// La política que el diseño declara por bucket (tamaño máximo, tipos admitidos,
// visibilidad) la necesita la capa APPLICATION para rechazar una subida con el
// error declarado, y esa capa no puede leer @Value sin romper la frontera
// hexagonal. Sin un tipo que la transporte, el handler acaba con los valores
// escritos a mano: un espejo del artefacto que nadie vuelve a sincronizar cuando
// el diseño cambia. Por eso el value object es de dominio y quien lo puebla desde
// la configuración es un adaptador.
function renderBucketPolicy(model) {
  const body = `/**
 * Política declarada para un bucket en storage.keel.yaml. Value object inmutable:
 * lo entrega {@link StoragePolicies} y lo consulta el caso de uso antes de subir.
 *
 * @param name        nombre lógico del bucket, tal como lo nombra el diseño
 * @param bucket      nombre físico en el proveedor
 * @param publicRead  true si el diseño lo declara \`visibility: public\`
 * @param maxSizeMb   tamaño máximo admitido, o null si el diseño no lo acota
 * @param allowedContentTypes MIME admitidos; vacío significa "sin restricción"
 */
public record BucketPolicy(String name, String bucket, boolean publicRead, Integer maxSizeMb,
        List<String> allowedContentTypes, Integer signedUrlTtlSeconds) {

    public BucketPolicy {
        allowedContentTypes = allowedContentTypes == null ? List.of() : List.copyOf(allowedContentTypes);
    }

    /**
     * ¿El binario es admisible en este bucket? Dos preguntas, y las dos son del contrato:
     * el tipo DECLARADO está entre los admitidos, y el contenido es de verdad de ese tipo.
     *
     * <p><b>Es el método que usa el caso de uso</b>, no {@link #allowsContentType(String)}.
     * El {@code Content-Type} de una subida multipart lo elige el CLIENTE: un ejecutable
     * renombrado a {@code .png} y enviado como {@code image/png} pasa la comprobación del
     * tipo declarado, se guarda y —en un bucket público— se sirve. Ninguna prueba lo nota,
     * porque la subida responde exactamente lo mismo que una correcta; por eso la defensa la
     * emite build y no se deja al criterio de quien escriba el handler.
     *
     * <p>Devuelve el mismo {@code false} en los dos casos a propósito: para el cliente el
     * error es el que el diseño declara para un formato no admitido, y distinguir «el tipo no
     * vale» de «mentiste sobre el tipo» solo le diría a quien prueba con qué renombrar.
     */
    public boolean allowsContent(byte[] content, String declaredContentType) {
        return allowsContentType(declaredContentType)
                && ContentSignature.matches(content, declaredContentType);
    }

    /**
     * ¿El MIME DECLARADO está admitido? Sin tipos declarados no hay restricción que aplicar.
     *
     * <p>Comprobar solo esto es confiar en lo que dice el cliente: usa
     * {@link #allowsContent(byte[], String)} siempre que tengas los bytes delante.
     */
    public boolean allowsContentType(String contentType) {
        return allowedContentTypes.isEmpty()
                || (contentType != null && allowedContentTypes.contains(baseType(contentType)));
    }

    /**
     * El TIPO BASE del MIME declarado: {@code tipo/subtipo}, sin parámetros ni espacios y en minúsculas
     * ({@code Application/PDF; name=a.pdf} es {@code application/pdf}). Es lo que se compara con el bucket y lo que
     * el caso de uso guarda como tipo del archivo. {@code null} si no hay tipo.
     */
    public static String baseType(String declaredContentType) {
        return ContentSignature.baseType(declaredContentType);
    }

    /** ¿El tamaño cabe? Sin límite declarado, siempre. */
    public boolean allowsSize(long sizeBytes) {
        return maxSizeMb == null || sizeBytes <= (long) maxSizeMb * 1024L * 1024L;
    }

    /**
     * Cuánto vale la URL firmada de este bucket, según lo declara el diseño
     * ({@code storage.buckets.<n>.signedUrlTtlSeconds}).
     *
     * <p><b>Es la ventana que usa el adaptador, no una sugerencia.</b> Es contrato con
     * quien recibe el enlace: cuánto tiempo tiene para descargar, y durante cuánto le
     * sirve a quien se lo reenvíe. Elegir aquí otro número al escribir el adaptador
     * devuelve la decisión al código, que es de donde el diseño acaba de sacarla.
     */
    public Duration signedUrlTtl() {
        if (signedUrlTtlSeconds == null) {
            throw new IllegalStateException(
                    "storage.buckets." + name + " no declara signedUrlTtlSeconds: un bucket privado se lee por"
                            + " URL firmada, y esa firma tiene que caducar. Decláralo en el diseño.");
        }
        return Duration.ofSeconds(signedUrlTtlSeconds);
    }
}`;
  return {
    path: javaPath(model, DOMAIN_PKG, 'BucketPolicy'),
    content: javaFile(subPackage(model, DOMAIN_PKG), ['java.time.Duration', 'java.util.List'], body)
  };
}

/**
 * La FIRMA del contenido: los primeros bytes que identifican un formato, para que
 * `allowedContentTypes` compruebe el binario y no la palabra del cliente.
 *
 * Por qué la emite build y no la skill. Un `Content-Type` de multipart es un dato de
 * entrada: lo pone quien sube. La comprobación del tipo declarado deja pasar cualquier
 * binario con la etiqueta correcta, y el resultado es indistinguible de una subida buena
 * —mismo status, mismo cuerpo, misma fila—, así que **ningún escenario la echa de menos**.
 * Es el mismo argumento por el que `mail.js` genera el adaptador SMTP con sus dos defensas
 * dentro (constitution.md § Contenido de origen externo): una defensa que no aparece en el
 * camino de menor resistencia de nadie y cuya ausencia no rompe ninguna prueba no se le pide
 * al agente, se emite.
 *
 * Los formatos con firma conocida se enumeran aquí; **un MIME que no esté en la tabla pasa**,
 * y eso se dice en el javadoc del Java generado: prometer una verificación que no se puede
 * hacer (un SVG o un CSV son texto, no tienen firma) sería peor que no prometer nada.
 */
function renderContentSignature(model) {
  const body = `/**
 * ¿El contenido de un binario se corresponde con el tipo que dice tener?
 *
 * <p>Un {@code Content-Type} de multipart lo elige el cliente, así que por sí solo no
 * distingue una imagen de un ejecutable renombrado. Esta tabla mira los primeros bytes —la
 * firma, o "magic bytes"— de los formatos que se pueden reconocer así.
 *
 * <p><b>Alcance, y es una promesa acotada a propósito:</b> un MIME que no esté en la tabla
 * —texto, SVG, CSV, JSON— <b>se acepta</b>, porque no tiene firma que comprobar. Para esos
 * formatos la única comprobación posible es la del tipo declarado, y decirlo aquí es lo que
 * evita que alguien lea este archivo y dé por verificado lo que no lo está.
 */
public final class ContentSignature {

    /** Un trozo de firma: los bytes esperados a partir de un desplazamiento. */
    private record Magic(int offset, byte[] bytes) {
    }

    /**
     * Firmas por MIME. Cada elemento de la lista exterior es una ALTERNATIVA (un GIF vale
     * con 'GIF87a' o con 'GIF89a'); dentro de una alternativa, todos los trozos tienen que
     * casar (un WebP es 'RIFF' al principio y 'WEBP' en el byte 8).
     */
    private static final Map<String, List<List<Magic>>> SIGNATURES = Map.of(
            "image/jpeg", List.of(List.of(new Magic(0, new byte[] { (byte) 0xFF, (byte) 0xD8, (byte) 0xFF }))),
            "image/png", List.of(List.of(new Magic(0, new byte[] {
                (byte) 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A }))),
            "image/gif", List.of(
                    List.of(new Magic(0, "GIF87a".getBytes(StandardCharsets.US_ASCII))),
                    List.of(new Magic(0, "GIF89a".getBytes(StandardCharsets.US_ASCII)))),
            "image/webp", List.of(List.of(
                    new Magic(0, "RIFF".getBytes(StandardCharsets.US_ASCII)),
                    new Magic(8, "WEBP".getBytes(StandardCharsets.US_ASCII)))),
            "image/bmp", List.of(List.of(new Magic(0, "BM".getBytes(StandardCharsets.US_ASCII)))),
            "image/tiff", List.of(
                    List.of(new Magic(0, new byte[] { 0x49, 0x49, 0x2A, 0x00 })),
                    List.of(new Magic(0, new byte[] { 0x4D, 0x4D, 0x00, 0x2A }))),
            "application/pdf", List.of(List.of(new Magic(0, "%PDF-".getBytes(StandardCharsets.US_ASCII)))));

    private ContentSignature() {
    }

    /** El tipo base de un MIME declarado (RFC 9110 § 8.3.1): sin parámetros ni espacios y en minúsculas. */
    static String baseType(String declaredContentType) {
        if (declaredContentType == null) {
            return null;
        }
        int semicolon = declaredContentType.indexOf(';');
        String type = semicolon < 0 ? declaredContentType : declaredContentType.substring(0, semicolon);
        return type.strip().toLowerCase(Locale.ROOT);
    }

    /**
     * ¿El contenido casa con el tipo declarado? {@code true} también cuando el tipo no tiene
     * firma conocida: lo que no se puede comprobar no se rechaza.
     *
     * <p>Un contenido {@code null} o vacío tampoco se juzga aquí: eso es una subida rota, y
     * su error es el del framework ({@code FILE_UNREADABLE}), no el del formato.
     */
    public static boolean matches(byte[] content, String declaredContentType) {
        if (declaredContentType == null) {
            return true;
        }
        // Por el tipo BASE: con el tipo crudo, un parámetro («; name=x») haría que no encontrara la firma y aceptara
        // cualquier contenido (G138).
        List<List<Magic>> alternatives = SIGNATURES.get(baseType(declaredContentType));
        if (alternatives == null) {
            return true;
        }
        if (content == null || content.length == 0) {
            return true;
        }
        return alternatives.stream().anyMatch(parts -> parts.stream().allMatch(part -> startsWith(content, part)));
    }

    private static boolean startsWith(byte[] content, Magic part) {
        if (content.length < part.offset() + part.bytes().length) {
            return false;
        }
        return Arrays.equals(content, part.offset(), part.offset() + part.bytes().length,
                part.bytes(), 0, part.bytes().length);
    }
}`;
  return {
    path: javaPath(model, DOMAIN_PKG, 'ContentSignature'),
    content: javaFile(subPackage(model, DOMAIN_PKG), [
      'java.nio.charset.StandardCharsets',
      'java.util.Arrays',
      'java.util.List',
      'java.util.Locale',
      'java.util.Map'
    ], body)
  };
}

// Puerto de consulta de políticas. Las constantes evitan que el nombre del bucket
// viaje como literal por la capa de aplicación: si el diseño lo renombra, lo que
// falla es la compilación y no una subida en producción.
function renderPolicyPort(model) {
  const buckets = model.storage?.buckets ?? [];
  const constants = buckets
    .map(
      (bucket) => `    /** Bucket \`${bucket.name}\` declarado en storage.keel.yaml. */
    String ${screamingSnake(bucket.name)} = "${bucket.name}";`
    )
    .join('\n\n');
  const body = `/**
 * Acceso a la política declarada de cada bucket. La implementación vive en
 * infrastructure/storage y la puebla la configuración por perfil; el dominio y la
 * aplicación solo dependen de esta interfaz.
 */
public interface StoragePolicies {

${constants}

    /**
     * Política del bucket, por su nombre lógico del diseño.
     *
     * @throws IllegalStateException si la configuración no lo declara: es un fallo
     *         de despliegue, no una condición de negocio
     */
    BucketPolicy forBucket(String name);
}`;
  return {
    path: javaPath(model, DOMAIN_PKG, 'StoragePolicies'),
    content: javaFile(subPackage(model, DOMAIN_PKG), [], body)
  };
}

// Binding tipado de `storage.buckets.*` (parameters/<perfil>/storage.yaml). Es el
// adaptador del puerto: no depende del proveedor elegido, solo de la config, así
// que lo genera build y no el agente.
function renderProperties(model) {
  const domainPkg = subPackage(model, DOMAIN_PKG);
  // `public-base-url` solo con algún bucket público. Es la base con la que el
  // adaptador compone `publicUrl`, y es la que ve el CONSUMIDOR (CDN, o el host
  // en local): distinta del `endpoint` con el que el servicio habla con el
  // almacén, que en compose es un nombre de red que fuera no resuelve.
  const publicBaseUrl = model.storage?.hasPublicBucket
    ? `String publicBaseUrl, `
    : '';
  const publicBaseUrlDoc = model.storage?.hasPublicBucket
    ? `
 *
 * <p>{@code publicBaseUrl} es la base de las URLs que devuelve {@code publicUrl}
 * del puerto: la que alcanza el consumidor, no el endpoint interno.`
    : '';
  const body = `/**
 * Política de los buckets, leída de \`storage.buckets.*\`. El fragmento por perfil
 * lo genera \`keel-spring build\` desde storage.keel.yaml: esta clase es el único
 * sitio donde esos valores entran al código.${publicBaseUrlDoc}
 */
@ConfigurationProperties("storage")
public record StorageProperties(${publicBaseUrl}Map<String, BucketProperties> buckets) implements StoragePolicies {

    public record BucketProperties(String bucket, String visibility, Integer maxSizeMb,
            List<String> allowedContentTypes, Integer signedUrlTtlSeconds) {
    }

    @Override
    public BucketPolicy forBucket(String name) {
        BucketProperties properties = buckets == null ? null : buckets.get(name);
        if (properties == null) {
            throw new IllegalStateException(
                    "storage.buckets." + name + " no está configurado: revisa parameters/<perfil>/storage.yaml");
        }
        return new BucketPolicy(name, properties.bucket(), "public".equals(properties.visibility()),
                properties.maxSizeMb(), properties.allowedContentTypes(), properties.signedUrlTtlSeconds());
    }
}`;
  return {
    path: javaPath(model, INFRA_PKG, 'StorageProperties'),
    content: javaFile(
      subPackage(model, INFRA_PKG),
      [
        `${domainPkg}.BucketPolicy`,
        `${domainPkg}.StoragePolicies`,
        'java.util.List',
        'java.util.Map',
        'org.springframework.boot.context.properties.ConfigurationProperties'
      ],
      body
    )
  };
}

function renderPolicyConfig(model) {
  const body = `/** Registra {@link StorageProperties} como bean para poder inyectar el puerto. */
@Configuration
@EnableConfigurationProperties(StorageProperties.class)
public class StoragePolicyConfig {
}`;
  return {
    path: javaPath(model, INFRA_PKG, 'StoragePolicyConfig'),
    content: javaFile(
      subPackage(model, INFRA_PKG),
      [
        'org.springframework.boot.context.properties.EnableConfigurationProperties',
        'org.springframework.context.annotation.Configuration'
      ],
      body
    )
  };
}

// Lo que el dominio necesita recordar de un binario subido. Sin esto, un
// agregado que guarda una imagen no tiene qué persistir: la clave la conoce
// solo el adaptador.
function renderStoredObject(model) {
  const body = `/**
 * Descripción de un binario ya almacenado. Value object inmutable: lo devuelve
 * el puerto al subir y es lo que el agregado guarda.
 *
 * @param storageKey clave del objeto en el proveedor; siempre presente y es la
 *                   que identifica el binario para descargarlo o borrarlo
 * @param url        URL resoluble. En un bucket público viene poblada (la misma
 *                   que compone {@code publicUrl}); en uno privado llega null y
 *                   se obtiene al leer, con {@code signedUrl}, porque caduca
 * @param contentType MIME del binario (por ejemplo image/png)
 * @param sizeBytes  tamaño en bytes
 */
public record StoredObject(String storageKey, URI url, String contentType, Long sizeBytes) {
}`;
  return {
    path: javaPath(model, DOMAIN_PKG, 'StoredObject'),
    content: javaFile(subPackage(model, DOMAIN_PKG), ['java.net.URI'], body)
  };
}

// Puerto de salida puro (dominio): sin dependencias de infraestructura.
//
// Dos decisiones que el puerto expresa en su FIRMA, no en un párrafo de la skill:
//
// 1. Cada método toma el `bucket` LÓGICO (el nombre del diseño, el mismo que
//    indexa StoragePolicies.forBucket). Con un solo bucket sobra, pero en cuanto
//    el diseño declara dos el adaptador no puede decidir nada a partir de la key:
//    ni a qué bucket sube ni si una lectura se firma o se compone.
//
// 2. `download`, `publicUrl` y `signedUrl` son CONDICIONALES por visibilidad.
//    Declararlos siempre obliga al agente a implementar un @Override inalcanzable
//    —y a reportar como hueco del diseño el error que le falta, p. ej. el
//    FILE_NOT_FOUND de una descarga que nadie hace—. Peor aún era el caso de la
//    URL: con `signedUrl` incondicional, la única forma de resolver la key de un
//    bucket público era que ese método compusiera la URL pública, semántica
//    invisible en el nombre que el agente no encuentra y suple inventando un
//    método propio. Con `publicUrl` presente si y solo si hay bucket público, lo
//    que necesita está donde lo busca y se llama como lo que hace.
function renderPort(model) {
  const storage = model.storage ?? {};

  const download = storage.readsPrivateBucket
    ? `
    /**
     * Trae el binario: solo existe porque el diseño declara algún bucket
     * visibility: private, cuyo contenido no es de lectura directa y tiene que
     * servirlo el propio servicio.
     */
    byte[] download(String bucket, String key);
`
    : '';

  const publicUrl = storage.hasPublicBucket
    ? `
    /**
     * URL absoluta y estable del objeto, para exponerla en un ResponseDto. Solo
     * existe porque el diseño declara algún bucket visibility: public, cuyo
     * contenido se lee directamente del borde.
     *
     * <p>Se compone desde \`storage.public-base-url\` (la que ve el CONSUMIDOR:
     * el CDN, o localhost en local), nunca desde el endpoint interno con el que
     * el servicio habla con el almacén — esa URL no la resuelve nadie fuera de
     * la red del compose.
     */
    String publicUrl(String bucket, String key);
`
    : '';

  const signedUrl = storage.readsPrivateBucket
    ? `
    /**
     * URL de lectura temporal de un objeto que no es público. Solo existe
     * porque el diseño declara algún bucket visibility: private. Caduca: se
     * pide al leer y no se persiste ni se cachea en una respuesta.
     *
     * <p><b>Cuánto dura no lo elige el adaptador</b>: sale de
     * {@code BucketPolicy#signedUrlTtl()}, que lo lee de lo que declaró el diseño. Es
     * contrato con quien recibe el enlace —cuánto tiene para descargar, y durante cuánto
     * le sirve a quien se lo reenvíe—, así que una constante en el adaptador devolvería
     * esa decisión al código.
     */
    String signedUrl(String bucket, String key);
`
    : '';

  const body = `/**
 * Puerto de almacenamiento de archivos. La implementación (proveedor del
 * stack) vive en infrastructure/storage; la escribe el agente. El dominio
 * solo depende de esta interfaz.
 *
 * <p>El parámetro {@code bucket} es el nombre LÓGICO del diseño (las constantes
 * de {@link StoragePolicies}), no el físico del proveedor: traducirlo es cosa
 * del adaptador.
 */
public interface FileStorage {

    /**
     * Sube el binario y devuelve cómo quedó almacenado, para que el agregado
     * pueda guardar la referencia.
     */
    StoredObject upload(String bucket, String key, byte[] content, String contentType);
${download}${publicUrl}
    void delete(String bucket, String key);
${signedUrl}}`;
  return {
    path: javaPath(model, DOMAIN_PKG, 'FileStorage'),
    content: javaFile(subPackage(model, DOMAIN_PKG), [], body)
  };
}
