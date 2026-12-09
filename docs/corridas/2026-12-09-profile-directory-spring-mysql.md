# Sonda `profile-directory` (spring-mysql), primera tanda

| Etiqueta | Valor |
|---|---|
| Papel | primera tanda de la sonda: ciclo de vida del dato (2.28: borrado lógico, restauración, retención, `personal`) e historial de cambios (2.29) |
| Diseño | `profile-directory` v1.2.0 (keel-probes `c1e5eb2`; relacional, sin mensajería) |
| Stack | `mysql · keycloak`, de `probes/profile-directory/matrix.yaml` |
| Generador | `keel-spring@0.4.0` en `1252746c` |
| Modelo del agente | `claude-sonnet-5-5`, sin `--model` (verificado en el proceso del sandbox y en `modelUsage`) |
| Diseño listo al generar | sí (13/13, `check` sin avisos) |
| Matriz final | **37/37 OK** |
| Huella del agente | 228 archivos registrados por `build`, 0 adoptados, **6 reescritos**, 0 borrados |
| Puerta de la huella | sin `generator-gaps.yaml`; `audit`: 0 sellados, 0 reformados, 0 ampliados, 6 con hueco |
| Clasificación de la huella | 6 TODO · 1 consulta · 0 generador · 0 diseño · 0 puerta |
| Huecos del diseño | 0 (sin `design-gaps.yaml`) |
| Huecos del generador | 0 en el código; G79 y G80 en las notas, comunes a los cuatro |
| Agujeros de la puerta | 0 |
| Convertidos en id | pendiente |
| Tokens | 33 k de salida / 1460 k de entrada+caché, 12 turnos |

Lote `profile-directory-20261209-1236`. Triage y proyecto en
`D:/keel-eval/cloud-runs/profile-directory-20261209-1236/spring-mysql/`. Clasificado por `corrida-classifier`.

## Lo que vio el clasificador

`SaveMyCardCommandHandler.java:31` comprueba el correo con `findByEmail` antes de guardar, obedeciendo a la línea «Error: lanzar EmailAlreadyExistsError» de la nota, aunque la constraint ya lo traduce (G79). El arnés cuenta `change_history` con SQL a mano (`AbstractCardFlowIT.java:168-173`), con la tabla que nombra el diseño.

Los cuatro envejecen el borrado con `ageDeletion` y adelantan la retención con `fireTimer`: ningún SQL a mano para eso. Ningún handler reimplementa la ventana de restauración, el filtro de vivas, la unicidad entre vivas, el diff del historial ni la purga.

## designGaps

Ninguno.
