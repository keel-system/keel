#!/usr/bin/env node
// EJECUTA la prueba emitida de la API (`ApiTests`, G148) sobre cada fixture: genera el proyecto y corre
// `gradlew test --tests <paquete>.ApiTests`. Es la red que dice si lo que emite keel-spring cumple los casos de
// keel-core/gen/api-cases.js, los mismos que ejecutan las pruebas emitidas de keel-nest, keel-dotnet y keel-go.
//
//   node scripts/api-check.js                      # todas las fixtures
//   node scripts/api-check.js asset-vault shop-api # unas pocas
//   node scripts/api-check.js --sabotage=not-found # verde = la prueba del 404 cae en cada fixture
//
// Necesita JDK y red (Gradle resuelve las dependencias la primera vez). Una fixture cuyo `main` no compila por diseño
// (mainCompilable: la réplica llama a métodos del agente) se salta y se dice.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadService } from '@keel-system/keel-core';
import { FRAMEWORK_RESPONSES as FW } from '@keel-system/keel-core/gen/api-errors';
import { mainCompilable } from '../src/lib/main-compilable.js';
import { scaffoldService } from '../src/scaffold/index.js';
import { API_TESTS_CLASS } from '../src/scaffold/api-tests.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixturesDir = path.join(here, '..', '..', '..', 'fixtures', 'designs');
const args = process.argv.slice(2);
const sabotage = args.find((arg) => arg.startsWith('--sabotage='))?.split('=')[1] ?? null;
const keep = args.includes('--keep');
const named = args.filter((arg) => !arg.startsWith('--'));
const fixtures = named.length > 0 ? named : fs.readdirSync(fixturesDir).filter((name) => fs.existsSync(path.join(fixturesDir, name, 'service.keel.yaml')));

// Los sabotajes cambian lo que emitió build ANTES de compilar, conservando la forma: la prueba tiene que caer.
const SABOTAGES = {
  // El 404 con otro mensaje: cae unaRutaQueNoExisteEs404ConErrorResponse.
  'not-found': { file: /ApiExceptionHandler\.java$/, from: FW.notFound.message, to: 'Otro recurso', test: 'unaRutaQueNoExisteEs404ConErrorResponse' },
  // El 405 con otro mensaje: cae unCaminoQueExisteConOtroMetodoEs405 (donde el diseño tiene ese caso).
  'method-not-allowed': { file: /ApiExceptionHandler\.java$/, from: FW.methodNotAllowed.message, to: 'Otro método', test: 'unCaminoQueExisteConOtroMetodoEs405' },
  // G149: sin los @Pattern de la entrada, cae laReglaDeEntradaPatternEs400ConSuDetalle (donde el diseño la tiene).
  'rule-pattern': { files: /\.java$/, pattern: /@Pattern\(regexp = "(?:[^"\\]|\\.)*"\)\s*/g, test: 'laReglaDeEntradaPatternEs400ConSuDetalle' },
  // G154: el constructor del mensaje vuelve a redondear con reject (HALF_UP antes de @Digits): cae
  // laReglaDeEntradaScaleEs400ConSuDetalle (donde el diseño tiene un decimal con scalePolicy: reject).
  'scale-round': {
    files: /\.java$/,
    pattern: /if \((\w+) != null && \1\.stripTrailingZeros\(\)\.scale\(\) <= (\d+)\) \{\s*\1 = \1\.setScale\(\2, RoundingMode\.UNNECESSARY\);/g,
    replacement: 'if ($1 != null) {\n            $1 = $1.setScale($2, RoundingMode.HALF_UP);',
    test: 'laReglaDeEntradaScaleEs400ConSuDetalle'
  }
};
if (sabotage && !SABOTAGES[sabotage]) {
  console.error(`Sabotaje desconocido: ${sabotage}. Conocidos: ${Object.keys(SABOTAGES).join(', ')}`);
  process.exit(2);
}

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? walk(path.join(dir, entry.name)) : [path.join(dir, entry.name)]));
}

function applySabotage(projectDir) {
  const { file, from, to, files, pattern, replacement = '' } = SABOTAGES[sabotage];
  if (files) {
    // Sobre todo el main: puede no tocar nada (un diseño sin la regla), y entonces la prueba no tiene el caso.
    for (const target of walk(path.join(projectDir, 'src', 'main')).filter((candidate) => files.test(candidate))) {
      const text = fs.readFileSync(target, 'utf8');
      const changed = text.replace(pattern, replacement);
      if (changed !== text) fs.writeFileSync(target, changed);
    }
    return;
  }
  const target = walk(path.join(projectDir, 'src', 'main')).find((candidate) => file.test(candidate.replaceAll('\\', '/')));
  if (!target) throw new Error(`sabotaje ${sabotage}: no hay archivo ${file}`);
  const text = fs.readFileSync(target, 'utf8');
  if (!text.includes(from)) throw new Error(`sabotaje ${sabotage}: ${path.basename(target)} no contiene «${from}»`);
  fs.writeFileSync(target, text.replaceAll(from, to));
}

/** Los casos que fallaron, leídos del XML de JUnit. */
function failedCases(projectDir) {
  const dir = path.join(projectDir, 'build', 'test-results', 'test');
  if (!fs.existsSync(dir)) return [];
  const failed = [];
  for (const name of fs.readdirSync(dir).filter((file) => file.endsWith('.xml'))) {
    const xml = fs.readFileSync(path.join(dir, name), 'utf8');
    for (const match of xml.matchAll(/<testcase name="([^"]+)"[^>]*>\s*<failure message="([^"]*)"[^>]*>([\s\S]*?)<\/failure>/g)) {
      // Con el contexto caído, el mensaje es el mismo en todos los casos: lo que dice algo es la ÚLTIMA causa.
      const causes = [...match[3].matchAll(/Caused by: ([^\n]+)/g)].map((cause) => cause[1]);
      failed.push({ test: match[1], message: (causes.at(-1) ?? match[2]).replaceAll('&quot;', '"').slice(0, 400) });
    }
  }
  return failed;
}

const results = [];
for (const fixture of fixtures) {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'keel-api-check-'));
  try {
    const { manifest, layers, errors } = loadService(path.join(fixturesDir, fixture));
    if (errors.length > 0) throw new Error(`no carga: ${errors.join('; ')}`);
    const { compilable, motivo } = mainCompilable(layers);
    if (!compilable) {
      console.log(`${fixture}: SALTADA (el main no compila por diseño: ${motivo})`);
      results.push({ fixture, skipped: true });
      continue;
    }
    scaffoldService({ manifest, layers, workspace, force: true, acceptUnready: true, stack: {} });
    const project = fs.readdirSync(path.join(workspace, 'services'), { withFileTypes: true }).find((entry) => entry.isDirectory());
    const projectDir = path.join(workspace, 'services', project.name);
    const testFile = walk(path.join(projectDir, 'src', 'test')).find((file) => file.endsWith(`${API_TESTS_CLASS}.java`));
    if (!testFile) {
      console.log(`${fixture}: sin ${API_TESTS_CLASS} (el diseño no la pide)`);
      results.push({ fixture, skipped: true });
      continue;
    }
    if (sabotage) applySabotage(projectDir);
    const source = fs.readFileSync(testFile, 'utf8');
    const pkg = source.match(/^package ([\w.]+);/m)[1];
    const declared = [...source.matchAll(/void (\w+)\(\) throws/g)].map((match) => match[1]);
    process.stdout.write(`${fixture}: ${API_TESTS_CLASS}… `);
    const run = spawnSync('sh', ['gradlew', 'test', '--tests', `${pkg}.${API_TESTS_CLASS}`, '--console=plain', '--no-daemon'], { cwd: projectDir, encoding: 'utf8' });
    const failed = failedCases(projectDir);
    const ok = run.status === 0;
    console.log(ok ? 'OK' : `FALLA (${failed.length} caso(s))`);
    if (!ok) {
      for (const entry of failed) console.log(`    ${entry.test}: ${entry.message}`);
      if (failed.length === 0) console.log(`${run.stdout ?? ''}${run.stderr ?? ''}`.slice(-4000));
    }
    // JUnit escribe el nombre con sus paréntesis: `caso()`.
    results.push({ fixture, ok, declared, failed: failed.map((entry) => entry.test.replace(/\(\)$/, '')) });
    if (keep) console.log(`    proyecto en ${projectDir}`);
  } catch (error) {
    console.log(`${fixture}: ERROR ${error.message}`);
    results.push({ fixture, ok: false, failed: ['(error)'] });
  } finally {
    if (!keep) fs.rmSync(workspace, { recursive: true, force: true });
  }
}

const ran = results.filter((result) => !result.skipped);
if (!sabotage) {
  const red = ran.filter((result) => !result.ok);
  console.log(`\n${red.length === 0 ? 'Verde' : 'Rojo'}: ${ran.length - red.length} de ${ran.length} fixtures con ${API_TESTS_CLASS} en verde.`);
  process.exit(red.length === 0 ? 0 : 1);
}
// Con sabotaje, verde es que en cada fixture cae EXACTAMENTE el caso del sabotaje (o ninguno, si el diseño no lo tiene).
const expectedTest = SABOTAGES[sabotage].test;
const wrong = [];
for (const result of ran) {
  const expected = result.declared?.includes(expectedTest) ? [expectedTest] : [];
  const actual = [...(result.failed ?? [])].sort();
  if (JSON.stringify(actual) !== JSON.stringify(expected)) wrong.push(`${result.fixture} (cayó: ${actual.join(', ') || 'nada'}; se esperaba: ${expected.join(', ') || 'nada'})`);
}
const withCase = ran.filter((result) => result.declared?.includes(expectedTest)).length;
console.log(`\nSabotaje ${sabotage}: ${wrong.length === 0 ? `cae exactamente ${expectedTest} en las ${withCase} fixtures que lo tienen, y nada en las demás` : `NO cae como se espera en ${wrong.join('; ')}`}.`);
process.exit(wrong.length === 0 ? 0 : 1);
