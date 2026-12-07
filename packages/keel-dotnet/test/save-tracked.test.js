// G54 del inc. 7 de PLAN-ROBUSTEZ-GENERADORES.md (corrida room-bookings-dotnet, 2026-12-06): el Save de una raíz releía el
// grafo con una consulta RASTREADA, y si la misma petición ya lo había cargado, EF devolvía esas instancias con los valores
// de entonces y comparaba contra ellos: el campo que vuelve a su valor viejo no se escribía y se perdía lo que otra
// escritura confirmó entretanto. El agente lo parcheó con ChangeTracker.Clear() dentro del Save generado.
//
// Aquí, sin SDK: Save suelta lo rastreado (ForgetTracked) justo antes de releer, en las dos ramas, y el sabotaje de
// db-check se sigue aplicando. Lo EJECUTA db-check (`_GuardarDosVecesEnUnaPeticion…`, `--sabotage=save-stale-tracked`).

import test from 'node:test';
import assert from 'node:assert/strict';
import { planFixture } from './helpers/workspace.js';
import { trackedProbeMember } from '../scripts/lib/db-probes.js';
import { repositoryRoots } from '../src/scaffold/repositories.js';

const SABOTAGE = /\n {16,20}ForgetTracked\(r => [^\n]*;/g;

function adapter(files, root) {
  return files.find((file) => file.path.endsWith(`Persistence/Repositories/${root}Repository.cs`)).content;
}

test('Save suelta del rastreador lo que la petición ya cargó, justo antes de releer, con versión y sin ella (G54)', async () => {
  // product-catalog: Product con bloqueo optimista. stock-reservation: alguna raíz sin él, si la hay; si no, la rama versionada.
  for (const name of ['product-catalog', 'job-dispatch', 'notification-mailer']) {
    const { model, files } = await planFixture(name);
    for (const root of repositoryRoots(model)) {
      const text = adapter(files, root.name);
      const id = root.idField?.name ? root.idField.name[0].toUpperCase() + root.idField.name.slice(1) : 'Id';
      assert.match(text, new RegExp(`ForgetTracked\\(r => r\\.${id} == entity\\.${id}\\);\\n\\s+(var )?row = await Graph\\(\\)\\.SingleOrDefaultAsync`), `${name}/${root.name}`);
      assert.match(text, /private void ForgetTracked\(Func<\w+Row, bool> match\)/, `${name}/${root.name}`);
      // Solo lo que no tiene cambios pendientes: lo añadido y aún sin guardar se queda.
      assert.match(text, /if \(entry\.State == EntityState\.Unchanged\)\s*\{\s*entry\.State = EntityState\.Detached;/);
      assert.ok(!text.includes('ChangeTracker.Clear()'), `${name}/${root.name}: suelta también lo pendiente`);
      // El sabotaje de db-check sigue encontrando la llamada.
      assert.ok(text.replace(SABOTAGE, '') !== text, `${name}/${root.name}: el sabotaje save-stale-tracked ya no se aplica`);
    }
  }
});

test('la sonda de db-check tiene con qué medir: un texto obligatorio que no es clave, en las raíces con bloqueo optimista', async () => {
  const { model } = await planFixture('product-catalog');
  const product = repositoryRoots(model).find((root) => root.name === 'Product');
  assert.equal(trackedProbeMember(model, product)?.name, 'name');
  const { model: dispatch } = await planFixture('job-dispatch');
  // Job no tiene un texto obligatorio que no sea clave: sin sonda, y el sabotaje no espera nada de él.
  assert.equal(trackedProbeMember(dispatch, repositoryRoots(dispatch)[0]), null);
});
