# Sonda `policy-drafts`: control de G127 y G129 (go-postgresql)

| Etiqueta | Valor |
|---|---|
| Papel | tanda de control tras G127 (el borrado que llega tarde es «no encontrado») y G129 (la nota de la factory) |
| Generador | `keel-go@0.3.0` en `780021bc` |
| Modelo del agente | `claude-sonnet-5-5` |
| Matriz final | 12/12 OK |
| Huella del agente | 6 reescritos de 154; `audit` sin nada sin declarar |
| Clasificación de la huella | 5 TODO · 1 ampliado · 1 generador (G130) · 0 diseño · 0 puerta |
| Tokens (salida / entrada+caché) | 16 k / 898 k, 15 turnos |
| Sandbox | small (2 CPU, 4 GB), 2,7 min de reloj |

Lote `policy-drafts-20261211-0533`. Clasificado por `corrida-classifier`.

## Lo que vio el clasificador

- G127 confirmado: `deleted, err := DeleteLoaded(...)` y, con `!deleted`, el mismo `ErrDraftNotFound` de la carga vacía.
- **G130 (hueco del generador, destapado por G129)**: con `audit.timestamps: declared`, keel-go escribía `updated_at` con lo que traía la entidad, sin estamparlo; los otros tres sí lo estampan (`@LastModifiedDate`, `orm.updatedAt = now`, `row.UpdatedAt = now`). Hasta G129 lo tapaban los agentes asignando `updatedAt` a mano al editar; con la nota nueva, `updatedAt` se quedaba en la hora de la creación. Ningún escenario lo ve: `updatedAt` se verifica por forma.
- Ningún escenario ejerce la rama `false` de `deleteLoaded` (dos borrados en carrera): este control confirma que el handler la trata bien; lo que el adaptador HACE lo mide CW-14 en las redes de base.
