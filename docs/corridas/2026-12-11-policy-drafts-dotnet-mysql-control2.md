# Sonda `policy-drafts`: control de G127 y G129 (dotnet-mysql)

| Etiqueta | Valor |
|---|---|
| Papel | tanda de control tras G127 (el borrado que llega tarde es «no encontrado») y G129 (la nota de la factory) |
| Generador | `keel-dotnet@0.3.0` en `780021bc` |
| Modelo del agente | `claude-sonnet-5-5` |
| Matriz final | 12/12 OK |
| Huella del agente | 6 reescritos de 172; `audit` sin nada sin declarar |
| Clasificación de la huella | 5 TODO · 1 ampliado · 0 generador · 0 diseño · 0 puerta |
| Tokens (salida / entrada+caché) | 17 k / 800 k, 13 turnos |
| Sandbox | small (2 CPU, 4 GB), 2,9 min de reloj |

Lote `policy-drafts-20261211-0533`. Clasificado por `corrida-classifier`.

## Lo que vio el clasificador

- G127 confirmado: `if (!await draftRepository.DeleteLoaded(...)) throw new DraftNotFoundError(...)`.
- G129 confirmado: `Edit` solo toca `Title` y `Body`; el adaptador estampa `row.UpdatedAt = now`.
- Nota del agente, sin G: `created_at`/`updated_at` salen anulables en el DDL; es coherente con el diseño, que los declara `generated` sin `required`.
- Ningún escenario ejerce la rama `false` de `deleteLoaded` (dos borrados en carrera): este control confirma que el handler la trata bien; lo que el adaptador HACE lo mide CW-14 en las redes de base.
