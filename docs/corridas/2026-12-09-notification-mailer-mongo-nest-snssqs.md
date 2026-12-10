# Sonda `notification-mailer-mongo`, primera tanda (nest-snssqs)

| Etiqueta | Valor |
|---|---|
| Papel | primera tanda de la sonda: persistencia documental (índices vivos, unicidad condicionada, conflicto transitorio), correo con su guarda contra el doble envío, mensajería |
| Generador | `keel-nest@0.3.0` en `9a5dd641` |
| Modelo del agente | `claude-sonnet-5-5`, sin `--model` (verificado en el proceso del sandbox y en `modelUsage`) |
| Matriz final | **23/23 OK** |
| Clasificación de la huella | 11 TODO · 5 consulta · 0 generador · 0 diseño · 0 puerta |
| Tokens (salida / entrada+caché) | 75 k / 5338 k, 15 turnos, 10 min |
| Sandbox | small |

Lote `notification-mailer-mongo-20261209-2053`. Clasificado por `corrida-classifier`. En go, dotnet y nest el orquestador cerró su turno con el agente de calidad en segundo plano y `claude -p` lo mató a los 10 min: sin informe final ni laterales (arreglado en `provision-sandbox.sh`, `2accd323`).

## Lo que vio el clasificador

- G93 (`startSending()` sin llamar), G94 (dos handlers) y la nota de identidad del listener, confirmados.
- **G95 (nuevo):** la nota de la carrera perdida del reclamo de guarda decía «tradúcela al error que el diseño declara para "ya no está disponible"» (handler y puerto, también en keel-spring y en las dos skills de correo), contra la regla «termina sin error». El agente siguió al diseño.
- Candidatos sin G: las pruebas esperan 75 s con `sleep` en vez de `fireTimer` para afirmar que no llega un segundo correo (la primera puntuación murió por tiempo); `sendAcceptedNotification` es interna sin `dispatches` y el agente cableó el `CommandDispatcher` a mano (CHK-USECASES-ORPHAN-OP exime a toda interna).
- El pase de calidad lo cortó `claude -p` a los 10 min: nadie verificó los índices vivos en esta corrida (ya arreglado en la herramienta).
