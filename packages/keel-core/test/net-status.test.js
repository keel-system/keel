// La RED PODRIDA deja de ser invisible: cada red de tipos del corpus (`npm run typecheck-all`) escribe su último verde en
// docs/redes/estado.json, y aquí se cruza con los commits que han tocado lo que juzga desde entonces.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { NETS, REPO_ROOT, STALE_AFTER, netStaleness, readStatus, recordGreen } from '../scripts/lib/net-status.js';
import { tmpDir } from './helpers/tmp.js';

test('cada red del registro nombra un npm script que existe y rutas que existen', () => {
  for (const net of NETS) {
    const workspace = net.run[net.run.indexOf('--workspace') + 1];
    const scripts = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, workspace, 'package.json'), 'utf8')).scripts;
    assert.ok(scripts[net.run[2]], `${net.id}: ${workspace} no tiene el script ${net.run[2]}`);
    for (const judged of net.judges) assert.ok(fs.existsSync(path.join(REPO_ROOT, judged)), `${net.id}: no existe ${judged}`);
  }
});

test('recordGreen escribe la fila de la red con su commit y rechaza una red desconocida', () => {
  const file = path.join(tmpDir('net-status-'), 'estado.json');
  const row = recordGreen(NETS[0].id, { file, now: new Date('2026-12-04T10:00:00Z') });
  if (!row) return; // sin git: nada que escribir
  assert.equal(readStatus(file)[NETS[0].id].date, '2026-12-04');
  assert.match(readStatus(file)[NETS[0].id].commit, /^[0-9a-f]{40}$/);
  assert.throws(() => recordGreen('inventada', { file }), /Red desconocida/);
});

test('netStaleness cuenta los commits que tocan lo que juzga cada red, y uno menos si el verde fue con cambios sin commitear', () => {
  const root = spawnSync('git', ['rev-list', '--max-parents=0', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf8' }).stdout?.trim().split('\n')[0];
  if (!root) return;
  const status = Object.fromEntries(NETS.map((net) => [net.id, { commit: root, dirty: false, date: '2020-01-01' }]));
  const counted = netStaleness(status);
  for (const net of counted) assert.ok(net.commits > STALE_AFTER, `${net.id}: desde el primer commit tendría que estar podrida (${net.commits})`);
  const dirty = netStaleness({ ...status, [NETS[0].id]: { ...status[NETS[0].id], dirty: true } });
  assert.equal(dirty[0].commits, counted[0].commits - 1);
  assert.equal(netStaleness({})[0].missing, true);
});

test('una red con un verde sin registrar o más de STALE_AFTER commits sin pasar sobre lo que juzga está podrida', () => {
  const stale = netStaleness();
  if (stale.every((net) => !net.missing && net.commits === null)) return; // clon superficial: no se puede juzgar
  const rotten = stale.filter((net) => net.missing || net.commits > STALE_AFTER);
  assert.deepEqual(
    rotten.map((net) => (net.missing ? `${net.id}: sin verde registrado` : `${net.id}: ${net.commits} commits sobre lo que juzga desde ${net.row.commit.slice(0, 8)} (${net.row.date})`)),
    [],
    `Relanzar esas redes (npm run typecheck-all en la raíz, o la red suelta) y commitear docs/redes/estado.json.`
  );
});
