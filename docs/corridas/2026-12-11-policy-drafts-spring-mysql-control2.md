# Sonda `policy-drafts`: control de G127 y G129 (spring-mysql)

| Etiqueta | Valor |
|---|---|
| Papel | tanda de control tras G127 (el borrado que llega tarde es «no encontrado») y G129 (la nota de la factory) |
| Generador | `keel-spring@0.4.0` en `780021bc` |
| Modelo del agente | `claude-sonnet-5-5` |
| Matriz final | 12/12 OK |
| Huella del agente | 5 reescritos de 178; `audit` sin nada sin declarar |
| Clasificación de la huella | 5 TODO · 0 ampliado · 0 generador · 0 diseño · 0 puerta |
| Tokens (salida / entrada+caché) | 18 k / 1208 k, 12 turnos |
| Sandbox | small (2 CPU, 4 GB), 3,6 min de reloj |

Lote `policy-drafts-20261211-0533`. Clasificado por `corrida-classifier`.

## Lo que vio el clasificador

- G127 confirmado: `DeleteDraftCommandHandler` carga con `loadExpecting` y, si `deleteLoaded` devuelve false, lanza el mismo `DraftNotFoundError` de la carga vacía. El adaptador emitido no se toca.
- G129 confirmado: `Draft.edit` solo cambia `title` y `body`; nadie asigna `updatedAt` al editar. La auditoría la estampa `@LastModifiedDate`.
- Matiz del clasificador (sin G): el agregado de keel-spring solo tiene el constructor de rehidratación, así que la factory pasa `Uuids.v7()` e `Instant.now()` a mano; la frase «el id al nacer» de la nota de G129 promete algo que ese constructor no deja aprovechar. Sin efecto: el adaptador pisa la auditoría.
- Ningún escenario ejerce la rama `false` de `deleteLoaded` (dos borrados en carrera): este control confirma que el handler la trata bien; lo que el adaptador HACE lo mide CW-14 en las redes de base.
