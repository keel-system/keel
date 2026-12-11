# Sonda `policy-drafts`: control de G130 (go-postgresql)

| Etiqueta | Valor |
|---|---|
| Papel | control de G130 (keel-go estampa la marca de tiempo declarada), con G127 y G129 |
| Generador | `keel-go@0.3.0` en `c0ca5a8e` |
| Modelo del agente | `claude-sonnet-5-5` |
| Matriz final | 12/12 OK |
| Huella del agente | 6 reescritos de 154; `audit` sin nada sin declarar |
| Clasificación de la huella | 5 TODO · 1 ampliado · 0 generador · 0 diseño · 0 puerta |
| Tokens (salida / entrada+caché) | 17 k / 923 k, 15 turnos |
| Sandbox | small (2 CPU, 4 GB), 2,9 min de reloj (build 11:05:27, commit del agente 11:08:16) |

Lote `policy-drafts-20261211-0604`. Clasificado por `corrida-classifier`.

## Lo que vio el clasificador

- G130 confirmado en el código de build: `writeDraft` estampa `updated_at` con `now` en el alta y en la edición, y `Save` relee la fila, así que la respuesta lleva la hora guardada. El agente no tocó nada para conseguirlo.
- G129 confirmado: `NewDraft` usa los valores iniciales del TODO y `Edit` no toca `updatedAt` ni `slug`.
- G127 confirmado: con `!deleted`, el mismo `ErrDraftNotFound` de la carga vacía.
- Sin hueco nuevo. Nota menor, sin G: en el alta `created_at` es el de la factory y `updated_at` el `now` del adaptador, así que difieren en microsegundos; keel-nest y keel-dotnet también conservan el `createdAt` de la factory (`??=`), y ningún escenario lo mide.
