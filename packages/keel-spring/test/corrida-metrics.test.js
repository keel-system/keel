// La métrica de corrida (R8): la huella del agente y la serie entre corridas.
//
// La huella se mide sobre un proyecto GENERADO de verdad, no sobre un manifiesto fabricado: lo que
// importa es que el digest con el que build registra un archivo sea el mismo con el que la métrica
// lo relee. Con dos funciones de digest distintas, todo saldría «reescrito» y la serie mediría ruido.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadService } from '@keel-system/keel-core';
import { scaffoldService } from '../src/scaffold/index.js';
import { audit, extendsAtMemberLevel, withoutConstructors, footprint, footprintOf, keepsBuildOutsideHoles, keepsEveryLine, loadDigestViews, byDirectory, parseCorrida, series, verdict } from '../src/lib/corrida-metrics.js';
import { AGENT_HOLE, GENERATOR_GAPS_FILE } from '@keel-system/keel-core/gen/footprint-gate';
import { scaffoldService as scaffoldGo } from '../../keel-go/src/scaffold/index.js';
import { tmpDir } from './helpers/tmp.js';
import { FIXTURES_DIR } from './helpers/workspace.js';

function generated() {
  const { manifest, layers } = loadService(path.join(FIXTURES_DIR, 'payout-runs'));
  const workspace = tmpDir('keel-corrida-metrics-');
  const result = scaffoldService({ manifest, layers, workspace, force: true, stack: { database: 'postgresql', broker: null } });
  const project = path.join(workspace, result.outDir);
  // El snapshot del diseño lo escribe el comando build, no scaffoldService: la auditoría regenera desde él.
  fs.cpSync(path.join(FIXTURES_DIR, 'payout-runs'), path.join(project, 'specs'), { recursive: true });
  return project;
}

test('recién generado, la huella es cero: todo lo registrado sigue intacto', () => {
  const project = generated();
  const result = footprint(project);
  assert.ok(result.registered > 50, `pocos archivos registrados: ${result.registered}`);
  assert.equal(result.intact, result.registered - result.adopted);
  assert.deepEqual(result.rewritten, []);
  assert.deepEqual(result.deleted, []);
});

test('lo que el agente reescribe y lo que borra se cuenta aparte, y lo añadido no cuenta', () => {
  const project = generated();
  const manifest = JSON.parse(fs.readFileSync(path.join(project, 'keel-generated.json'), 'utf8'));
  const [touched, removed] = Object.keys(manifest.files).filter((file) => file.endsWith('.java'));
  fs.appendFileSync(path.join(project, touched), '\n// el agente completó un TODO\n');
  fs.rmSync(path.join(project, removed));
  fs.writeFileSync(path.join(project, 'src', 'NuevoDelAgente.java'), 'class NuevoDelAgente {}\n');

  const result = footprint(project);
  assert.deepEqual(result.rewritten, [touched]);
  assert.deepEqual(result.deleted, [removed]);
  assert.equal(result.intact, result.registered - result.adopted - 2);
  assert.deepEqual(byDirectory(result.rewritten), [[path.posix.dirname(touched), [path.posix.basename(touched)]]]);
});

// Las VISTAS del generador que firma el manifiesto: keel-go registra su go.mod sin lo que añade `go mod tidy`, el
// paso que su propio build prescribe, y la huella tiene que releerlo igual o se lo atribuye al agente en cada corrida
// (pasó en la 7d de keel-go: 8 reescritos, uno de ellos de tidy).
test('la huella usa las vistas del generador que firmó el manifiesto', async () => {
  const { manifest, layers } = loadService(path.join(FIXTURES_DIR, 'product-catalog'));
  const workspace = tmpDir('keel-corrida-metrics-go-');
  const project = path.join(workspace, scaffoldGo({ manifest, layers, workspace, force: true }).outDir);
  const goMod = path.join(project, 'go.mod');
  const tidied = fs.readFileSync(goMod, 'utf8').replace('\ntool (', '\nrequire (\n\tgolang.org/x/text v0.43.0 // indirect\n)\n\ntool (');
  fs.writeFileSync(goMod, tidied);

  assert.deepEqual((await footprintOf(project)).rewritten, []);
  assert.deepEqual(footprint(project).rewritten, ['go.mod'], 'sin las vistas, tidy cuenta como el agente');
});

test('un generador sin vistas, o una firma que no es de un generador, compara los bytes tal cual', async () => {
  assert.equal(await loadDigestViews('keel-spring@0.1.6'), null);
  assert.equal(await loadDigestViews(null), null);
  assert.equal(await loadDigestViews('otra-cosa'), null);
  assert.deepEqual(Object.keys(await loadDigestViews('keel-go@0.1.0')), ['go.mod']);
});

const corrida = ({ listo, huella, huecos, gaps = [], extra = {} }) =>
  [
    '# Corrida',
    '',
    '| | |',
    '|---|---|',
    '| Diseño | `x` v1.0.0 |',
    ...(listo ? [`| Diseño listo al generar | ${listo} |`] : []),
    ...(huella ? [`| Huella del agente | ${huella} |`] : []),
    ...(huecos ? [`| Huecos del diseño | ${huecos} |`] : []),
    ...Object.entries(extra).map(([label, value]) => `| ${label} | ${value} |`),
    '',
    ...(gaps.length ? ['## designGaps', '', ...gaps.map((key) => `- \`${key}\` — algo que el diseño no dijo`), ''] : []),
    '## Otra sección',
    '',
    '- `no-es-un-gap` — una viñeta fuera de la sección no cuenta'
  ].join('\n');

test('una corrida se lee por sus etiquetas fijas, y lo que no midió sale null, no cero', () => {
  const lista = parseCorrida('a', corrida({ listo: 'sí', huella: '100 archivos registrados por `build`, 0 adoptados, **7 reescritos**, 1 borrados', huecos: '2 en design-gaps.yaml' }));
  assert.equal(lista.ready, true);
  assert.equal(lista.acceptedUnready, false);
  assert.equal(lista.rewritten, 7);
  assert.equal(lista.deleted, 1);
  assert.equal(lista.registered, 100);
  assert.equal(lista.designGaps, 2);

  const antigua = parseCorrida('b', corrida({ listo: 'anterior a la puerta (paso 10)' }));
  assert.equal(antigua.ready, null);
  assert.equal(antigua.rewritten, null, 'una corrida que no midió la huella no tiene huella cero');

  const rodeada = parseCorrida('c', corrida({ listo: 'no, con --accept-unready (flow-review, review)' }));
  assert.equal(rodeada.ready, false);
  assert.equal(rodeada.acceptedUnready, true);
});

test('la serie cuenta el uso de --accept-unready y encuentra los designGap repetidos', () => {
  const dir = tmpDir('keel-corrida-series-');
  fs.writeFileSync(path.join(dir, '2026-01-01-a.md'), corrida({ listo: 'sí', gaps: ['orden-callback', 'solo-en-a'] }));
  fs.writeFileSync(path.join(dir, '2026-01-02-b.md'), corrida({ listo: 'no, con --accept-unready (gaps)', gaps: ['orden-callback'] }));
  fs.writeFileSync(path.join(dir, 'README.md'), '| Diseño listo al generar | no, con --accept-unready |');

  const result = series(dir);
  assert.deepEqual(result.corridas.map((entry) => entry.name), ['2026-01-01-a', '2026-01-02-b'], 'el README no es una corrida');
  assert.equal(result.acceptedUnready, 1);
  assert.deepEqual(result.repeated, [['orden-callback', ['2026-01-01-a', '2026-01-02-b']]]);
});

// ─── El plan de validación de R8: etiquetas nuevas y el veredicto de H1 ─────────────
//
// Los criterios se fijaron antes de correr (recomendaciones-diseno.md § R8). Estos casos atan el
// veredicto a ellos: si alguien los afloja en el código, cae aquí y no en la lectura de la serie.

const medida = (name, { huecos = '0', agujeros = '0', careo = '9→3→0', listo = 'sí', gaps = [], papel } = {}) =>
  parseCorrida(
    name,
    corrida({
      listo,
      huecos,
      gaps,
      extra: {
        'Agujeros de la puerta': agujeros,
        'Huecos del generador': '2',
        'Coste del diseño': `careo ${careo}; barrido 12; revisión 3`,
        ...(papel ? { Papel: papel } : {})
      }
    })
  );

test('las etiquetas nuevas se leen, y en una corrida vieja salen null', () => {
  const nueva = medida('2026-10-01-x-r8', { careo: '13→6→0', papel: 'Control' });
  assert.equal(nueva.gateHoles, 0);
  assert.equal(nueva.generatorGaps, 2);
  assert.deepEqual(nueva.careoPasses, [13, 6, 0]);
  assert.equal(nueva.role, 'control');

  const vieja = parseCorrida('2026-09-01-y', corrida({ listo: 'sí' }));
  assert.equal(vieja.gateHoles, null);
  assert.equal(vieja.careoPasses, null);
  assert.equal(vieja.role, null);
});

test('H1: robusta con tres corridas de medición limpias; el control y las antiguas no cuentan', () => {
  const corridas = [
    parseCorrida('2026-09-20-antigua', corrida({ listo: 'anterior a la puerta', huecos: '10' })),
    medida('2026-10-01-mailer-r8', { huecos: '5', papel: 'control' }),
    medida('2026-10-02-a-r8'),
    medida('2026-10-03-b-r8', { huecos: '1', gaps: ['uno'] }),
    medida('2026-10-04-c-r8')
  ];
  assert.deepEqual(verdict(corridas), { status: 'robusta', measured: 3, reasons: [] });
  // Con dos, todavía no hay veredicto.
  assert.equal(verdict(corridas.slice(0, 4)).status, 'en-curso');
});

test('H1: una corrida superada no cuenta, ni para bien ni para mal', () => {
  // La regla de parada temprana: el agujero de la corrida repetida no refuta H1 si la repetición,
  // hecha con el método corregido, sale limpia. Y una superada sin sustituta deja la cuenta corta.
  const conAgujero = medida('2026-10-02-a-r8', { huecos: '2', agujeros: '2', gaps: ['x', 'y'], papel: 'superada — repetida en 2026-10-05-a-r8' });
  assert.equal(conAgujero.role, 'superada');
  const limpias = [medida('2026-10-03-b-r8'), medida('2026-10-04-c-r8')];
  assert.equal(verdict([conAgujero, ...limpias]).status, 'en-curso');
  assert.deepEqual(verdict([conAgujero, ...limpias, medida('2026-10-05-a-r8')]), { status: 'robusta', measured: 3, reasons: [] });
});

test('H1: no robusta por un agujero de la puerta, por un repetido o por --accept-unready', () => {
  const base = [medida('2026-10-02-a-r8'), medida('2026-10-03-b-r8'), medida('2026-10-04-c-r8')];
  const conAgujero = [...base.slice(0, 2), medida('2026-10-04-c-r8', { huecos: '1', agujeros: '1' })];
  assert.equal(verdict(conAgujero).status, 'no-robusta');
  assert.match(verdict(conAgujero).reasons.join('\n'), /agujero/);

  const repetido = [medida('2026-10-02-a-r8', { huecos: '1', gaps: ['k'] }), medida('2026-10-03-b-r8', { huecos: '1', gaps: ['k'] }), base[2]];
  assert.match(verdict(repetido).reasons.join('\n'), /repetido 'k'/);

  const rodeada = [...base.slice(0, 2), medida('2026-10-04-c-r8', { listo: 'no, con --accept-unready (gaps)' })];
  assert.equal(verdict(rodeada).status, 'no-robusta');
});

test('H1: no robusta si hay huecos en dos corridas o el careo no converge; en curso si falta medir', () => {
  const dosConHuecos = [medida('2026-10-02-a-r8', { huecos: '1', gaps: ['a'] }), medida('2026-10-03-b-r8', { huecos: '1', gaps: ['b'] }), medida('2026-10-04-c-r8')];
  assert.equal(verdict(dosConHuecos).status, 'no-robusta');

  const sinConverger = [medida('2026-10-02-a-r8', { careo: '5→8→2' }), medida('2026-10-03-b-r8'), medida('2026-10-04-c-r8')];
  assert.match(verdict(sinConverger).reasons.join('\n'), /no convergió/);

  const sinClasificar = [
    parseCorrida('2026-10-02-a-r8', corrida({ listo: 'sí', huecos: '0' })),
    medida('2026-10-03-b-r8'),
    medida('2026-10-04-c-r8')
  ];
  const pendiente = verdict(sinClasificar);
  assert.equal(pendiente.status, 'en-curso');
  assert.match(pendiente.reasons.join('\n'), /sin clasificar/);
});

// La AUDITORÍA (plan de robustez, inc. 5): la huella juzgada con las reglas de la puerta del proyecto, regenerando con el
// planService del generador que firmó el manifiesto. Cada grupo con el cambio que lo produce, y lo declarado en
// generator-gaps.yaml deja de ser rojo.
test('la auditoría clasifica cada reescrito por lo que le dejó build', async () => {
  const project = generated();
  const manifest = JSON.parse(fs.readFileSync(path.join(project, 'keel-generated.json'), 'utf8'));
  const files = Object.keys(manifest.files);
  const read = (file) => fs.readFileSync(path.join(project, file), 'utf8');
  const withHole = files.find((file) => file.endsWith('.java') && read(file).includes(AGENT_HOLE));
  const port = files.find((file) => /\/domain\/repository\/[^/]+Repository\.java$/.test(file) && !read(file).includes(AGENT_HOLE));
  const otherPort = files.find((file) => file !== port && /\/infrastructure\/persistence\/repositories\/[^/]+RepositoryImpl\.java$/.test(file) && !read(file).includes(AGENT_HOLE));
  const sealed = files.find((file) => file.endsWith('Application.java'));
  const removed = 'infra/check-logging.sh';
  assert.ok(withHole && port && otherPort && sealed && files.includes(removed), 'la fixture ya no tiene la forma que mide la prueba');

  fs.writeFileSync(path.join(project, withHole), read(withHole).replace(AGENT_HOLE, 'hecho'));
  fs.writeFileSync(path.join(project, port), read(port).replace(/\n}\s*$/, '\n  long countAll();\n}\n').replace(/^package .*;\n/m, (line) => `${line}\nimport java.util.List;\n`));
  fs.writeFileSync(path.join(project, otherPort), read(otherPort).replace(/\{\n/, '{ // cambiado\n'));
  fs.appendFileSync(path.join(project, sealed), '\n// el agente tocó un archivo completo\n');
  fs.rmSync(path.join(project, removed));

  let result = (await audit(project)).audit;
  assert.deepEqual(result.rewritten.withHoles, [withHole]);
  assert.deepEqual(result.rewritten.extended, [port], 'añadir un método y su import es ampliar');
  assert.deepEqual(result.rewritten.reshaped, [{ path: otherPort, declared: false }]);
  assert.deepEqual(result.rewritten.sealed, [{ path: sealed, declared: false }]);
  assert.deepEqual(result.deleted.sealed, [{ path: removed, declared: false }]);
  assert.deepEqual(result.rewritten.unjudged, []);
  assert.deepEqual(result.red, [otherPort, removed, sealed].sort());

  fs.writeFileSync(
    path.join(project, GENERATOR_GAPS_FILE),
    `generator: x\ngaps:\n  - file: ${sealed}\n    missing: a\n    change: b\n`
  );
  result = (await audit(project)).audit;
  assert.deepEqual(result.rewritten.sealed, [{ path: sealed, declared: true }]);
  assert.deepEqual(result.red, [otherPort, removed].sort(), 'lo declarado deja de ser rojo; lo demás sigue');
});

test('la auditoría no juzga lo que el generador de hoy ya no emite igual', async () => {
  const project = generated();
  const manifestFile = path.join(project, 'keel-generated.json');
  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  const sealed = Object.keys(manifest.files).find((file) => file.endsWith('Application.java'));
  manifest.files[sealed] = '0'.repeat(64);
  fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 2));
  const result = (await audit(project)).audit;
  assert.deepEqual(result.rewritten.unjudged, [{ path: sealed, holesToday: false }]);
  assert.deepEqual(result.red, []);
});

test('ampliar es conservar cada línea de build en orden, sin contar los imports ni el cuerpo vacío de Go', () => {
  assert.equal(keepsEveryLine('a\nb\n', 'a\nx\nb\ny\n'), true);
  assert.equal(keepsEveryLine('a\nb\n', 'b\na\n'), false);
  assert.equal(keepsEveryLine('a\r\nb\r\n', 'a\nb\n'), true);
  assert.equal(keepsEveryLine("import { A } from 'a';\nclass X {}\n", "import { A, B } from 'a';\nclass X {}\n"), true);
  assert.equal(
    keepsEveryLine('package domain\n\ntype Q interface{}\n', 'package domain\n\nimport (\n\t"context"\n)\n\ntype Q interface {\n\tFind(ctx context.Context) error\n}\n'),
    true
  );
});

test('ampliar es añadir MIEMBROS: una línea dentro de un método de build lo reforma, aunque no borre nada (G54)', () => {
  // La corrida room-bookings-dotnet: un ChangeTracker.Clear() dentro del Save generado pasaba por «ampliado».
  const save = 'public sealed class RoomRepository\n{\n    public async Task Save(Room room)\n    {\n        var row = await Load();\n        Apply(row);\n    }\n}\n';
  assert.equal(extendsAtMemberLevel(save, save.replace('        var row', '        db.ChangeTracker.Clear();\n        var row')), false);
  assert.equal(extendsAtMemberLevel(save, save.replace('    }\n}', '    }\n\n    public Task<int> Count()\n    {\n        return Task.FromResult(0);\n    }\n}')), true);
  // Un javadoc con {@code x} no abre ningún bloque: el método nuevo del puerto sigue siendo un miembro.
  const port = 'public interface RoomRepository {\n    /** Carga por {@code id}. */\n    Room load(UUID id);\n}\n';
  assert.equal(extendsAtMemberLevel(port, port.replace('}\n', '\n    /** Las de {@code from}. */\n    List<Room> since(Instant from);\n}\n')), true);
  // Go: un método más en la interfaz es un miembro; una línea en el cuerpo de una función de build, no.
  const go = 'package domain\n\ntype Q interface {\n\tFind(ctx context.Context) error\n}\n\nfunc load() error {\n\treturn nil\n}\n';
  assert.equal(extendsAtMemberLevel(go, go.replace('\tFind(ctx context.Context) error\n', '\tFind(ctx context.Context) error\n\tCount(ctx context.Context) int\n')), true);
  assert.equal(extendsAtMemberLevel(go, go.replace('\treturn nil\n', '\tlog.Print("x")\n\treturn nil\n')), false);
  // TypeScript: un campo en la clase es un miembro; una asignación en el constructor de build, no.
  const ts = 'export class Dto {\n  readonly id: string;\n  constructor(props: { readonly id: string }) {\n    this.id = props.id;\n  }\n}\n';
  assert.equal(extendsAtMemberLevel(ts, ts.replace('  readonly id: string;\n', '  readonly id: string;\n  readonly roomId: string;\n')), true);
  assert.equal(extendsAtMemberLevel(ts, ts.replace('    this.id = props.id;\n', '    this.id = props.id;\n    this.roomId = props.id;\n')), false);
  // Lo que no es código (el README) no tiene bloques: todo lo añadido es ampliar.
  assert.equal(extendsAtMemberLevel('# Servicio\n\nTexto.\n', '# Servicio\n\nTexto.\n\n## Más\n'), true);
});

test('un archivo ampliable al que el agente inyecta una dependencia en el constructor sigue siendo ampliado (calendar-bookings-mongo)', () => {
  // La corrida spring de calendar-bookings-mongo: RoomRepositoryImpl ganó MongoTemplate en el constructor para una consulta
  // de negocio, y audit lo daba por «reformado» y en rojo.
  const extended = (before, after) => {
    const [base, now] = [withoutConstructors(before), withoutConstructors(after)];
    return keepsEveryLine(base, now) && extendsAtMemberLevel(base, now);
  };
  const java = [
    'public class RoomRepositoryImpl implements RoomRepository {',
    '    private final RoomMongoRepository rooms;',
    '',
    '    public RoomRepositoryImpl(RoomMongoRepository rooms) {',
    '        this.rooms = rooms;',
    '    }',
    '',
    '    public Room save(Room room) {',
    '        return rooms.save(room);',
    '    }',
    '}',
    ''
  ].join('\n');
  const wired = java
    .replace('    private final RoomMongoRepository rooms;\n', '    private final RoomMongoRepository rooms;\n    private final MongoTemplate mongo;\n')
    .replace('(RoomMongoRepository rooms) {\n        this.rooms = rooms;\n', '(RoomMongoRepository rooms, MongoTemplate mongo) {\n        this.rooms = rooms;\n        this.mongo = mongo;\n')
    .replace('    }\n}\n', '    }\n\n    public List<Room> outdated() {\n        return mongo.findAll(Room.class);\n    }\n}\n');
  assert.equal(extended(java, wired), true);
  // Sin eximir el constructor, el mismo cambio salía reformado.
  assert.equal(keepsEveryLine(java, wired) && extendsAtMemberLevel(java, wired), false);
  // Y cambiar un método de build sigue siendo reformar, aunque también se cablee el constructor.
  assert.equal(extended(java, wired.replace('        return rooms.save(room);', '        mongo.save(room);\n        return rooms.save(room);')), false);
  // La firma partida en varias líneas (TypeScript) también es constructor.
  const ts = 'export class Repo implements Port {\n  constructor(\n    private readonly rooms: Rooms\n  ) {}\n\n  save(room: Room) {\n    return this.rooms.save(room);\n  }\n}\n';
  const tsWired = ts.replace('    private readonly rooms: Rooms\n', '    private readonly rooms: Rooms,\n    private readonly db: Db\n');
  assert.equal(extended(ts, tsWired), true);
});

test('en un archivo con hueco, el agente rellena el hueco y cablea el constructor, pero no cambia otro método de build (G121)', () => {
  // La tanda de purchase-orders: el arreglo de G120 dentro de ensureInvariants() pasó por «con hueco», porque el archivo
  // llevaba un TODO en otro método.
  const java = [
    'public class PurchaseOrder {',
    '    private BigDecimal total;',
    '',
    '    public PurchaseOrder(UUID id) {',
    '        this.id = id;',
    '    }',
    '',
    '    public void ensureInvariants() {',
    '        if (decimalOf(total).compareTo(limit) > 0) {',
    '            throw new OrderOverCreditLimitError();',
    '        }',
    '    }',
    '',
    '    public void addLine(OrderLine line) {',
    '        // TODO (agente): la regla de negocio.',
    '        throw new UnsupportedOperationException();',
    '    }',
    '}',
    ''
  ].join('\n');
  const filled = java.replace('        // TODO (agente): la regla de negocio.\n        throw new UnsupportedOperationException();', '        lines.add(line);');
  assert.equal(keepsBuildOutsideHoles(java, filled), true, 'rellenar el hueco');
  const wired = filled.replace('    public PurchaseOrder(UUID id) {\n        this.id = id;', '    public PurchaseOrder(UUID id, Clock clock) {\n        this.id = id;\n        this.clock = clock;');
  assert.equal(keepsBuildOutsideHoles(java, wired), true, 'cablear el constructor');
  const member = filled.replace('\n}\n', '\n\n    public int size() {\n        return lines.size();\n    }\n}\n');
  assert.equal(keepsBuildOutsideHoles(java, member), true, 'añadir un miembro');
  assert.equal(keepsBuildOutsideHoles(java, filled.replace('decimalOf(total)', 'computeTotal()')), false, 'cambiar una línea de otro método');
  assert.equal(
    keepsBuildOutsideHoles(java, filled.replace('    public void ensureInvariants() {\n', '    public void ensureInvariants() {\n        recompute();\n')),
    false,
    'añadir una línea dentro de otro método'
  );
  // La nota a nivel de tipo es del miembro que la sigue (con sus anotaciones), no de los demás.
  const typeLevel = 'public class Handler {\n    // TODO (agente): implementar.\n    @Override\n    public Dto handle(Query q) {\n        throw new UnsupportedOperationException();\n    }\n\n    private Dto map(Row r) {\n        return new Dto(r.id());\n    }\n}\n';
  assert.equal(keepsBuildOutsideHoles(typeLevel, typeLevel.replace('        throw new UnsupportedOperationException();', '        return map(load(q));')), true);
  assert.equal(keepsBuildOutsideHoles(typeLevel, typeLevel.replace('new Dto(r.id())', 'new Dto(r.key())')), false);
  // TypeScript: constructor( es cableado; Go: func New… es cableado y un método con el hueco dentro es del agente.
  const ts = 'export class AddLineHandler {\n  constructor(private readonly orders: OrderRepository) {}\n\n  async handle(c: AddLine) {\n    // TODO (agente): implementar.\n    throw new Error();\n  }\n\n  private limit(o: Order) {\n    return o.creditLimit;\n  }\n}\n';
  assert.equal(keepsBuildOutsideHoles(ts, ts.replace('constructor(private readonly orders: OrderRepository) {}', 'constructor(\n    private readonly orders: OrderRepository,\n    private readonly clock: Clock\n  ) {}')), true);
  assert.equal(keepsBuildOutsideHoles(ts, ts.replace('return o.creditLimit;', 'return o.creditLimit ?? 0;')), false);
  const go = 'package usecases\n\nfunc NewAddLine(r OrderRepository) *AddLine {\n\treturn &AddLine{r: r}\n}\n\nfunc (h *AddLine) Handle(c AddLineCommand) error {\n\t// TODO (agente): implementar.\n\treturn ErrTodo\n}\n\nfunc (h *AddLine) limit(o *Order) Decimal {\n\treturn o.CreditLimit()\n}\n';
  assert.equal(keepsBuildOutsideHoles(go, go.replace('\treturn &AddLine{r: r}', '\treturn &AddLine{r: r, clock: clock}').replace('\t// TODO (agente): implementar.\n\treturn ErrTodo', '\treturn h.r.Save(c.Order())')), true);
  assert.equal(keepsBuildOutsideHoles(go, go.replace('\treturn o.CreditLimit()', '\treturn o.Total()')), false);
  // C#: el constructor por el nombre del tipo, con la llave sola en su línea.
  const cs = 'public sealed class AddLineHandler\n{\n    public AddLineHandler(IOrderRepository orders)\n    {\n        _orders = orders;\n    }\n\n    public Task Handle(AddLine c)\n    {\n        // TODO (agente): implementar.\n        throw new NotImplementedException();\n    }\n\n    private decimal Limit(Order o)\n    {\n        return o.CreditLimit;\n    }\n}\n';
  assert.equal(keepsBuildOutsideHoles(cs, cs.replace('        _orders = orders;', '        _orders = orders;\n        _clock = clock;')), true);
  assert.equal(keepsBuildOutsideHoles(cs, cs.replace('        return o.CreditLimit;', '        return o.Total;')), false);
});

// D (tanda 1 de file-vault, 2026-12-11): un constructor con la firma partida en varias líneas (`  ) {`) es cableado como
// cualquier otro; antes su línea de apertura era `) {` y el archivo salía reformado.
test('keepsBuildOutsideHoles: el constructor de firma multilínea es cableado', () => {
  const ts = [
    'export class S3FileStorage implements FileStorage {',
    '  constructor(',
    '    private readonly settings: StorageSettings,',
    '  ) {',
    '    this.bucket = settings.bucket;',
    '  }',
    '',
    '  allows(size: number): boolean {',
    '    return size <= this.settings.maxBytes;',
    '  }',
    '}',
    ''
  ].join('\n');
  const wired = ts.replace(
    '    private readonly settings: StorageSettings,\n  ) {\n    this.bucket = settings.bucket;',
    '    private readonly settings: StorageSettings,\n    private readonly client: S3Client,\n  ) {\n    this.bucket = settings.bucket;\n    this.client.middlewareStack.add(log);'
  );
  assert.notEqual(wired, ts);
  assert.equal(keepsBuildOutsideHoles(ts, wired), true, 'cablear el constructor multilínea');
  assert.equal(keepsBuildOutsideHoles(ts, wired.replace('size <= this.settings.maxBytes', 'size < this.settings.maxBytes')), false, 'reformar otro método');
});
