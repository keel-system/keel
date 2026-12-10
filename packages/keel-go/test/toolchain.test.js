// La toolchain de Go en un solo valor (G123). GO_TOOLCHAIN fija la del go.mod generado y la imagen de deploy/, y los
// sandboxes de la nube instalan GO_VERSION de provision-sandbox.sh: si divergen, las redes miden con otro Go que el de
// los proyectos, y govulncheck dice una cosa en la red y otra en la corrida.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GO_TOOLCHAIN } from '../src/lib/assets.js';
import { GOLANG_IMAGE } from '../src/scaffold/deploy.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

test('los sandboxes instalan la misma toolchain que fija el go.mod generado, y deploy/ usa su imagen', () => {
  const provision = fs.readFileSync(path.join(root, 'scripts', 'cloud-runs', 'provision-sandbox.sh'), 'utf8');
  assert.equal(/^GO_VERSION=(\S+)$/m.exec(provision)?.[1], GO_TOOLCHAIN);
  assert.equal(GOLANG_IMAGE, `docker.io/library/golang:${GO_TOOLCHAIN.replace(/^go/, '')}`);
});
