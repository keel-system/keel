# Sonda `policy-drafts`: la escritura condicional (nest-postgresql)

| Etiqueta | Valor |
|---|---|
| Papel | primera tanda de la sonda corta de la escritura condicional (DSL 2.25: `api.concurrency`, `conditionalWrites: required`) |
| Generador | `keel-nest@0.3.0` en `cdba6611` |
| Modelo del agente | `claude-sonnet-5-5` |
| Matriz final | 12/12 OK |
| Huella del agente | 6 reescritos de 157; `audit` sin nada sin declarar |
| Clasificación de la huella | 8 TODO · 0 consulta · 0 generador en lo reescrito (G116 en el borrado de build) · 0 diseño · 0 puerta |
| Tokens (salida / entrada+caché) | 16 k / 918 k, 14 turnos |
| Sandbox | small (2 CPU, 4 GB) |

Lote `policy-drafts-20261210-1202`. Clasificado por `corrida-classifier`.

## Lo que vio el clasificador

- La escritura condicional la hace build en los cuatro: el borde lee `If-Match` (428 sin ella, también vacía), `loadExpecting` compara en fuerte (`^"(0|[1-9][0-9]*)"$`: débil, sin comillas o `"07"` dan 412), `*` no compara pero el 404 sale antes, la lista casa con cualquiera, y el orden es 428 → 400 → 404 → 412. El 412 no escribe nada, la edición devuelve el ETag de la versión que deja el guardado y el alta no da ETag. Los handlers solo pasan `ExpectedVersions`; ninguno compara a mano. Las pruebas de FL-DRF-002-B, -E y -H discriminan de verdad.
- **Candidato G116 (generador, sin medir; ningún escenario lo ve): el borrado condicional no es atómico.** `loadExpecting` compara en un SELECT y el borrado no lleva la versión. Si una edición se confirma entre los dos, se borra la versión nueva sin 409 (el contrato da 409 a dos escrituras que se cruzan dentro del servidor). Según el generador:
  - keel-go: `DELETE … WHERE id = $1` sin versión.
  - keel-nest: `deleteById` relee con `findOne` y hace `remove` sin comparar `lock_version`.
  - keel-dotnet: relee el grafo y EF borra con la versión RELEÍDA; correcto en MySQL REPEATABLE READ (mismo snapshot) y no en PostgreSQL READ COMMITTED.
  - keel-spring: probablemente a salvo, porque `deleteById` borra la entidad gestionada que cargó `loadExpecting`, con su `@Version`.
  CW-5 (`keel-core/gen/conditional-writes.js`) solo mide el `save`; falta un caso del borrado con su sabotaje.
- Menores: el TODO de la factory pide fijar los campos `generated` que build y la auditoría ya rellenan (spring); la nota del handler habla de `ExpectedVersions` nulo «sin cabecera», que con `required` nunca llega al handler (dotnet); en go, `LockVersion()` es `*int64` y `Versioned.Version` es `int64`, y el agente escribió una conversión.
- Duración: 3-4 min de pared por corrida, unos 17 k tokens de salida.
