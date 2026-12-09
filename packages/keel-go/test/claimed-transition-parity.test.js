// G68 (corrida job-dispatch-cycles del 2026-12-08), en los cuatro generadores. El barrido dispatchJobs declara
// `queued → running`, y esa transición la aplica el reclamo de cola generado en su propio UPDATE. Build pedía aun así en
// la entidad «TODO (agente): método semántico QUEUED → RUNNING» y, en la nota del handler, que la aplicara el método
// semántico: los cuatro agentes escribieron un método que nadie llama. Lo neutral está en
// keel-core/src/lib/gen/claimed-transitions.js; aquí, que los cuatro lo pongan en su sitio, y que lo demás no cambie.

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { loadService } from '@keel-system/keel-core';
import { planService as planGo } from '../src/scaffold/index.js';
import { planService as planDotnet } from '../../keel-dotnet/src/scaffold/index.js';
import { planService as planNest } from '../../keel-nest/src/scaffold/index.js';
import { planService as planSpring } from '../../keel-spring/src/scaffold/index.js';
import { FIXTURES_DIR } from './helpers/workspace.js';

// Por generador: la entidad Job, el handler del barrido y si ese handler lleva la línea «Transición:» (keel-spring no).
const GENERATORS = {
  'keel-go': { plan: planGo, entity: /internal\/domain\/job_behavior\.go$/, handler: /dispatch_jobs_command_handler\.go$/, notes: true },
  'keel-dotnet': { plan: planDotnet, entity: /Aggregate\/Job\.cs$/, handler: /DispatchJobsCommandHandler\.cs$/, notes: true },
  'keel-nest': { plan: planNest, entity: /domain\/aggregate\/job\.ts$/, handler: /dispatch-jobs-command-handler\.ts$/, notes: true },
  'keel-spring': { plan: planSpring, entity: /domain\/aggregate\/Job\.java$/, handler: /DispatchJobsCommandHandler\.java$/, notes: false }
};

const DESIGNS = { 'job-dispatch-cycles': 'postgresql', 'job-dispatch-mongo': 'mongodb' };

function files(generator, name) {
  const { manifest, layers } = loadService(path.join(FIXTURES_DIR, name));
  const plan = GENERATORS[generator].plan({ manifest, layers, workspace: FIXTURES_DIR, stack: { database: DESIGNS[name] } });
  const find = (pattern) => {
    const file = plan.files.find((candidate) => pattern.test(candidate.path));
    assert.ok(file, `${generator} ${name}: no emite ${pattern}`);
    return file.content;
  };
  return { entity: find(GENERATORS[generator].entity), handler: find(GENERATORS[generator].handler) };
}

for (const generator of Object.keys(GENERATORS)) {
  for (const name of Object.keys(DESIGNS)) {
    test(`${generator} ${name}: la transición del reclamo de cola no pide método semántico, y las demás sí`, () => {
      const { entity, handler } = files(generator, name);
      assert.doesNotMatch(entity, /TODO \(agente\): método semántico QUEUED → RUNNING/);
      assert.match(entity, /QUEUED → RUNNING: la aplica el reclamo claimForDispatchJobsRunning \(dispatchJobs\) .*No lleva método semántico/);
      // La que no reclama nadie sigue siendo del dominio.
      assert.match(entity, /TODO \(agente\): método semántico RUNNING → \w+ \(lo ejecuta (completeJob|dispatchJobs)\)/);
      if (GENERATORS[generator].notes) {
        const flat = handler.replace(/\n\s*(\/\/|\*)\s*/g, ' ');
        assert.match(flat, /Transición: Job queued → running\. La aplica el RECLAMO claimForDispatchJobsRunning/);
        assert.doesNotMatch(flat, /Transición: Job queued → running\. La aplica el método semántico/);
      }
    });
  }
}
