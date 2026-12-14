// Las métricas de una corrida, y de la serie de corridas (R8 de recomendaciones-diseno.md).
//
// Hasta aquí una corrida se medía a mano: «413 registrados, 0 adoptados, 53 reescritos, 0 borrados»
// salía de comparar `keel-generated.json` con el árbol, y la comparación entre corridas la hacía
// quien las leyera. Sin número no hay serie, y sin serie no se puede afirmar lo único que justifica
// la fase de diseño: que un diseño cerrado le deja MENOS decisiones al agente.
//
// Dos preguntas, y ninguna necesita el generador:
//   · la HUELLA del agente sobre un proyecto terminado: de lo que escribió build, qué reescribió
//     y qué borró. Lo que el agente añadió de cero no cuenta: es su trabajo, no una corrección;
//   · la SERIE: una fila por corrida registrada en docs/corridas/, con su huella, sus huecos, si
//     el diseño estaba listo y si se generó con --accept-unready, más los designGap que se
//     repiten entre corridas (la regla de «candidato obligatorio a id», mecanizada).

import fs from 'node:fs';
import path from 'node:path';
import { digestOf, digestOfProjectFile, loadFixtures, loadService, viewOf } from '@keel-system/keel-core';
import { MANIFEST_FILE } from './generated-manifest.js';
import { AGENT_HOLE, COMMON_EXTENSIBLE, extensibleRule, readGeneratorGapsFile } from '@keel-system/keel-core/gen/footprint-gate';

/**
 * Las vistas por ruta del generador que firma un manifiesto (`keel-go@0.1.0`), o null si no
 * declara ninguna. Se cargan por convención —`src/lib/digest-views.js` del paquete, que exporta
 * `DIGEST_VIEWS`— y bajo demanda: la huella mide proyectos de los cuatro generadores sin que este
 * paquete dependa de ninguno. Sin el módulo, las huellas son de los bytes tal cual.
 */
export async function loadDigestViews(generatorSignature) {
  const name = /^(keel-[a-z]+)@/.exec(generatorSignature ?? '')?.[1];
  if (!name) return null;
  try {
    const module = await import(`@keel-system/${name}/src/lib/digest-views.js`);
    return module.DIGEST_VIEWS ?? null;
  } catch (error) {
    if (error?.code === 'ERR_MODULE_NOT_FOUND') return null;
    throw error;
  }
}

/**
 * La huella del agente sobre un proyecto generado: de lo que `build` registró en su manifiesto,
 * qué sigue igual, qué se reescribió y qué se borró.
 *
 * `rewritten` y `deleted` excluyen lo adoptado: de una ruta adoptada no se sabe quién la escribió,
 * así que no se le puede atribuir al agente ni un cambio ni un borrado.
 *
 * `views` son las vistas por ruta del generador que firmó el manifiesto (`loadDigestViews`): el
 * manifiesto registra la huella de esas rutas sobre su vista, y aquí se compara igual.
 */
export function footprint(projectDir, { views = null } = {}) {
  const manifestPath = path.join(projectDir, MANIFEST_FILE);
  if (!fs.existsSync(manifestPath)) throw new Error(`no hay ${MANIFEST_FILE} en ${projectDir}`);
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const adopted = new Set(manifest.adopted ?? []);
  const rewritten = [];
  const deleted = [];
  let intact = 0;
  for (const [relative, digest] of Object.entries(manifest.files ?? {})) {
    if (adopted.has(relative)) continue;
    const target = path.join(projectDir, relative);
    if (!fs.existsSync(target)) deleted.push(relative);
    else if (digestOfProjectFile(projectDir, relative, views) !== digest) rewritten.push(relative);
    else intact += 1;
  }
  rewritten.sort();
  deleted.sort();
  return {
    generator: manifest.generator ?? null,
    design: manifest.design ?? null,
    registered: Object.keys(manifest.files ?? {}).length,
    adopted: adopted.size,
    intact,
    rewritten,
    deleted,
    pendingMerge: Object.keys(manifest.pendingMerge ?? {}).sort()
  };
}

/** La huella con las vistas del generador que firmó el manifiesto: lo que imprime el script. */
export async function footprintOf(projectDir) {
  const manifestPath = path.join(projectDir, MANIFEST_FILE);
  const generator = fs.existsSync(manifestPath) ? JSON.parse(fs.readFileSync(manifestPath, 'utf8')).generator : null;
  return footprint(projectDir, { views: await loadDigestViews(generator) });
}

/**
 * El `planService` y lo que declara AMPLIABLE el generador que firma un manifiesto, cargados como las vistas: por
 * convención (`src/scaffold/index.js` y `src/lib/agent-extensible.js` del paquete) y bajo demanda. null si no está.
 */
export async function loadGenerator(generatorSignature) {
  const name = /^(keel-[a-z]+)@/.exec(generatorSignature ?? '')?.[1];
  if (!name) return null;
  try {
    const { planService } = await import(`@keel-system/${name}/src/scaffold/index.js`);
    const { AGENT_EXTENSIBLE } = await import(`@keel-system/${name}/src/lib/agent-extensible.js`);
    return { planService, extensible: AGENT_EXTENSIBLE ?? [] };
  } catch (error) {
    if (error?.code === 'ERR_MODULE_NOT_FOUND') return null;
    throw error;
  }
}

/** Los grupos de la auditoría, en el orden en que se leen; los dos primeros son rojos. */
export const AUDIT_GROUPS = ['sealed', 'reshaped', 'extended', 'withHoles', 'unjudged'];

/**
 * La AUDITORÍA de la huella: de cada archivo de build que el agente reescribió o borró, qué le dejó build. Es la
 * lectura que hasta aquí se hacía a mano regenerando el proyecto con `planService` (D:\keel-eval\regen-*.mjs), y
 * juzga con las MISMAS reglas que la puerta del proyecto (`infra/check-footprint.sh`, keel-core/gen/footprint-gate.js)
 * más lo que la puerta no puede ver sin la versión de build:
 *
 *   · `sealed`    — build lo dejó completo y no es ampliable: ROJO salvo que esté en generator-gaps.yaml
 *                   (`declared`). Es lo que tapó G34: un módulo de build editado y contado como «decisión»;
 *   · `reshaped`  — ampliable, pero el agente CAMBIÓ líneas de build en vez de solo añadir: ROJO;
 *   · `extended`  — ampliable y solo con líneas añadidas (los imports no cuentan), y a nivel de MIEMBRO: un método nuevo en
 *                   el puerto o en el adaptador, no una línea dentro de un método de build (G54, corrida
 *                   room-bookings-dotnet: un arreglo dentro del `Save` pasaba por ampliado). Lo que mandan las convenciones;
 *   · `withHoles` — build le dejó `TODO (agente)`: su trabajo, que se revisa handler a handler. Pero solo los cuerpos con
 *                   el hueco: si el agente cambió OTRO método de build del mismo archivo, es `reshaped` (G121, tanda de
 *                   purchase-orders: el arreglo de G120 dentro de `ensureInvariants()` pasó por «con hueco» y nadie lo vio);
 *   · `unjudged`  — la regeneración de hoy no da la huella del manifiesto (el generador cambió desde la corrida):
 *                   sin la versión de build no se juzga; `holesToday` dice si hoy la llevaría.
 *
 * `generator` es `{ planService, extensible }`; sin él se carga por la firma del manifiesto.
 */
export async function audit(projectDir, { generator = null, views = undefined, workspace = null } = {}) {
  const manifestPath = path.join(projectDir, MANIFEST_FILE);
  if (!fs.existsSync(manifestPath)) throw new Error(`no hay ${MANIFEST_FILE} en ${projectDir}`);
  const recordedManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const signature = recordedManifest.generator ?? null;
  const resolvedViews = views === undefined ? await loadDigestViews(signature) : views;
  const result = footprint(projectDir, { views: resolvedViews });
  const loaded = generator ?? (await loadGenerator(signature));
  if (!loaded) throw new Error(`no se puede regenerar: el generador ${signature ?? '(desconocido)'} no está instalado`);

  const specsDir = path.join(projectDir, 'specs');
  if (!fs.existsSync(path.join(specsDir, 'service.keel.yaml'))) throw new Error(`no hay snapshot del diseño en ${specsDir}: sin él no se regenera`);
  const { manifest, layers } = loadService(specsDir);
  const stackFile = path.join(projectDir, 'keel-stack.json');
  const stack = fs.existsSync(stackFile) ? JSON.parse(fs.readFileSync(stackFile, 'utf8')) : null;
  const regenerated = loaded.planService({
    manifest,
    layers,
    fixtures: loadFixtures(specsDir).doc,
    workspace: workspace ?? path.resolve(projectDir, '..', '..'),
    stack
  });
  const byPath = new Map((regenerated.files ?? regenerated).map((entry) => [entry.path.split(/[\\/]/).join('/'), entry]));
  const recorded = recordedManifest.files ?? {};
  const extensible = [...COMMON_EXTENSIBLE, ...(loaded.extensible ?? [])];
  const declared = new Set(readGeneratorGapsFile(projectDir).entries.map((gap) => gap?.file).filter(Boolean));

  const judge = (relative) => {
    const entry = byPath.get(relative);
    const text = entry && typeof entry.content === 'string' ? entry.content : null;
    const holes = text != null && text.includes(AGENT_HOLE);
    const faithful = entry != null && digestOf(entry, viewOf(resolvedViews, relative)) === recorded[relative];
    if (!faithful) return { group: 'unjudged', item: { path: relative, holesToday: entry == null ? null : holes } };
    if (holes) {
      const current = path.join(projectDir, relative);
      const after = fs.existsSync(current) ? fs.readFileSync(current, 'utf8') : null;
      // Lo que build escribió FUERA de los huecos sigue igual (G121); si no, el agente reformó un método de build.
      if (after == null || keepsBuildOutsideHoles(text, after)) return { group: 'withHoles', item: relative };
      return { group: 'reshaped', item: { path: relative, declared: declared.has(relative) } };
    }
    if (!extensibleRule(relative, extensible)) return { group: 'sealed', item: { path: relative, declared: declared.has(relative) } };
    const current = path.join(projectDir, relative);
    const after = text != null && fs.existsSync(current) ? fs.readFileSync(current, 'utf8') : null;
    // Ampliar es AÑADIR miembros: conservar todas las líneas de build y no meter ninguna dentro de un cuerpo suyo (G54).
    // Los constructores no cuentan: inyectar una dependencia es cableado (withoutConstructors).
    const [base, now] = after != null ? [withoutConstructors(text), withoutConstructors(after)] : [];
    const additive = after != null && keepsEveryLine(base, now) && extendsAtMemberLevel(base, now);
    return additive ? { group: 'extended', item: relative } : { group: 'reshaped', item: { path: relative, declared: declared.has(relative) } };
  };
  const classify = (paths) => {
    const groups = Object.fromEntries(AUDIT_GROUPS.map((group) => [group, []]));
    for (const relative of paths) {
      const { group, item } = judge(relative);
      groups[group].push(item);
    }
    return groups;
  };
  const rewritten = classify(result.rewritten);
  const deleted = classify(result.deleted);
  const red = [...rewritten.sealed, ...rewritten.reshaped, ...deleted.sealed, ...deleted.reshaped].filter((item) => !item.declared);
  return { ...result, audit: { rewritten, deleted, red: red.map((item) => item.path).sort() } };
}

// Lo que cambia por fuerza al AÑADIR código: los imports, y el cuerpo vacío que deja de serlo (`interface{}` en Go).
const IMPORT_LINE = [/^\s*import\b/, /^\s*using\s+[\w.]+\s*;\s*$/, /^\s*(?:[\w.]+\s+)?"[^"]+"\s*$/, /^\s*\)\s*$/];
function extensionLines(text) {
  return text
    .replace(/\r\n/g, '\n')
    .replace(/\b(interface|struct)\{\}$/gm, '$1 {\n}')
    .split('\n')
    .filter((line) => !IMPORT_LINE.some((pattern) => pattern.test(line)));
}

/**
 * Si `after` conserva todas las líneas de `before`, en orden: el agente AÑADIÓ (un método al puerto, una sección al
 * README) sin cambiar nada de lo que escribió build. Sin distinguir los finales de línea, y sin contar los imports.
 */
export function keepsEveryLine(before, after) {
  const wanted = extensionLines(before);
  let next = 0;
  for (const line of extensionLines(after)) {
    if (next < wanted.length && line === wanted[next]) next += 1;
  }
  return next === wanted.length;
}

// El bloque de un TIPO (o de un espacio de nombres): dentro de él, añadir es declarar un miembro. Cualquier otro bloque es el
// cuerpo de algo que build escribió (un método, un if, un literal), y una línea nueva ahí cambia lo que hace.
const TYPE_BLOCK = /\b(class|interface|record|struct|enum|namespace|module)\b/;

/**
 * Las llaves de una línea, EN ORDEN (`{` abre, `}` cierra), sin las de sus cadenas ni las de sus comentarios: una línea de
 * comentario de bloque (`*`, `/**`) no tiene ninguna, aunque cite `{@code x}`.
 */
function braces(line) {
  const trimmed = line.trim();
  if (trimmed.startsWith('*') || trimmed.startsWith('/*') || trimmed.startsWith('//')) return '';
  const code = line
    .replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`[^`]*`/g, '""')
    .replace(/\/\*.*?\*\//g, '')
    .replace(/\/\/.*$/, '');
  return code.replace(/[^{}]/g, '');
}

/**
 * Si cada línea que `after` añade a `before` cae a nivel de MIEMBRO: fuera de todo bloque, o dentro del bloque de un tipo.
 * Una línea añadida dentro del cuerpo de un método de build lo cambia, aunque no borre nada (G54). Las líneas en blanco no
 * cuentan. El bloque se reconoce por la línea que lo abre (o la anterior, si la llave va sola, como en C#).
 */
/**
 * La línea que ABRE el bloque cuya llave está en `lines[index]`: la propia línea; la anterior que no está en blanco si la
 * llave va sola (C#); y si esa línea empieza por `)` —la firma partida en varias líneas, `  ) {`—, la que abrió el
 * paréntesis. Sin esto último, un constructor de firma multilínea no se reconocía como constructor y su adaptador salía
 * como reformado (D, tanda 1 de file-vault: el `s3-file-storage.ts` de keel-nest).
 */
function openerOf(lines, index) {
  let at = index;
  if (lines[at].trim() === '{') {
    at -= 1;
    while (at >= 0 && lines[at].trim() === '') at -= 1;
    if (at < 0) return '';
  }
  if (!/^\s*\)/.test(lines[at])) return lines[at];
  let depth = 0;
  for (let cursor = at; cursor >= 0; cursor -= 1) {
    for (const char of lines[cursor]) {
      if (char === ')') depth += 1;
      else if (char === '(') depth -= 1;
    }
    if (depth <= 0) return lines[cursor];
  }
  return lines[at];
}

export function extendsAtMemberLevel(before, after) {
  const wanted = extensionLines(before);
  // La pila de bloques abiertos tras cada línea de `before`: su línea de apertura.
  const stacks = [];
  const stack = [];
  wanted.forEach((line, index) => {
    const opener = openerOf(wanted, index);
    for (const brace of braces(line)) {
      if (brace === '{') stack.push(opener);
      else stack.pop();
    }
    stacks.push([...stack]);
  });
  let next = 0;
  for (const line of extensionLines(after)) {
    if (next < wanted.length && line === wanted[next]) {
      next += 1;
      continue;
    }
    if (line.trim() === '') continue;
    const enclosing = next === 0 ? [] : stacks[next - 1];
    const innermost = enclosing.at(-1);
    if (innermost !== undefined && !TYPE_BLOCK.test(innermost)) return false;
  }
  return true;
}

// Una línea de código: ni en blanco ni solo comentario. Lo que se compara de un cuerpo de build.
const isCode = (line) => {
  const trimmed = line.trim();
  return trimmed !== '' && !/^(\/\/|\/\*|\*|#)/.test(trimmed);
};
// Un CONSTRUCTOR es cableado, no lógica de build: el agente le inyecta lo que su handler necesita (un repositorio más).
// Java y C# por el nombre del tipo que lo encierra, TypeScript por `constructor(` y Go por la fábrica `func New…(`.
function isConstructor(opener, typeOpener) {
  if (/\bconstructor\s*\(/.test(opener) || /^\s*func\s+New\w*\s*\(/.test(opener)) return true;
  const type = /\b(?:class|record|struct)\s+(\w+)/.exec(typeOpener ?? '')?.[1];
  return Boolean(type) && new RegExp(`^\\s*(?:(?:public|protected|private|internal)\\s+)?${type}\\s*\\(`).test(opener);
}
// El índice de la línea que ABRE el bloque cuya llave está en `lines[index]` (la misma regla que `openerOf`).
function openerIndexOf(lines, index) {
  let at = index;
  if (lines[at].trim() === '{') {
    at -= 1;
    while (at >= 0 && lines[at].trim() === '') at -= 1;
    if (at < 0) return index;
  }
  if (!/^\s*\)/.test(lines[at])) return at;
  let depth = 0;
  for (let cursor = at; cursor >= 0; cursor -= 1) {
    for (const char of lines[cursor]) {
      if (char === ')') depth += 1;
      else if (char === '(') depth -= 1;
    }
    if (depth <= 0) return cursor;
  }
  return at;
}

/**
 * El texto sin sus CONSTRUCTORES (de la firma a la llave que lo cierra), que son cableado: un archivo ampliable al que el
 * agente inyecta una dependencia más (`MongoTemplate` para una consulta de negocio) cambia la firma y el cuerpo del
 * constructor, y eso no reforma lo que build escribió (calendar-bookings-mongo, 2026-12-13; `keepsBuildOutsideHoles` ya lo
 * eximía en los archivos con hueco).
 */
export function withoutConstructors(text) {
  const lines = extensionLines(text);
  const drop = new Set();
  const stack = [];
  lines.forEach((line, index) => {
    for (const brace of braces(line)) {
      if (brace === '{') {
        const opener = openerOf(lines, index);
        const atMember = stack.length === 0 || TYPE_BLOCK.test(stack.at(-1).opener);
        const constructor = atMember && !TYPE_BLOCK.test(opener) && isConstructor(opener, stack.at(-1)?.opener);
        stack.push({ opener, from: constructor ? openerIndexOf(lines, index) : null });
      } else {
        const closed = stack.pop();
        if (closed?.from != null) for (let at = closed.from; at <= index; at += 1) drop.add(at);
      }
    }
  });
  return lines.filter((_, index) => !drop.has(index)).join('\n');
}

// Lo que puede ir entre la nota de un hueco a nivel de miembro y el método que rellena: comentarios y anotaciones.
const isPreamble = (line) => !isCode(line) || /^\s*(@\w|\[\w)/.test(line);

/**
 * Si `after` conserva, literalmente, cada cuerpo de método o función que build escribió SIN hueco (G121). En un archivo
 * con `TODO (agente)` el agente rellena los huecos —el cuerpo que contiene la nota, o el miembro que va justo detrás de
 * una nota a nivel de tipo—, puede añadir miembros y cablear el constructor (inyectar otro puerto, medido en 13 de 116
 * corridas); lo que no puede es cambiar otro método de build, que es lo que hizo
 * el arreglo de G120 dentro de `ensureInvariants()`. Se comparan las líneas de código, sin comentarios ni líneas en
 * blanco, y sin los imports. Un «método» es un bloque cuya línea de apertura no declara un tipo, abierto a nivel de
 * miembro (dentro de un tipo o en la raíz del archivo); sus bloques anidados son suyos.
 */
export function keepsBuildOutsideHoles(before, after) {
  const lines = extensionLines(before);
  const members = [];
  const stack = [];
  let pendingHole = false;
  lines.forEach((line, index) => {
    const atMember = stack.length === 0 || TYPE_BLOCK.test(stack.at(-1).opener);
    if (line.includes(AGENT_HOLE)) {
      if (atMember) pendingHole = true;
      else stack.find((block) => block.member)?.member.holes.push(index);
    } else if (atMember && pendingHole && isCode(line) && !isPreamble(line) && !braces(line).includes('{')) {
      // Una línea de código a nivel de miembro que no abre nada (un campo): la nota no era de un método.
      pendingHole = false;
    }
    const opener = openerOf(lines, index);
    for (const brace of braces(line)) {
      if (brace === '{') {
        const inMember = stack.find((block) => block.member);
        const startsMember = !inMember && !TYPE_BLOCK.test(opener) && (stack.length === 0 || TYPE_BLOCK.test(stack.at(-1).opener));
        const wiring = startsMember && isConstructor(opener, stack.at(-1)?.opener);
        const member = startsMember ? { start: line.trim() === '{' ? index - 1 : index, end: null, holes: pendingHole || wiring ? [index] : [] } : null;
        if (member) {
          members.push(member);
          pendingHole = false;
        }
        stack.push({ opener, member });
      } else {
        const closed = stack.pop();
        if (closed?.member) closed.member.end = index;
      }
    }
  });
  const code = (text) => text.filter(isCode).map((line) => line.trimEnd()).join('\n');
  const kept = `\n${code(extensionLines(after))}\n`;
  return members
    .filter((member) => member.end != null && member.holes.length === 0)
    .every((member) => {
      const body = code(lines.slice(member.start, member.end + 1));
      return body === '' || kept.includes(`\n${body}\n`);
    });
}

/** Los reescritos agrupados por directorio, para leerlos de un vistazo: dónde decidió el agente. */
export function byDirectory(paths) {
  const groups = new Map();
  for (const relative of paths) {
    const dir = path.posix.dirname(relative);
    groups.set(dir, [...(groups.get(dir) ?? []), path.posix.basename(relative)]);
  }
  return [...groups].sort(([a], [b]) => a.localeCompare(b));
}

/** La fila de la tabla de cabecera de una corrida, por su etiqueta. */
function row(table, ...labels) {
  for (const label of labels) {
    if (table.has(label)) return table.get(label);
  }
  return null;
}

const number = (text, pattern) => {
  const match = pattern.exec(text ?? '');
  return match ? Number(match[1]) : null;
};

/**
 * Una corrida registrada, leída de su documento. La tabla de cabecera tiene etiquetas fijas
 * (docs/corridas/README.md); lo que falta sale `null`, que no es lo mismo que cero: una corrida
 * anterior al formato no midió eso, y la serie tiene que distinguirlo.
 */
export function parseCorrida(name, text) {
  const table = new Map();
  for (const line of text.split(/\r?\n/)) {
    const cells = /^\|\s*([^|]+?)\s*\|\s*(.+?)\s*\|$/.exec(line);
    if (cells && !/^-+$/.test(cells[1]) && cells[1].trim() !== '') table.set(cells[1].replace(/`/g, ''), cells[2]);
  }
  const huella = row(table, 'Huella del agente');
  const listo = row(table, 'Diseño listo al generar');
  // Solo las etiquetas que hablan del DISEÑO: una fila «Huecos» a secas puede contar los del generador.
  const huecos = row(table, 'Huecos del diseño', 'Huecos reportados');
  const gapsSection = /^##\s+designGaps\s*$([\s\S]*?)(?=^##\s|(?![\s\S]))/m.exec(text);
  const gapKeys = gapsSection ? [...gapsSection[1].matchAll(/^\s*[-*]\s+`([^`]+)`/gm)].map((m) => m[1]) : [];
  return {
    name,
    design: row(table, 'Diseño'),
    ready: listo == null ? null : /^s[ií](?!\p{L})/iu.test(listo.trim()) ? true : /anterior a la puerta/i.test(listo) ? null : false,
    readyText: listo,
    acceptedUnready: listo == null ? null : /accept-unready/.test(listo),
    registered: number(huella, /(\d+)\s+archivos? registrados?/),
    adopted: number(huella, /(\d+)\s+adoptados?/),
    rewritten: number(huella, /(\d+)\s+reescritos?/),
    deleted: number(huella, /(\d+)\s+borrados?/),
    designGaps: number(huecos, /(\d+)/),
    gapKeys,
    // Desde el plan de validación de R8 (etiquetas opcionales: una corrida anterior sale null).
    // La primera palabra es el papel; lo que sigue es el motivo («superada — por …»).
    role: (row(table, 'Papel') ?? '').trim().toLowerCase().split(/[\s—–-]+/)[0] || null,
    generatorGaps: number(row(table, 'Huecos del generador'), /(\d+)/),
    gateHoles: number(row(table, 'Agujeros de la puerta'), /(\d+)/),
    classification: row(table, 'Clasificación de la huella'),
    designCost: row(table, 'Coste del diseño'),
    careoPasses: careoPasses(row(table, 'Coste del diseño'))
  };
}

// «careo 13→6→0» (o con '->'): los hallazgos de cada pasada, en orden. null si no se midió.
function careoPasses(text) {
  const match = /careo\s+(\d+(?:\s*(?:→|->)\s*\d+)*)/i.exec(text ?? '');
  return match ? match[1].split(/\s*(?:→|->)\s*/).map(Number) : null;
}

/** Cuántas corridas de medición hacen falta para poder declarar la fase de diseño robusta. */
export const H1_MIN_CORRIDAS = 3;

/**
 * El veredicto de H1 del plan de validación (recomendaciones-diseno.md § R8): un diseño que cruza
 * `--ready` no deja decisiones al agente generador. Los criterios se fijaron ANTES de correr, y
 * viven aquí para que el resultado no se interprete a posteriori.
 *
 * Solo cuentan las corridas de MEDICIÓN: las que llevan el sufijo `-r8` y no tienen el papel
 * `control` (la de control mide el residuo del generador, no el diseño) ni `superada`. Una
 * corrida queda superada por la regla de parada temprana del plan, fijada también antes de
 * correr: tras un agujero de la puerta se arregla el método y la corrida se REPITE, porque la
 * cuenta de «0 huecos» tiene que salir de corridas hechas con el método corregido. También la
 * que se generó con una puerta que ya no la dejaría pasar. Sigue en la serie como histórico.
 *
 * - no-robusta: un agujero de la puerta, un designGap repetido entre corridas de medición, una
 *   corrida generada con --accept-unready, más de un hueco del diseño en toda la serie, o un
 *   careo que no convergió (más de 3 pasadas, o hallazgos que crecen);
 * - robusta: al menos H1_MIN_CORRIDAS corridas medidas y nada de lo anterior;
 * - en-curso: todo lo demás (pocas corridas o algo sin medir), con el motivo.
 */
export function verdict(corridas) {
  const measured = corridas.filter(
    (corrida) => /-r8$/.test(corrida.name) && corrida.role !== 'control' && corrida.role !== 'superada'
  );
  const reasons = [];
  const pending = [];

  for (const corrida of measured) {
    if (corrida.acceptedUnready) reasons.push(`${corrida.name}: generada con --accept-unready`);
    if ((corrida.gateHoles ?? 0) > 0) reasons.push(`${corrida.name}: ${corrida.gateHoles} agujero(s) de la puerta`);
    if (corrida.designGaps == null) pending.push(`${corrida.name}: huecos del diseño sin medir`);
    if (corrida.gateHoles == null) pending.push(`${corrida.name}: agujeros de la puerta sin clasificar`);
    const passes = corrida.careoPasses;
    if (passes == null) pending.push(`${corrida.name}: coste del careo sin anotar`);
    else if (passes.length > 3 || passes.some((value, i) => i > 0 && value > passes[i - 1])) {
      reasons.push(`${corrida.name}: el careo no convergió (${passes.join('→')})`);
    }
  }

  const seen = new Map();
  for (const corrida of measured) {
    for (const key of new Set(corrida.gapKeys)) seen.set(key, [...(seen.get(key) ?? []), corrida.name]);
  }
  for (const [key, names] of seen) {
    if (names.length > 1) reasons.push(`designGap repetido '${key}': ${names.join(', ')}`);
  }

  const withGaps = measured.filter((corrida) => (corrida.designGaps ?? 0) > 0);
  if (withGaps.length > 1 || withGaps.some((corrida) => corrida.designGaps > 1)) {
    reasons.push(
      `huecos del diseño en ${withGaps.map((corrida) => `${corrida.name} (${corrida.designGaps})`).join(', ')}: ` +
        'el criterio admite uno solo, en una sola corrida'
    );
  }

  if (reasons.length > 0) return { status: 'no-robusta', measured: measured.length, reasons };
  if (measured.length < H1_MIN_CORRIDAS) pending.push(`${measured.length} de ${H1_MIN_CORRIDAS} corridas de medición`);
  if (pending.length > 0) return { status: 'en-curso', measured: measured.length, reasons: pending };
  return { status: 'robusta', measured: measured.length, reasons: [] };
}

/** La serie: una fila por corrida, más las claves de designGap que aparecen en dos o más. */
export function series(dir) {
  const corridas = fs
    .readdirSync(dir)
    .filter((file) => /^\d{4}-\d{2}-\d{2}-.+\.md$/.test(file))
    .map((file) => parseCorrida(file.replace(/\.md$/, ''), fs.readFileSync(path.join(dir, file), 'utf8')))
    .sort((a, b) => a.name.localeCompare(b.name));
  const seen = new Map();
  for (const corrida of corridas) {
    for (const key of new Set(corrida.gapKeys)) seen.set(key, [...(seen.get(key) ?? []), corrida.name]);
  }
  const repeated = [...seen].filter(([, names]) => names.length > 1).sort(([a], [b]) => a.localeCompare(b));
  return {
    corridas,
    repeated,
    acceptedUnready: corridas.filter((corrida) => corrida.acceptedUnready === true).length,
    verdict: verdict(corridas)
  };
}
