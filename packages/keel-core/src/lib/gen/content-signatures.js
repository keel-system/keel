// La FIRMA de un binario por tipo MIME: los primeros bytes que identifican el formato. Con ella, los
// `allowedContentTypes` de un bucket comprueban el contenido y no solo la palabra del cliente —el
// `Content-Type` de una parte multipart lo elige quien sube—.
//
// Es la tabla del `ContentSignature` que emite keel-spring, como DATOS: keel-nest la emite desde aquí y
// un test de paridad exige que la de keel-spring nombre los mismos tipos. Un MIME que no está aquí (texto,
// SVG, CSV, JSON) no tiene firma que comprobar y SE ACEPTA: prometer otra cosa sería peor que no prometer.
//
// Cada tipo tiene una lista de ALTERNATIVAS (un GIF vale con GIF87a o con GIF89a); dentro de una
// alternativa, TODOS los trozos tienen que casar (un WebP es RIFF al principio y WEBP en el byte 8).

const ascii = (text) => [...text].map((char) => char.charCodeAt(0));

export const CONTENT_SIGNATURES = {
  'image/jpeg': [[{ offset: 0, bytes: [0xff, 0xd8, 0xff] }]],
  'image/png': [[{ offset: 0, bytes: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] }]],
  'image/gif': [[{ offset: 0, bytes: ascii('GIF87a') }], [{ offset: 0, bytes: ascii('GIF89a') }]],
  'image/webp': [
    [
      { offset: 0, bytes: ascii('RIFF') },
      { offset: 8, bytes: ascii('WEBP') }
    ]
  ],
  'image/bmp': [[{ offset: 0, bytes: ascii('BM') }]],
  'image/tiff': [[{ offset: 0, bytes: [0x49, 0x49, 0x2a, 0x00] }], [{ offset: 0, bytes: [0x4d, 0x4d, 0x00, 0x2a] }]],
  'application/pdf': [[{ offset: 0, bytes: ascii('%PDF-') }]]
};

/**
 * El TIPO BASE de un MIME declarado (RFC 9110 § 8.3.1): `tipo/subtipo`, sin parámetros ni espacios y en minúsculas.
 * `Application/PDF; name=a.pdf` es `application/pdf`. Es lo que se compara con los `allowedContentTypes` de un bucket, lo
 * que busca la firma y lo que el caso de uso guarda. G138 (tanda 1 de file-vault, 2026-12-11): los cuatro generadores
 * comparaban el tipo en minúsculas pero CON sus parámetros, así que un tipo admitido con un parámetro daba 415; y la firma
 * buscaba el tipo crudo y lo aceptaba sin mirar si no lo encontraba, así que arreglar solo la lista la habría puenteado.
 */
export function mediaTypeBase(declaredContentType) {
  if (declaredContentType == null) return null;
  return String(declaredContentType).split(';')[0].trim().toLowerCase();
}

/** ¿El contenido casa con el tipo declarado? La referencia ejecutable: la misma regla que emiten los cuatro generadores. */
export function contentMatches(content, declaredContentType) {
  if (declaredContentType == null) return true;
  const alternatives = CONTENT_SIGNATURES[mediaTypeBase(declaredContentType)];
  if (!alternatives) return true;
  if (content == null || content.length === 0) return true;
  return alternatives.some((parts) =>
    parts.every((part) => content.length >= part.offset + part.bytes.length && part.bytes.every((byte, i) => content[part.offset + i] === byte))
  );
}

/**
 * ¿Admite el bucket este binario? La referencia de `BucketPolicy.allowsContent` de los cuatro: el tipo BASE en la lista
 * (sin lista, cualquiera) y el contenido con la firma de ese tipo base. Las dos mitades reducen el tipo por su cuenta.
 */
export function bucketAdmits(allowedContentTypes, declaredContentType, content) {
  const base = mediaTypeBase(declaredContentType);
  const allowed = (allowedContentTypes ?? []).map((type) => String(type).toLowerCase());
  return (allowed.length === 0 || (base != null && allowed.includes(base))) && contentMatches(content, declaredContentType);
}

const PDF = [...'%PDF-1.7 prueba'].map((char) => char.charCodeAt(0));
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00];
const TEXT = [...'no soy un pdf'].map((char) => char.charCodeAt(0));

/** Los casos que los cuatro generadores ejecutan contra su `BucketPolicy` emitida (bucket con PDF y PNG). */
export const MEDIA_TYPE_CASES = Object.freeze([
  { id: 'MT-1', declared: 'application/pdf', content: PDF, admits: true, base: 'application/pdf' },
  { id: 'MT-2', declared: 'Application/PDF; name=acta.pdf', content: PDF, admits: true, base: 'application/pdf' },
  { id: 'MT-3', declared: 'application/pdf; name=acta.pdf', content: TEXT, admits: false, base: 'application/pdf' },
  { id: 'MT-4', declared: ' image/png ; charset=binary', content: PNG, admits: true, base: 'image/png' },
  { id: 'MT-5', declared: 'image/png; x=1', content: PDF, admits: false, base: 'image/png' },
  { id: 'MT-6', declared: 'text/plain; charset=utf-8', content: TEXT, admits: false, base: 'text/plain' }
]);
export const MEDIA_TYPE_ALLOWED = Object.freeze(['application/pdf', 'image/png']);

/** Los sabotajes de las redes: la lista con el tipo crudo, y la firma con el tipo crudo (que la puentea). */
export const MEDIA_TYPE_SABOTAGES = Object.freeze({
  'mt-raw-type': { breaks: ['MT-2', 'MT-4'] },
  'mt-raw-signature': { breaks: ['MT-3', 'MT-5'] }
});
