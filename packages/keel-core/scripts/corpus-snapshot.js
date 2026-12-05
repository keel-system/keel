// Foto del CORPUS emitido por los cuatro generadores (cada fixture y cada sujeto compartido, con el stack por defecto y con
// MySQL): un digest por archivo, en JSON por la salida. Demuestra que un refactor de emisores no cambia ni un byte:
//
//   node packages/keel-core/scripts/corpus-snapshot.js > antes.json      (y después del cambio, > despues.json)
//   node packages/keel-core/scripts/corpus-snapshot.js --diff antes.json despues.json
//
// `--only=spring,go` limita los generadores. El workspace de trabajo cuelga de KEEL_SNAPSHOT_TMP (o del temporal del sistema)
// y se borra al terminar. Plan: PLAN-ROBUSTEZ-GENERADORES.md, inc. 4 (0 diferencias en 187 296 archivos).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadService } from '../src/index.js';
import { SHARED_SUBJECTS } from '../test/helpers/subjects.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..', '..');
const FIXTURES = path.join(root, 'fixtures', 'designs');
const workspace = fs.mkdtempSync(path.join(process.env.KEEL_SNAPSHOT_TMP ?? os.tmpdir(), 'keel-snapshot-'));
fs.mkdirSync(path.join(workspace, 'schema'), { recursive: true });
fs.writeFileSync(path.join(workspace, 'schema', 'service.schema.json'), '{}');

if (process.argv[2] === '--diff') {
  const [before, after] = process.argv.slice(3).map((file) => JSON.parse(fs.readFileSync(file, 'utf8')));
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
  const changed = keys.filter((key) => before[key] !== after[key]);
  for (const key of changed) console.log(`${key in before ? (key in after ? 'cambia' : 'sobra ') : 'nuevo '} ${key}`);
  console.log(`${changed.length} diferencias en ${keys.length} archivos`);
  process.exit(changed.length === 0 ? 0 : 1);
}
const onlyArg = process.argv.find((arg) => arg.startsWith('--only='));
const only = onlyArg ? onlyArg.slice('--only='.length).split(',') : ['spring', 'nest', 'dotnet', 'go'];
const out = {};
const designs = [
  ...fs.readdirSync(FIXTURES).filter((n) => fs.existsSync(path.join(FIXTURES, n, 'service.keel.yaml'))).map((name) => ({ name, from: name })),
  ...SHARED_SUBJECTS
];
for (const gen of only) {
  const { planService } = await import(pathToFileURL(path.join(root, 'packages', `keel-${gen}`, 'src', 'scaffold', 'index.js')).href);
  for (const design of designs) {
    for (const variant of [null, 'mysql']) {
      const { manifest, layers } = loadService(path.join(FIXTURES, design.from));
      design.mutate?.(layers, manifest);
      const stack = variant ? { ...(design.stack ?? {}), database: variant } : design.stack ?? null;
      let files;
      try {
        ({ files } = planService({ manifest, layers, workspace, stack }));
      } catch (error) {
        out[`${gen}/${design.name}/${variant ?? 'default'}`] = `ERROR ${error.message.slice(0, 200)}`;
        continue;
      }
      for (const file of files) {
        const content = file.content ?? '';
        out[`${gen}/${design.name}/${variant ?? 'default'}/${file.path}`] = crypto.createHash('sha1').update(String(content)).digest('hex');
      }
    }
  }
}
fs.rmSync(workspace, { recursive: true, force: true });
process.stdout.write(JSON.stringify(out, null, 1));
