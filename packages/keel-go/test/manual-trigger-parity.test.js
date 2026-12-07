// G53 del inc. 7 de PLAN-ROBUSTEZ-GENERADORES.md, en los cuatro generadores sobre los sujetos dispatch-manual-trigger[-mongo]
// (keel-core/test/helpers/manual-trigger-designs.js): una operación con `schedule` y además endpoint. El endpoint despachaba
// la operación y esperaba la pasada entera, sin exclusión con el tick del cronómetro. Los agentes de spring y nest inventaron
// cada uno su exclusión en las corridas room-bookings (2026-12-06) y el de go se paró.
//
// Aquí, sin red: el endpoint ADELANTA el tick (la sentencia `trigger` de keel-core) y no despacha, el almacén del cronómetro
// de cada rama la implementa, y la nota del handler lo dice. Sin el endpoint nada cambia. Lo COMPILAN las redes de tipos de
// los cuatro sobre los sujetos; la sentencia la ejecuta timer-sql-check (`--sabotage=trigger-steals-lease`).

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { loadService } from '@keel-system/keel-core';
import { timerStatements } from '@keel-system/keel-core/gen/timer-store';
import { planService as planGo } from '../src/scaffold/index.js';
import { planService as planDotnet } from '../../keel-dotnet/src/scaffold/index.js';
import { planService as planNest } from '../../keel-nest/src/scaffold/index.js';
import { planService as planSpring } from '../../keel-spring/src/scaffold/index.js';
import { MANUAL_TRIGGER_DESIGNS } from '../../keel-core/test/helpers/manual-trigger-designs.js';
import { FIXTURES_DIR } from './helpers/workspace.js';

// Por generador: el borde, la llamada que adelanta el tick, el almacén del cronómetro y el handler del barrido.
const GENERATORS = {
  'keel-go': {
    plan: planGo,
    edge: /internal\/httpapi\/job_endpoints\.go$/,
    call: '.Trigger(r.Context(), "schedule:dispatchJobs")',
    store: /internal\/infrastructure\/(postgres|mongo)\/timers?\.go$/,
    handler: /dispatch_jobs_command_handler\.go$/
  },
  'keel-dotnet': {
    plan: planDotnet,
    edge: /JobV1Endpoints\.cs$/,
    call: '.Trigger(TimerKinds.ScheduleDispatchJobs, http.RequestAborted)',
    store: /Timers\/TimerStore\.cs$/,
    handler: /DispatchJobsCommandHandler\.cs$/
  },
  'keel-nest': {
    plan: planNest,
    edge: /job-v1-controller\.ts$/,
    call: 'this.timerStore.trigger(TimerKinds.SCHEDULE_DISPATCH_JOBS)',
    store: /(sql|mongo)-timer-store\.ts$/,
    handler: /dispatch-jobs-command-handler\.ts$/
  },
  'keel-spring': {
    plan: planSpring,
    edge: /JobV1Controller\.java$/,
    call: 'timerStore.trigger(TimerKinds.SCHEDULE_DISPATCH_JOBS)',
    store: /(Jdbc|Mongo)TimerStore\.java$/,
    handler: /DispatchJobsCommandHandler\.java$/
  }
};

const flat = (text) => text.replace(/\s*(\/\/\/?|\*)\s*/g, ' ').replace(/\s+/g, ' ');
const text = (file) => (typeof file.content === 'string' ? file.content : '');

function planOf(plan, design, mutate = design.mutate) {
  const service = loadService(path.join(FIXTURES_DIR, design.from));
  const layers = structuredClone(service.layers);
  mutate(layers);
  const document = layers.persistence?.default?.model === 'document';
  return plan({ manifest: service.manifest, layers, workspace: FIXTURES_DIR, stack: { database: document ? 'mongodb' : 'postgresql' }, acceptUnready: true }).files;
}

for (const [generator, spec] of Object.entries(GENERATORS)) {
  for (const design of MANUAL_TRIGGER_DESIGNS) {
    test(`${generator} (${design.name}): el endpoint del barrido adelanta su tick y no lo despacha (G53)`, () => {
      const files = planOf(spec.plan, design);
      const edge = files.find((file) => spec.edge.test(file.path));
      assert.ok(edge, `${generator}: no emite el borde`);
      assert.ok(text(edge).includes(spec.call), `${generator}: el endpoint no adelanta el tick`);
      assert.ok(!/DispatchJobsCommand|dispatchJobsCommand/.test(text(edge)), `${generator}: el endpoint sigue despachando el barrido`);

      const store = files.filter((file) => spec.store.test(file.path)).map(text).join('\n');
      assert.match(store, /trigger|Trigger/, `${generator}: el almacén del cronómetro no sabe adelantar un tick`);
      if (!design.name.endsWith('-mongo')) {
        // La sentencia de keel-core tal cual (los cuatro la escriben en una constante con las comillas de su lenguaje).
        assert.ok(store.includes(timerStatements('postgresql').trigger), `${generator}: el disparo no es la sentencia de keel-core`);
      } else {
        assert.match(store, /\$gt[\s\S]{0,40}\$due_at[\s\S]{0,40}\$\$NOW/, `${generator}: el filtro documental no exige que no haya vencido`);
        assert.match(store, /\$lt[\s\S]{0,40}\$claimed_until[\s\S]{0,40}\$\$NOW/, `${generator}: el filtro documental no respeta el arriendo`);
      }

      const handler = files.find((file) => spec.handler.test(file.path));
      assert.ok(handler, `${generator}: no emite el handler del barrido`);
      assert.match(flat(text(handler)), /no la despacha; adelanta su tick en el cronómetro y responde 204 en el acto/);
    });
  }

  test(`${generator}: sin el endpoint, el barrido no tiene disparo manual`, () => {
    const files = planOf(spec.plan, MANUAL_TRIGGER_DESIGNS[0], () => {});
    const edges = files.filter((file) => spec.edge.test(file.path)).map(text).join('\n');
    assert.ok(!edges.includes(spec.call), `${generator}: adelanta un tick que el diseño no expone`);
    const handler = files.find((file) => spec.handler.test(file.path));
    assert.ok(!flat(text(handler)).includes('Disparo manual'), `${generator}: la nota habla de un disparo que no existe`);
  });
}
