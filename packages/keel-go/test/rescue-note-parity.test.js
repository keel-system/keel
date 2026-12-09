// G69 (corrida job-dispatch-cycles del 2026-12-08), en los cuatro generadores. La nota del rescate decía que un conflicto
// de versión es la carrera y el lote sigue, sin decir cómo se reconoce esa carrera ni qué hacer con los demás fallos: los
// cuatro agentes lo resolvieron distinto (catch de todo, con o sin log, o cortando el lote). La regla es neutral
// (keel-core/src/lib/gen/rescue-notes.js); aquí, que los cuatro la escriban con el nombre de la carrera en su lenguaje y
// con su forma de registrar.

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { loadService } from '@keel-system/keel-core';
import { RESCUE_FAILURE_MARKERS } from '@keel-system/keel-core/gen/rescue-notes';
import { planService as planGo } from '../src/scaffold/index.js';
import { planService as planDotnet } from '../../keel-dotnet/src/scaffold/index.js';
import { planService as planNest } from '../../keel-nest/src/scaffold/index.js';
import { planService as planSpring } from '../../keel-spring/src/scaffold/index.js';
import { FIXTURES_DIR } from './helpers/workspace.js';

const GENERATORS = {
  'keel-go': { plan: planGo, handler: /dispatch_jobs_command_handler\.go$/, conflict: 'errors.Is(err, domain.ErrConcurrentModification)', log: 'useCaseLogger(ctx)' },
  'keel-dotnet': { plan: planDotnet, handler: /DispatchJobsCommandHandler\.cs$/, conflict: 'una ConflictException con Code == "CONCURRENT_MODIFICATION"', log: 'ILogger<T>' },
  'keel-nest': { plan: planNest, handler: /dispatch-jobs-command-handler\.ts$/, conflict: "una ConflictException con code === 'CONCURRENT_MODIFICATION'", log: 'ApplicationLog' },
  'keel-spring': { plan: planSpring, handler: /DispatchJobsCommandHandler\.java$/, conflict: 'una ConflictException con getCode() "CONCURRENT_MODIFICATION"', log: 'Logger de slf4j' }
};
const DESIGNS = { 'job-dispatch-cycles': 'postgresql', 'job-dispatch-mongo': 'mongodb' };

for (const [generator, spec] of Object.entries(GENERATORS)) {
  for (const [name, database] of Object.entries(DESIGNS)) {
    test(`${generator} ${name}: la nota del rescate nombra la carrera y manda registrar los demás fallos`, () => {
      const { manifest, layers } = loadService(path.join(FIXTURES_DIR, name));
      const plan = spec.plan({ manifest, layers, workspace: FIXTURES_DIR, stack: { database } });
      const handler = plan.files.find((file) => spec.handler.test(file.path));
      assert.ok(handler, `${generator} ${name}: sin handler del barrido`);
      // Las notas van en comentarios partidos en líneas: se leen como una sola frase.
      const flat = String(handler.content).replace(/\n\s*(\/\/|\*|\/\/\/)\s*/g, ' ');
      for (const marker of RESCUE_FAILURE_MARKERS) assert.ok(flat.includes(marker), `${generator} ${name}: falta «${marker}»`);
      assert.ok(flat.includes(spec.conflict), `${generator} ${name}: no nombra la carrera como ${spec.conflict}`);
      assert.ok(flat.includes(spec.log), `${generator} ${name}: no dice con qué se registra (${spec.log})`);
      assert.doesNotMatch(flat, /cada save va en su try, y un conflicto de versión es la carrera/, 'queda la nota vieja');
    });
  }
}
