// keel-recover digest: la vista compacta de las grabaciones que lee el diseñador (R3 de PLAN-KEEL-RECOVER-FASE2.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpDir } from './helpers/tmp.js';
import { danglingReferences, digestRecording, digestRecordings, recordedRounds } from '../src/lib/digest.js';

function legacyWith(rounds) {
  const dir = tmpDir('digest-');
  for (const [round, recs] of Object.entries(rounds)) {
    const r = path.join(dir, 'recordings', round);
    fs.mkdirSync(r, { recursive: true });
    fs.writeFileSync(path.join(r, 'round.json'), '{}');
    for (const rec of recs) fs.writeFileSync(path.join(r, `${rec.id}.json`), JSON.stringify(rec));
  }
  fs.mkdirSync(path.join(dir, 'recordings', 'characterization'), { recursive: true });
  return dir;
}

const update = {
  id: 'R1-001',
  class: 'basic',
  why: 'editar el bio',
  steps: [
    { request: { method: 'PUT', path: '/api/user', headers: { Authorization: 'Token <jwt#1>' }, body: { user: { bio: null } } }, response: { status: 200, body: { user: { bio: null } } } },
    { parallel: true, request: { method: 'GET', path: '/api/user' }, response: { status: 401, body: 'Unauthorized' } },
  ],
  effects: {
    db: { users: { added: [], removed: [], changed: [{ before: { _id: 1, bio: 'hola', updatedAt: 'a' }, after: { _id: 1, bio: null, updatedAt: 'b' } }] } },
    messages: [{ exchange: 'orders', routingKeys: ['order.created'], origin: 'legacy', payload: { id: 1 } }, { exchange: '', routingKeys: ['x'], origin: 'probe', payload: 'mía' }],
    outbound: [{ method: 'POST', host: 'http://payment', url: '/paymentAuth', status: 200, matched: true }],
  },
  outcomes: { '200,200': 3, '200,409': 2 },
};

test('una grabación: el token, el paso en paralelo, los CAMPOS que cambian y lo publicado por el legacy (no lo de la sonda)', () => {
  const text = digestRecording(update);
  assert.match(text, /^## R1-001 \[basic\] editar el bio$/m);
  assert.match(text, /^ {2}PUT \/api\/user \[T\] \{"user":\{"bio":null\}\} -> 200 \{"user":\{"bio":null\}\}$/m);
  assert.match(text, /^ {2}‖ GET \/api\/user \[-\] -> 401 "Unauthorized"$/m);
  assert.match(text, /^ {4}db users: ~1 \(bio, updatedAt\)$/m);
  assert.match(text, /^ {4}msg orders order\.created \{"id":1\}$/m);
  assert.doesNotMatch(text, /mía/);
  assert.match(text, /^ {4}out POST http:\/\/payment\/paymentAuth -> 200$/m);
  assert.match(text, /desenlaces \(5 repeticiones\): 3× 200,200 · 2× 200,409/);
});

test('una referencia colgante: la fila escrita nombra el id de algo que la sonda creó y ya no está (RW-DEF-03)', () => {
  const rec = {
    id: 'R2-003',
    steps: [
      { request: { method: 'POST', path: '/api/articles/a/comments' }, response: { status: 200, body: { comment: { id: '<oid#1>' } } } },
      { request: { method: 'DELETE', path: '/api/articles/b/comments/<oid#1>' }, response: { status: 204 } },
    ],
    effects: { db: { articles: { added: [{ _id: '<oid#2>', comments: ['<oid#1>'], author: '<oid#3>' }, { _id: '<oid#4>', comments: [] }], removed: [], changed: [] }, users: { added: [{ _id: '<oid#3>' }], removed: [], changed: [] } } },
  };
  assert.deepEqual(danglingReferences(rec), [{ table: 'articles', field: 'comments', ref: '<oid#1>' }]);
  assert.match(digestRecording(rec), /⚠ referencia colgante: articles\.comments nombra <oid#1>/);
  // el comentario sigue en la base: no cuelga; y un id que la sonda nunca vio (seed) tampoco se acusa
  const kept = structuredClone(rec);
  kept.effects.db.comments = { added: [{ _id: '<oid#1>' }], removed: [], changed: [] };
  assert.deepEqual(danglingReferences(kept), []);
  const seed = structuredClone(rec);
  seed.steps[0].response.body = {};
  assert.deepEqual(danglingReferences(seed), []);
  // una fila borrada que otra sigue nombrando sí cuelga, aunque su id no saliera en ninguna respuesta
  seed.effects.db.comments = { added: [], removed: [{ _id: '<oid#1>' }], changed: [] };
  assert.deepEqual(danglingReferences(seed), [{ table: 'articles', field: 'comments', ref: '<oid#1>' }]);
});

test('el ancho corta cada línea con «…»', () => {
  const long = { ...update, steps: [{ request: { method: 'POST', path: '/x', body: { t: 'a'.repeat(500) } }, response: { status: 200, body: { t: 'b'.repeat(500) } } }], effects: {} };
  for (const line of digestRecording(long, { width: 80 }).split('\n')) assert.ok(line.length <= 80, line);
  assert.match(digestRecording(long, { width: 80 }), /…/);
});

test('las rondas en orden numérico, solo las pedidas, y una que falta se nombra', () => {
  const dir = legacyWith({ 'round-10': [{ ...update, id: 'R10-001' }], 'round-2': [{ ...update, id: 'R2-001' }, { ...update, id: 'R2-002' }] });
  assert.deepEqual(recordedRounds(path.join(dir, 'recordings')), ['round-2', 'round-10']);
  const all = digestRecordings(dir);
  assert.ok(all.indexOf('# round-2 (2 sondas)') < all.indexOf('# round-10 (1 sondas)'));
  assert.doesNotMatch(all, /characterization/);
  const one = digestRecordings(dir, { rounds: ['10'] });
  assert.match(one, /R10-001/);
  assert.doesNotMatch(one, /R2-001/);
  assert.equal(digestRecordings(dir), all, 'determinista');
  assert.throws(() => digestRecordings(dir, { rounds: ['3'] }), /no hay grabaciones de round-3.*hay: round-2, round-10/);
});
