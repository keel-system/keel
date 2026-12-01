// Las sondas del RELEVO de un índice único condicionado sobre una HIJA (G12 de PLAN-CORRIDAS-PAYMENT-1130.md): el
// agregado se guarda con UN save, así que ningún handler puede ordenar las escrituras de sus hijas, y un índice parcial se
// comprueba fila a fila y no se puede diferir. Las mismas dos preguntas que hacen db-check de keel-nest, keel-dotnet y
// keel-go sobre el MISMO sujeto (keel-core/test/helpers/child-conditional-designs.js):
//
//   · la condición pasa de una hija a la otra y VUELVE, en un save cada vez: una de las dos promueve la hija que el motor
//     escribe antes, sea cual sea el orden de flush de Hibernate;
//   · entra una hija NUEVA con la condición mientras sale la que la tenía, en un save.
//
// Una clase JUnit que scripts/relief-check.js escribe dentro del proyecto generado (no forma parte de él), con el contexto
// entero del perfil `local` contra el motor real de infra/. Todo se construye por los constructores del dominio y se guarda
// por el PUERTO: lo que se mide es el save que emite build.

import { childReliefs } from '@keel-system/keel-core/gen';
import { constructorArgs } from './finder-probes.js';
import { domainMembers } from '../scaffold/entities.js';
import { screamingSnake } from './naming.js';

export const PACKAGE_LEAF = 'reliefcheck';
export const CLASS_NAME = 'ChildReliefCheckTest';

const capital = (name) => `${name[0].toUpperCase()}${name.slice(1)}`;
const decap = (name) => `${name[0].toLowerCase()}${name.slice(1)}`;

/** Los dos lados (Java) de la condición de un relevo, o null si no se sabe salir de ella. */
function sides(model, relief, use) {
  const field = relief.child.fields.find((candidate) => candidate.name === relief.field);
  if (field?.kind === 'enum') {
    const enumDef = model.enums.find((candidate) => candidate.name === field.namedType);
    const other = enumDef?.values.find((value) => value.constant !== relief.stored);
    if (!other) return null;
    use(field.namedType);
    return { inside: `${field.namedType}.${screamingSnake(String(relief.stored))}`, outside: `${field.namedType}.${other.constant}` };
  }
  return typeof relief.stored === 'boolean' ? { inside: String(relief.stored), outside: String(!relief.stored) } : null;
}

/** Las raíces del modelo con algún relevo que la sonda sabe ejercitar. */
export function reliefRoots(model) {
  return model.entities.filter((entity) => entity.persisted && entity.isAggregateRoot && childReliefs(model, entity).length > 0);
}

/**
 * La clase de prueba. `packages`: port (por raíz), adapters (por raíz: el repositorio de Spring Data), errors y types (el
 * paquete de cada tipo del dominio por nombre). `overrides`: por entidad, el literal Java de los campos cuyo formato no sabe
 * fabricar `sampleFor`.
 */
export function reliefTestClass(model, { packages, properties = [], doubles = [], overrides = {} }) {
  const imports = new Set([
    'java.math.BigDecimal',
    'java.time.Instant',
    'java.time.LocalDate',
    'java.util.ArrayList',
    'java.util.List',
    'java.util.UUID',
    'org.junit.jupiter.api.Test',
    'org.springframework.beans.factory.annotation.Autowired',
    'org.springframework.boot.test.context.SpringBootTest',
    'org.springframework.test.context.ActiveProfiles',
    'static org.junit.jupiter.api.Assertions.assertEquals'
  ]);
  const use = (name) => imports.add(`${packages.types[name]}.${name}`);
  const fields = [];
  const tests = [];
  let seed = 41;
  for (const root of reliefRoots(model)) {
    use(root.name);
    imports.add(`${packages.port[root.name]}.${root.name}Repository`);
    const port = `${decap(root.name)}Repository`;
    fields.push(`    @Autowired\n    private ${root.name}Repository ${port};`);
    const rootMembers = domainMembers(model, root);
    const locked = root.usesOptimisticLocking && !root.declaresLockVersion;
    for (const relief of childReliefs(model, root)) {
      const literals = sides(model, relief, use);
      if (!literals) continue;
      const child = relief.child;
      use(child.name);
      const getter = (local, name) => `${local}.get${capital(name)}()`;
      const childMembers = domainMembers(model, child);
      // Una hija como otra con el campo de la condición cambiado (los demás, por sus getters).
      const childWith = (local, value) =>
        `new ${child.name}(${childMembers.map((member) => (member.name === relief.field ? value : getter(local, member.name))).join(', ')})`;
      // La raíz leída con otras hijas, y la versión que leyó.
      const rootWith = (local, children) =>
        `new ${root.name}(${[...rootMembers.map((member) => (member.name === relief.collection ? children : getter(local, member.name))), ...(locked ? [getter(local, 'lockVersion')] : [])].join(', ')})`;
      const freshChild = (value) => `new ${child.name}(${constructorArgs(model, child, seed++, { ...(overrides[child.name] ?? {}), [relief.field]: value, [relief.idName]: 'UUID.randomUUID()' }, { enum: use, type: use }).join(', ')})`;
      const freshRoot = (children) => `new ${root.name}(${constructorArgs(model, root, seed++, { ...(overrides[root.name] ?? {}), [relief.collection]: children, [root.idField?.name ?? 'id']: 'UUID.randomUUID()' }, { enum: use, type: use }).join(', ')})`;
      const idGetter = `get${capital(relief.idName)}`;
      const rootId = `get${capital(root.idField?.name ?? 'id')}`;
      const collection = `get${capital(relief.collection)}`;
      const holders = (local) => `${local}.${collection}().stream().filter(item -> java.util.Objects.equals(${getter('item', relief.field)}, ${literals.inside})).map(item -> item.${idGetter}()).toList()`;
      const label = `relevo${root.name}${capital(relief.collection)}${capital(relief.field)}`;
      tests.push(`    // La condición pasa de una hija a la otra y vuelve: una de las dos promueve la que el motor escribe antes.
    @Test
    void ${label}_pasaDeUnaHijaAOtraYVuelve() {
        ${root.name} saved = ${port}.save(${freshRoot(`List.of(${freshChild(literals.inside)}, ${freshChild(literals.outside)})`)});
        UUID holder = ${holders('saved')}.getFirst();
        UUID target = saved.${collection}().stream().map(item -> item.${idGetter}()).filter(id -> !id.equals(holder)).findFirst().orElseThrow();
        for (UUID next : List.of(target, holder)) {
            ${root.name} before = ${port}.findById(saved.${rootId}()).orElseThrow();
            List<${child.name}> children = new ArrayList<>();
            for (${child.name} item : before.${collection}()) {
                children.add(${childWith('item', `item.${idGetter}().equals(next) ? ${literals.inside} : ${literals.outside}`)});
            }
            ${port}.save(${rootWith('before', 'children')});
            ${root.name} after = ${port}.findById(saved.${rootId}()).orElseThrow();
            assertEquals(List.of(next), ${holders('after')});
        }
    }`);
      tests.push(`    // Entra una hija NUEVA con la condición mientras sale la que la tenía, en un save.
    @Test
    void ${label}_entraUnaHijaNuevaMientrasSaleLaAnterior() {
        ${root.name} saved = ${port}.save(${freshRoot(`List.of(${freshChild(literals.inside)}, ${freshChild(literals.outside)})`)});
        ${root.name} before = ${port}.findById(saved.${rootId}()).orElseThrow();
        ${child.name} fresh = ${freshChild(literals.inside)};
        List<${child.name}> children = new ArrayList<>();
        children.add(fresh);
        for (${child.name} item : before.${collection}()) {
            children.add(${childWith('item', literals.outside)});
        }
        ${port}.save(${rootWith('before', 'children')});
        ${root.name} after = ${port}.findById(saved.${rootId}()).orElseThrow();
        assertEquals(List.of(fresh.${idGetter}()), ${holders('after')});
    }`);
    }
  }
  if (doubles.length > 0) imports.add('org.springframework.test.context.bean.override.mockito.MockitoBean');
  for (const double of doubles) {
    imports.add(double.fqn);
    fields.push(`    @MockitoBean\n    private ${double.type} ${decap(double.type)};`);
  }
  return `package ${model.service.basePackage}.${PACKAGE_LEAF};

${[...imports].sort().map((entry) => `import ${entry};`).join('\n')}

/**
 * El relevo de un índice único condicionado sobre una hija (G12) contra lo que emitió build y el motor real de infra/. Lo
 * escribe scripts/relief-check.js desde src/lib/child-relief-probes.js: no es parte del proyecto.
 */
@SpringBootTest(properties = {
${['"scheduling.enabled=false"', ...properties].map((property) => `        ${property}`).join(',\n')}
})
@ActiveProfiles("local")
class ${CLASS_NAME} {

${fields.join('\n\n')}

${tests.join('\n\n')}
}
`;
}
