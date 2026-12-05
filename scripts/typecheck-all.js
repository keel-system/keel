#!/usr/bin/env node
// Las CUATRO redes de tipos sobre el corpus entero —fixtures, sujetos compartidos y matriz de formas—, EN SECUENCIA: en
// paralelo, las descargas de Gradle, npm, NuGet y el proxy de Go dan ECONNRESET. Cada red, en verde y entera, escribe su
// fila en docs/redes/estado.json; las cuatro tienen caché de lo que ya pasó en verde, así que relanzarlas cuesta lo que
// haya cambiado. Cerrar un incremento que toque un emisor exige la red de ese generador sobre el corpus entero.
//
//   npm run typecheck-all [-- --only=<spring,nest,dotnet,go>]
import { spawnSync } from 'node:child_process';
import { NETS, REPO_ROOT } from '../packages/keel-core/scripts/lib/net-status.js';

const only = process.argv.find((arg) => arg.startsWith('--only='))?.split('=')[1]?.split(',') ?? null;
const nets = NETS.filter((net) => !only || only.some((name) => net.id.startsWith(`keel-${name}:`)));
const verdicts = [];
for (const net of nets) {
  console.log(`\n━━━ ${net.id} ━━━`);
  const started = Date.now();
  const result = spawnSync(net.run[0], net.run.slice(1), { cwd: REPO_ROOT, stdio: 'inherit', shell: process.platform === 'win32' });
  verdicts.push({ id: net.id, ok: result.status === 0, minutes: ((Date.now() - started) / 60000).toFixed(1) });
}
console.log('\ntypecheck-all:');
for (const { id, ok, minutes } of verdicts) console.log(`  ${ok ? 'OK   ' : 'FALLA'} ${id} (${minutes} min)`);
process.exit(verdicts.every((verdict) => verdict.ok) ? 0 : 1);
