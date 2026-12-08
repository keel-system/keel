// G60: la PÁGINA de las hijas de una raíz (keel-core/gen/child-pages.js, CHILD_PAGE_CASES) para db-check y doc-check, sobre
// los sujetos mailer-child-page[-mongo] (keel-core/test/helpers/child-page-designs.js), con los MISMOS ids que el
// finder-check de keel-spring y las sondas de keel-nest y keel-dotnet.
//
// Una prueba por caso (`TestChildPage_CL1_…`) en `child_page_probe_test.go`, en el paquete del almacén. Tres raíces guardadas
// una sola vez por el ADAPTADOR emitido: A con cinco hijas en desorden, B con dos y C sin ninguna. CL-1 la página de A trae
// solo las suyas, CL-2 en el orden del diseño, CL-3 el total y las páginas solo de A, CL-4 C da la página vacía, y CL-5 (G62), si la hija tiene
// listas, que cada hija de la página las trae.

import { childPageLists, childPages } from '@keel-system/keel-core/gen/child-pages';
import { goExported } from '../../src/lib/go-projection.js';
import { goFile, goString } from '../../src/lib/go-source.js';
import { storeDir } from '../../src/lib/relational-engine.js';
import { domainMembers } from '../../src/scaffold/entities.js';
import { repositoryArgs } from '../../src/scaffold/repositories.js';
import { PROBE_RECONCILIATION } from './reconciliation-probes.js';

/** El `-test.run` con el que db-check y doc-check ejecutan solo los casos en el sujeto. */
export const CHILD_PAGE_RUN = '^TestChildPage_';

/** Los sujetos por almacén. */
export const CHILD_PAGE_SUBJECTS = { relational: ['mailer-child-page'], document: ['mailer-child-page-mongo'] };

const ADAPTER = /^internal\/infrastructure\/(?:postgres|mysql|mongo)\/\w+_repository\.go$/;
const EXPECT = /_CL\d+_/;

/**
 * Los sabotajes, con la forma de db-sabotages.js, por rama: no filtrar por la raíz (caen los cuatro) e ignorar el orden
 * pedido (cae CL-2). Todos compilan: lo que se mide es la sonda.
 */
export const CHILD_PAGE_SABOTAGE_SPECS = {
  'child-page-root': {
    // La condición sobre el padre se vuelve cierta para toda fila con padre (el parámetro sigue en uso).
    relational: { files: ADAPTER, from: / WHERE (\w+) = (\$1|\?)(?=", [^\n]*\.Scan\(&total\)| ORDER BY "\+order)/g, to: ' WHERE $1 = $1 OR $1 <> $2' },
    document: { files: ADAPTER, from: /\t+bson\.D\{\{Key: "\$match", Value: bson\.D\{\{Key: "_id", Value: uuidValue\(\w+ID\)\}\}\}\},\n/, to: '' }
  },
  'child-page-order': {
    // Solo el desempate: el orden pedido no llega a la consulta (la columna del id de la hija del sujeto es `id`).
    relational: { files: ADAPTER, from: / ORDER BY "\+order\+" LIMIT /, to: ' ORDER BY id LIMIT ' },
    document: { files: ADAPTER, from: 'bson.D{{Key: "$sort", Value: sort}}', to: 'bson.D{{Key: "$sort", Value: bson.D{{Key: "_id", Value: 1}}}}' }
  },
  'child-page-lists': {
    // G62: la página lee la fila de la hija sin sus listas (la lista del sujeto, `examples`, llega vacía). Solo la de la
    // página: la carga de la raíz tiene la misma línea, pero no la sigue `found := make`.
    relational: { files: ADAPTER, from: /(states\[i\]\.Examples = )examples\[states\[i\]\.ID\](\n\t}\n\tfound := make)/, to: '$1examples[uuid.Nil]$2' },
    document: {
      files: ADAPTER,
      from: 'bson.D{{Key: "$sort", Value: sort}}',
      to: 'bson.D{{Key: "$set", Value: bson.D{{Key: "examples", Value: bson.A{}}}}}, bson.D{{Key: "$sort", Value: sort}}'
    }
  }
};
for (const spec of Object.values(CHILD_PAGE_SABOTAGE_SPECS)) {
  for (const branch of Object.values(spec)) branch.expect = EXPECT;
}
const BREAKS = { 'child-page-root': ['CL-1', 'CL-2', 'CL-3', 'CL-4', 'CL-5'], 'child-page-order': ['CL-2'], 'child-page-lists': ['CL-5'] };

export const isChildPageSabotage = (id) => Object.hasOwn(BREAKS, id);

const pageRoot = (model) => model.entities.find((entity) => entity.isAggregateRoot && childPages(model, entity.name).length > 0) ?? null;

/** Los casos del sujeto, o [] si no tiene página de hijas. */
export function childPageCases(model) {
  const root = pageRoot(model);
  if (!root) return [];
  return ['CL-1', 'CL-2', 'CL-3', 'CL-4', ...(childPageLists(childPages(model, root.name)[0]).length > 0 ? ['CL-5'] : [])];
}

/** Lo que tiene que caer con un sabotaje: sus casos, y solo esos (las pruebas llevan `_CL<n>_` en el nombre). */
export function childPageSabotageVerdict(failures, id, model) {
  const cases = childPageCases(model);
  const want = BREAKS[id].filter((name) => cases.includes(name)).sort();
  const failed = [...new Set(failures.flatMap((line) => [...line.matchAll(/_CL(\d+)_/g)].map((match) => `CL-${match[1]}`)))].sort();
  return { exact: failed.length === want.length && failed.every((name, index) => name === want[index]), failed, want };
}

/** El archivo de la sonda, o null si el modelo no tiene página de hijas. */
export function childPageProbeFile(model) {
  const root = pageRoot(model);
  if (!root) return null;
  const [page] = childPages(model, root.name);
  const child = page.owner.child;
  const method = `${page.method.charAt(0).toUpperCase()}${page.method.slice(1)}`;
  const relation = goExported(page.owner.relation.name);
  const [first] = page.sort;
  const property = first?.property ?? 'id';
  const direction = first?.direction ?? 'asc';
  const member = domainMembers(model, child).find((candidate) => candidate.name === property);
  const field = goExported(property);
  const lists = childPageLists(page);
  const idGetter = goExported(child.idField?.name ?? 'id');
  const textOf = member?.optional ? `*item.${field}()` : `item.${field}()`;
  const sortLiteral = `[]domain.SortOrder{{Property: ${goString(property)}, Direction: domain.${direction === 'desc' ? 'SortDesc' : 'SortAsc'}}}`;
  const textsA = ['cl-d', 'cl-b', 'cl-e', 'cl-a', 'cl-c'];
  const textsB = ['cl-z', 'cl-y'];
  const expectedA = [...textsA].sort();
  if (direction === 'desc') expectedA.reverse();
  const repo = `New${root.name}Repository(${repositoryArgs(model, root, 'probeTx', 'nil', { sweeps: 'probeSweeps', parameters: 'probeParameters', reconciliation: PROBE_RECONCILIATION })})`;
  const children = (texts, base) => `[]*domain.${child.name}{${texts.map((text, at) => `childPageChild(t, ${base + at}, ${goString(text)})`).join(', ')}}`;

  const body = `
// La sonda de la página de las hijas (scripts/lib/child-page-probes.js de keel-go): CL-1 a CL-4 contra el ${method} emitido.
// No es parte del proyecto generado.

var (
	childPageA, childPageC *domain.${root.name}
	childPageSeeded        bool
)

// childPageChild es la hija de muestra n con el campo del orden fijado.
func childPageChild(t *testing.T, n int, text string) *domain.${child.name} {
	t.Helper()
	state := sample${child.name}(t, n)
	state.${field} = ${member?.optional ? 'ptr(text)' : 'text'}
	return domain.Rehydrate${child.name}(state)
}

// seedChildPage guarda las tres raíces una sola vez: las pruebas comparten la base y corren una tras otra.
func seedChildPage(t *testing.T) {
	t.Helper()
	if childPageSeeded {
		return
	}
	ctx := t.Context()
	repo := ${repo}
	save := func(n int, children []*domain.${child.name}) *domain.${root.name} {
		state := sample${root.name}(t, n)
		state.${relation} = children
		saved, err := repo.Save(ctx, domain.Rehydrate${root.name}(state))
		if err != nil {
			t.Fatalf("guardar la raíz %d: %v", n, err)
		}
		return saved
	}
	childPageA = save(1600, ${children(textsA, 1610)})
	save(1601, ${children(textsB, 1620)})
	childPageC = save(1602, nil)
	childPageSeeded = true
}

// childPageOf es la página de las hijas de una raíz, en el orden del diseño.
func childPageOf(t *testing.T, root *domain.${root.name}, page, size int32) (domain.Page[*domain.${child.name}], []string) {
	t.Helper()
	seedChildPage(t)
	found, err := ${repo}.${method}(t.Context(), root.ID(), domain.Pageable{Page: page, Size: size, Sort: ${sortLiteral}})
	if err != nil {
		t.Fatalf("${method}: %v", err)
	}
	texts := make([]string, 0, len(found.Items))
	for _, item := range found.Items {
		texts = append(texts, ${textOf})
	}
	return found, texts
}

// TestChildPage_CL1_SoloLasHijasDeSuRaiz: CL-1, la página trae solo las hijas de su raíz.
func TestChildPage_CL1_SoloLasHijasDeSuRaiz(t *testing.T) {
	_, texts := childPageOf(t, childPageRoot(t, true), 0, 50)
	want := map[string]bool{${textsA.map((text) => `${goString(text)}: true`).join(', ')}}
	if len(texts) != ${textsA.length} {
		t.Fatalf("la página trae %d hijas (%v); quiero ${textsA.length}", len(texts), texts)
	}
	for _, text := range texts {
		if !want[text] {
			t.Errorf("la página trae %q, que no es de su raíz", text)
		}
	}
}

// TestChildPage_CL2_EnElOrdenDelDiseno: CL-2, en el orden del diseño, con el desempate por id.
func TestChildPage_CL2_EnElOrdenDelDiseno(t *testing.T) {
	if _, texts := childPageOf(t, childPageRoot(t, true), 0, 50); strings.Join(texts, ",") != ${goString(expectedA.join(','))} {
		t.Errorf("orden %v; quiero ${expectedA.join(',')}", texts)
	}
}

// TestChildPage_CL3_ElTotalCuentaSoloLasSuyas: CL-3, el total cuenta solo las hijas de su raíz.
func TestChildPage_CL3_ElTotalCuentaSoloLasSuyas(t *testing.T) {
	first, _ := childPageOf(t, childPageRoot(t, true), 0, 2)
	if first.TotalElements != ${textsA.length} || first.TotalPages != ${Math.ceil(textsA.length / 2)} {
		t.Errorf("total %d en %d páginas; quiero ${textsA.length} en ${Math.ceil(textsA.length / 2)}", first.TotalElements, first.TotalPages)
	}
	if _, last := childPageOf(t, childPageRoot(t, true), 2, 2); len(last) != 1 {
		t.Errorf("la última página trae %v; quiero una hija", last)
	}
}

// TestChildPage_CL4_SinHijasEsLaPaginaVacia: CL-4, una raíz sin hijas da la página vacía.
func TestChildPage_CL4_SinHijasEsLaPaginaVacia(t *testing.T) {
	empty, texts := childPageOf(t, childPageRoot(t, false), 0, 10)
	if empty.TotalElements != 0 || len(texts) != 0 {
		t.Errorf("la raíz sin hijas da %d (%v); quiero la página vacía", empty.TotalElements, texts)
	}
}

${lists
    .map(
      (list) => `// TestChildPage_CL5_${goExported(list)}: CL-5, cada hija de la página trae su lista ${list}, como la guardó la raíz.
func TestChildPage_CL5_${goExported(list)}(t *testing.T) {
	root := childPageRoot(t, true)
	want := map[any]int{}
	kept := 0
	for _, saved := range root.${relation}() {
		want[saved.${idGetter}()] = len(saved.${goExported(list)}())
		kept += len(saved.${goExported(list)}())
	}
	if kept == 0 {
		t.Fatal("la muestra no trae ${list}: CL-5 no mediría nada")
	}
	found, _ := childPageOf(t, root, 0, 50)
	if len(found.Items) != len(want) {
		t.Fatalf("la página trae %d hijas; quiero %d", len(found.Items), len(want))
	}
	for _, item := range found.Items {
		if got := len(item.${goExported(list)}()); got != want[item.${idGetter}()] {
			t.Errorf("la hija %v trae %d ${list}; guardó %d", item.${idGetter}(), got, want[item.${idGetter}()])
		}
	}
}

`
    )
    .join('')}// childPageRoot es la raíz A (con hijas) o C (sin ninguna), ya guardadas.
func childPageRoot(t *testing.T, withChildren bool) *domain.${root.name} {
	t.Helper()
	seedChildPage(t)
	if withChildren {
		return childPageA
	}
	return childPageC
}
`;
  const dir = storeDir(model);
  return {
    path: `${dir}/child_page_probe_test.go`,
    content: goFile({ pkg: dir.split('/').pop(), imports: ['strings', 'testing', 'internal/domain'], body, module: model.service.goModule, generated: false })
  };
}
