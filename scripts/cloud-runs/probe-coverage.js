#!/usr/bin/env node
// Qué mecanismos del catálogo neutral (keel-core/src/lib/gen/mechanisms.js) ejercita cada sonda del workspace de
// sondas, y cuáles no ejercita ninguna: es lo que elige la siguiente sonda en el ciclo de harden-generators.
//
//   node scripts/cloud-runs/probe-coverage.js [--probes <workspace de sondas>/probes]   (por defecto ../keel-probes/probes)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { MECHANISM_CATALOG } from '../../packages/keel-core/src/lib/gen/mechanisms.js';
import { REPO_ROOT, parseArgs } from './lib/sandbox.js';

export const mechanismIds = () => (Array.isArray(MECHANISM_CATALOG) ? MECHANISM_CATALOG.map((m) => m.id ?? m) : Object.keys(MECHANISM_CATALOG));

/** Lee los `probe.yaml` de `probesDir` y cruza sus mecanismos con el catálogo. */
export function probeCoverage(probesDir, ids = mechanismIds()) {
  const probes = fs.existsSync(probesDir)
    ? fs.readdirSync(probesDir).filter((name) => fs.existsSync(path.join(probesDir, name, 'probe.yaml')))
    : [];
  const byMechanism = Object.fromEntries(ids.map((id) => [id, []]));
  const unknown = [];
  for (const name of probes.sort()) {
    const probe = parseYaml(fs.readFileSync(path.join(probesDir, name, 'probe.yaml'), 'utf8')) ?? {};
    for (const id of probe.mechanisms ?? []) {
      if (byMechanism[id]) byMechanism[id].push(name);
      else unknown.push({ probe: name, mechanism: id });
    }
  }
  const uncovered = ids.filter((id) => byMechanism[id].length === 0);
  return { probes, byMechanism, uncovered, unknown };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const options = parseArgs(process.argv.slice(2));
  const probesDir = path.resolve(options.probes ?? path.join(REPO_ROOT, '..', 'keel-probes', 'probes'));
  const { probes, byMechanism, uncovered, unknown } = probeCoverage(probesDir);
  console.log(`Sondas en ${probesDir}: ${probes.join(', ') || '(ninguna)'}\n`);
  for (const [id, names] of Object.entries(byMechanism)) console.log(`  ${names.length ? 'cubierto ' : 'SIN SONDA'}  ${id}${names.length ? `  ← ${names.join(', ')}` : ''}`);
  console.log(`\n${Object.keys(byMechanism).length - uncovered.length} de ${Object.keys(byMechanism).length} mecanismos con sonda.`);
  for (const { probe, mechanism } of unknown) console.log(`AVISO: ${probe} declara un mecanismo que el catálogo no tiene: ${mechanism}`);
}
