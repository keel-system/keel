# Sonda `policy-drafts`: control de G127 y G129 (nest-postgresql)

| Etiqueta | Valor |
|---|---|
| Papel | tanda de control tras G127 (el borrado que llega tarde es «no encontrado») y G129 (la nota de la factory) |
| Generador | `keel-nest@0.3.0` en `780021bc` |
| Modelo del agente | `claude-sonnet-5-5` |
| Matriz final | 12/12 OK |
| Huella del agente | 6 reescritos de 157; `audit` sin nada sin declarar |
| Clasificación de la huella | 5 TODO · 1 ampliado · 0 generador · 0 diseño · 0 puerta |
| Tokens (salida / entrada+caché) | 21 k / 1198 k, 19 turnos |
| Sandbox | small (2 CPU, 4 GB), 2,9 min de reloj |

Lote `policy-drafts-20261211-0533`. Clasificado por `corrida-classifier`.

## Lo que vio el clasificador

- G127 confirmado: el handler del borrado traduce el `false` de `deleteLoaded` al mismo `DraftNotFoundError`.
- G129 confirmado: `edit()` no toca `updatedAt`; el adaptador lo estampa (`orm.updatedAt = now`).
- Nota del clasificador (sin G): el agente usa «No existe un borrador con id X» y el `when` del diseño dice «No existe un borrador con ese id.»; ningún escenario afirma el `message` del 404.
- Ningún escenario ejerce la rama `false` de `deleteLoaded` (dos borrados en carrera): este control confirma que el handler la trata bien; lo que el adaptador HACE lo mide CW-14 en las redes de base.
