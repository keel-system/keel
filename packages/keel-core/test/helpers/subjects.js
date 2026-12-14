// El ÍNDICE de los sujetos compartidos: los diseños derivados de una fixture (`{ name, from, mutate }`) que viven en
// `*-designs.js` de este directorio para que los cuatro generadores midan el MISMO diseño. Existe porque el registro en
// cada generador era a mano, y un sujeto que solo recorría uno destapaba en otro el mismo defecto en una corrida: el
// relevo con enum (G29 en keel-dotnet, G32 en keel-nest), el log de application (G30, G34). Cada generador prueba, en su
// `test/subjects-registered.test.js`, que su red de COMPILACIÓN recorre todos los sujetos de aquí o dice por qué no
// (`SUBJECT_EXCLUSIONS` de su `test/helpers/workspace.js`).
//
// Un `*-designs.js` nuevo, o una lista nueva dentro de uno, entra aquí: `keel-core/test/subjects.test.js` recorre el
// directorio y falla con cualquier lista de sujetos que el índice no tenga. La matriz de formas (`shape-matrix.js`) entra
// igual: sus diseños son sujetos, generados en vez de escritos a mano.

import { CHILD_PAGE_DESIGNS } from './child-page-designs.js';
import { PUBLISHER_DESIGNS } from './publisher-designs.js';
import { MARKER_DESIGNS } from './marker-designs.js';
import { AGENT_SEARCH_DESIGNS } from './agent-search-designs.js';
import { CHILD_DEADLINE_DESIGNS } from './child-deadline-designs.js';
import { DEGRADE_ACTIVATION_DESIGNS } from './degrade-activation-designs.js';
import { KEY_REQUIRED_DESIGNS } from './key-required-designs.js';
import { MANUAL_TRIGGER_DESIGNS } from './manual-trigger-designs.js';
import { PRIVATE_READ_DESIGNS } from './private-read-designs.js';
import { CHILD_READ_SCOPE_DESIGNS } from './child-read-scope-designs.js';
import { BATCH_DESIGNS, BATCH_JOB_DESIGNS, BATCH_KEY_DESIGNS } from './batch-designs.js';
import { CHILD_CONDITIONAL_DESIGNS } from './child-conditional-designs.js';
import { CONDITIONAL_WRITE_DESIGNS } from './conditional-write-designs.js';
import { DATA_LIFECYCLE_DESIGNS, PERSONAL_TELEMETRY_DESIGN } from './data-lifecycle-designs.js';
import { ENTITY_CHECK_DESIGNS } from './entity-check-designs.js';
import { ENUM_KEY_DESIGNS } from './enum-key-designs.js';
import { ENUM_SHADOW_DESIGNS } from './enum-shadow-designs.js';
import { FINDER_DESIGNS, SEARCH_DESIGNS } from './finder-designs.js';
import { HISTORY_DESIGNS } from './history-designs.js';
import { IDENTITY_DESIGNS } from './identity-designs.js';
import { INTERNAL_UNIQUE_DESIGNS } from './internal-unique-designs.js';
import { OPTIONAL_VO_DESIGNS } from './optional-vo-designs.js';
import { PAYMENT_DOCUMENT_DESIGNS } from './payment-designs.js';
import { READ_SCOPE_DESIGNS } from './read-scope-designs.js';
import { SCHEDULED_OUTPUT_DESIGNS } from './scheduled-output-designs.js';
import { SHAPE_MATRIX_DESIGNS } from './shape-matrix.js';
import { NAME_COLLISION_DESIGNS } from './name-collision-designs.js';

/** Las listas del índice, por el nombre con que se exportan (lo que lee `subjects.test.js`). */
export const SUBJECT_LISTS = Object.freeze({
  AGENT_SEARCH_DESIGNS,
  CHILD_DEADLINE_DESIGNS,
  DEGRADE_ACTIVATION_DESIGNS,
  KEY_REQUIRED_DESIGNS,
  MARKER_DESIGNS,
  CHILD_PAGE_DESIGNS,
  PUBLISHER_DESIGNS,
  MANUAL_TRIGGER_DESIGNS,
  PRIVATE_READ_DESIGNS,
  CHILD_READ_SCOPE_DESIGNS,
  BATCH_DESIGNS,
  BATCH_JOB_DESIGNS,
  BATCH_KEY_DESIGNS,
  CHILD_CONDITIONAL_DESIGNS,
  CONDITIONAL_WRITE_DESIGNS,
  DATA_LIFECYCLE_DESIGNS,
  PERSONAL_TELEMETRY_DESIGN: [PERSONAL_TELEMETRY_DESIGN],
  ENTITY_CHECK_DESIGNS,
  ENUM_KEY_DESIGNS,
  ENUM_SHADOW_DESIGNS,
  FINDER_DESIGNS,
  SEARCH_DESIGNS,
  HISTORY_DESIGNS,
  IDENTITY_DESIGNS,
  INTERNAL_UNIQUE_DESIGNS,
  OPTIONAL_VO_DESIGNS,
  PAYMENT_DOCUMENT_DESIGNS,
  READ_SCOPE_DESIGNS,
  SCHEDULED_OUTPUT_DESIGNS,
  SHAPE_MATRIX_DESIGNS,
  NAME_COLLISION_DESIGNS
});

/** Todos los sujetos, cada uno con la lista de la que sale (`list`). */
export const SHARED_SUBJECTS = Object.freeze(
  Object.entries(SUBJECT_LISTS).flatMap(([list, designs]) => designs.map((design) => ({ ...design, list })))
);

/**
 * Los sujetos que un generador aún no recorre (`names`: los que ya trae a mano, con su adaptación) ni excluye. Cada
 * generador los añade a su corpus de compilación con su adaptación por defecto: un sujeto nuevo entra en los cuatro sin
 * tocarlos, y el que no compile en uno lo dice su red de sintaxis, no una corrida.
 */
export function subjectsBeyond(names, exclusions = {}) {
  const known = new Set(names);
  return SHARED_SUBJECTS.filter((subject) => !known.has(subject.name) && !(subject.name in exclusions));
}

/**
 * Lo que le falta a la red de un generador: los sujetos que ni recorre ni excluye con motivo, y las exclusiones que ya
 * no nombran ningún sujeto (o que nombran uno que sí recorre: una exclusión que miente).
 */
export function subjectCoverage(covered, exclusions = {}) {
  const coveredNames = new Set(covered);
  const names = new Set(SHARED_SUBJECTS.map((subject) => subject.name));
  const missing = SHARED_SUBJECTS
    .filter((subject) => !coveredNames.has(subject.name) && !(subject.name in exclusions))
    .map((subject) => `${subject.name} (${subject.list})`);
  const stale = Object.keys(exclusions).filter((name) => !names.has(name) || coveredNames.has(name));
  const unexplained = Object.entries(exclusions)
    .filter(([, reason]) => typeof reason !== 'string' || reason.trim().length < 20)
    .map(([name]) => name);
  return { missing, stale, unexplained };
}
