// El mongod embebido de flapdoodle, precargado en el sandbox de una corrida de keel-spring con diseño documental.
//
// El perfil `test` documental de keel-spring arranca el mongod de flapdoodle, que la primera vez descarga su binario de
// fastdl.mongodb.org. El proxy de salida de los sandboxes corta ese host (403), así que `./gradlew test` (contextLoads)
// salía en rojo y el agente de calidad cerraba en KO con el servidor bien (control de mailer-guard-mongo, 2026-12-10).
// Aquí el archivo se descarga UNA vez en el host, se verifica contra el sha256 que publica MongoDB, se sube y
// provision-sandbox.sh lo deja donde flapdoodle lo busca.
//
// La ruta de la caché la deriva flapdoodle de la URL (medido en el XML de la prueba que falló):
//   ~/.embedmongo/archives/<servidor con - por lo que no es alfanumérico>/<md5 del servidor>/
//     <ruta sin / y con - por lo que no es alfanumérico>/<sha256 de la ruta>/archive.tgz

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { EMBEDDED_MONGO_VERSION } from '../../../packages/keel-spring/src/lib/assets.js';

// DOS distribuciones, medidas el 2026-12-10. El sandbox es Debian 13, que flapdoodle 4.33 no conoce: pide el binario de
// Debian 11 (`SANDBOX_MONGO_DISTRO`, de ahí la ruta de su caché), y ese binario enlaza OpenSSL 1.1, que Debian 13 no
// trae («libcrypto.so.1.1: cannot open shared object file»). El de Debian 12 enlaza OpenSSL 3 y arranca (contextLoads en
// verde), así que se coloca ESE archivo en la ruta que pide flapdoodle (`SANDBOX_MONGO_BINARY_DISTRO`): flapdoodle no
// comprueba el contenido del archivo de su caché. Si cambia la imagen del sandbox, la URL pedida está en el XML de
// <App>Tests.
export const SANDBOX_MONGO_DISTRO = 'debian11';
export const SANDBOX_MONGO_BINARY_DISTRO = 'debian12';
const SERVER = 'https://fastdl.mongodb.org';

const md5 = (text) => crypto.createHash('md5').update(text).digest('hex');
const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');
const slug = (text) => text.replace(/\//g, '').replace(/[^A-Za-z0-9]/g, '-');

const urlPathOf = (version, distro) => `/linux/mongodb-linux-x86_64-${distro}-${version}.tgz`;

/**
 * El archivo que se descarga (`url`, del binario que arranca en el sandbox) y la ruta relativa dentro de ~/.embedmongo
 * donde flapdoodle busca el que pide (`relativePath`, calculada como la calcula flapdoodle).
 */
export function embeddedMongoArchive(version = EMBEDDED_MONGO_VERSION, distro = SANDBOX_MONGO_DISTRO, binaryDistro = SANDBOX_MONGO_BINARY_DISTRO) {
  const requested = urlPathOf(version, distro);
  const binary = urlPathOf(version, binaryDistro);
  return {
    url: `${SERVER}${binary}`,
    fileName: path.posix.basename(binary),
    relativePath: ['archives', slug(SERVER.replace('://', '-')), md5(SERVER), slug(requested), sha256(requested), 'archive.tgz'].join('/'),
  };
}

/** ¿La corrida necesita el mongod embebido? Solo keel-spring, y solo con un diseño documental. */
export function needsEmbeddedMongo(designDir, service, tech) {
  if (tech !== 'spring') return false;
  const file = path.join(designDir, 'specs', service, 'persistence.keel.yaml');
  if (!fs.existsSync(file)) return false;
  return parseYaml(fs.readFileSync(file, 'utf8'))?.default?.model === 'document';
}

export const EMBEDDED_MONGO_CACHE = process.platform === 'win32' ? 'D:\\caches\\embedmongo' : path.join(os.homedir(), '.cache', 'keel-embedmongo');

/** Descarga el archivo al caché del host si no está, verificado contra el .sha256 publicado; devuelve su ruta local. */
export async function ensureEmbeddedMongoArchive(archive = embeddedMongoArchive(), cacheDir = EMBEDDED_MONGO_CACHE) {
  const local = path.join(cacheDir, archive.fileName);
  if (fs.existsSync(local)) return local;
  fs.mkdirSync(cacheDir, { recursive: true });
  const expected = (await (await fetch(`${archive.url}.sha256`)).text()).trim().split(/\s+/)[0];
  const response = await fetch(archive.url);
  if (!response.ok) throw new Error(`no se pudo descargar ${archive.url}: ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  const actual = sha256(bytes);
  if (actual !== expected) throw new Error(`${archive.fileName}: sha256 ${actual}, MongoDB publica ${expected}`);
  fs.writeFileSync(`${local}.part`, bytes);
  fs.renameSync(`${local}.part`, local);
  return local;
}
