// Nombre físico de los buckets declarados en storage.keel.yaml.
//
// Fuente única para las tres partes que tienen que coincidir o la subida acaba
// en un bucket que nadie creó: la configuración de storage por perfil, el
// sidecar `minio-init` del compose y la comprobación de `infra/validate-infra.sh`. Y entre
// generadores: el servicio de keel-spring y el de keel-nest del mismo diseño usan el mismo bucket.
//
// El diseño nombra los buckets en camelCase (`productImages`) porque son
// identificadores del DSL; S3 exige nombres DNS (minúsculas, guiones), así que
// el nombre físico es su kebab-case, prefijado por el servicio para que dos
// servicios del mismo entorno no colisionen en un bucket llamado "images".

import { kebabCase, screamingSnake } from './naming.js';

export function physicalBucketName(model, bucket) {
  return `${model.service.artifactId}-${kebabCase(bucket.name)}`;
}

/** Buckets declarados con su nombre físico y su visibilidad. Vacío sin capa storage. */
export function declaredBuckets(model) {
  return (model.storage?.buckets ?? []).map((bucket) => ({
    ...bucket,
    physicalName: physicalBucketName(model, bucket)
  }));
}

// ¿El bucket lógico que nombra un campo `file` es de lectura pública? Es lo que
// decide qué expone el DTO de salida: la URL absoluta (público) o la key
// (privado, cuya lectura la sirve una operación del diseño). Un nombre que no
// está declarado es falso, no una excepción: crossrefs ya lo rechaza antes de
// llegar aquí, y en modo --wip el build tiene que seguir produciendo algo.
export function isPublicBucket(model, name) {
  if (!name) return false;
  return (model.storage?.buckets ?? []).some((bucket) => bucket.name === name && bucket.visibility === 'public');
}

/** Los nombres de la política y de sus métodos en la nota de la subida: los de keel-spring y keel-nest. */
export const UPLOAD_NOTE_NAMES = {
  policies: 'storagePolicies',
  forBucket: 'forBucket',
  constant: (name) => screamingSnake(name),
  allowsSize: 'allowsSize',
  allowsContent: 'allowsContent',
  /** El tipo base del MIME declarado (G138): lo que se guarda como tipo del archivo. */
  baseType: 'BucketPolicy.baseType',
  /** Cómo se nombra el bucket en la llamada: la constante de StoragePolicies (en Go, una constante del paquete domain). */
  bucketRef: (constant) => `StoragePolicies.${constant}`
};

/**
 * ¿Rechaza el servicio algún tipo de archivo? Sí si alguna operación sube a un bucket que declara
 * `allowedContentTypes`. Es lo que enciende el 415 de `UNSUPPORTED_CONTENT_TYPE` en los cuatro generadores: la
 * excepción (o el centinela) que lanza el handler, su nota y el contrato formal.
 */
export function restrictsContentTypes(model) {
  const buckets = new Map((model.storage?.buckets ?? []).map((bucket) => [bucket.name, bucket]));
  return (model.services ?? [])
    .flatMap((service) => service.operations ?? [])
    .some((operation) =>
      (operation.bodyFields ?? []).some((field) => field.kind === 'fileUpload' && (buckets.get(field.bucket)?.allowedContentTypes ?? []).length > 0)
    );
}

/**
 * La nota del handler de una operación con SUBIDA: qué comprueba el caso de uso antes de subir, y en qué orden.
 *
 * El lector multipart de los dos generadores corta al DOBLE del mayor `maxSizeMb` del servicio: protege al proceso,
 * no es el límite de negocio. El del bucket lo comprueba el handler con `BucketPolicy.allowsSize`, y eso no lo decía
 * ninguna nota: el agente de keel-spring lo sacó de su skill de S3 y el de keel-nest no (corrida catalog de
 * keel-nest, 2026-10-11: FL-IMG-001-F, un ciclo), con una regla del diseño que dice «el tamaño se rechaza al leer la
 * petición». Neutral: la escriben igual los tres generadores, cada uno con los nombres de su lenguaje.
 *
 * @param {object} model modelo del servicio
 * @param {object} operation la operación
 * @param {{ sizeCode: string, contentCode?: string, contentError?: string, names?: object }} codes el `code` del 413 que
 *   resuelve el generador (declarado o canónico), el del 415 del tipo rechazado (`contentCode`) y cómo se lanza en su
 *   lenguaje (`contentError`, la excepción o el centinela que emite)
 *   y, si hace falta, cómo se llaman la política y sus métodos en su lenguaje (por defecto `UPLOAD_NOTE_NAMES`, los de
 *   keel-spring y keel-nest; keel-dotnet pasa los de C#)
 * @returns {string[]} una nota por campo de subida
 */
export function uploadNotes(model, operation, { sizeCode, sizeError = '', contentCode = '', contentError = '', names = UPLOAD_NOTE_NAMES }) {
  const notes = [];
  for (const field of operation.bodyFields ?? []) {
    if (field.kind !== 'fileUpload' || !field.bucket) continue;
    const bucket = (model.storage?.buckets ?? []).find((candidate) => candidate.name === field.bucket);
    if (!bucket) continue;
    const size = bucket.maxSizeMb != null ? `${bucket.maxSizeMb} MB` : null;
    const types = (bucket.allowedContentTypes ?? []).join(', ');
    notes.push(
      `Subida ${field.name} (bucket ${bucket.name}): la política es ${names.policies}.${names.forBucket}(${(names.bucketRef ?? UPLOAD_NOTE_NAMES.bucketRef)(names.constant(bucket.name))}). ` +
        (size
          ? `El lector multipart solo corta al doble del mayor maxSizeMb del servicio: el límite de este bucket (${size}) ` +
            `lo compruebas TÚ, lo primero, con ${names.allowsSize}(tamaño) → ${sizeCode} (413) si no cabe${sizeError ? `, con ${sizeError}` : ''}. `
          : 'El bucket no declara tamaño máximo. ') +
        (types
          ? `Después ${names.allowsContent}(bytes, tipo declarado) —el tipo (${types}) y la firma del contenido—; nunca solo el tipo declarado` +
            (contentCode ? ` → ${contentCode} (415) si no lo admite${contentError ? `, con ${contentError}` : ''}. ` : '. ') +
            `Compara por el TIPO BASE (sin parámetros ni mayúsculas: \`Application/PDF; name=a.pdf\` es application/pdf); si guardas el tipo, guarda ese: ${names.baseType ?? UPLOAD_NOTE_NAMES.baseType}(tipo declarado). `
          : '') +
        'Y la subida al almacenamiento, al final: lo que se rechaza antes no deja un objeto huérfano.'
    );
  }
  return notes;
}
