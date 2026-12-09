# Sonda `profile-directory` (dotnet-mysql), primera tanda

| Etiqueta | Valor |
|---|---|
| Papel | primera tanda de la sonda: ciclo de vida del dato (2.28: borrado lógico, restauración, retención, `personal`) e historial de cambios (2.29) |
| Diseño | `profile-directory` v1.2.0 (keel-probes `c1e5eb2`; relacional, sin mensajería) |
| Stack | `mysql · keycloak`, de `probes/profile-directory/matrix.yaml` |
| Generador | `keel-dotnet@0.3.0` en `1252746c` |
| Modelo del agente | `claude-sonnet-5-5`, sin `--model` (verificado en el proceso del sandbox y en `modelUsage`) |
| Diseño listo al generar | sí (13/13, `check` sin avisos) |
| Matriz final | **37/37 OK** |
| Huella del agente | 227 archivos registrados por `build`, 0 adoptados, **7 reescritos**, 0 borrados |
| Puerta de la huella | sin `generator-gaps.yaml`; `audit`: 0 sellados, 0 reformados, 1 ampliado (README), 6 con hueco |
| Clasificación de la huella | 7 TODO · 0 consulta · 0 generador · 0 diseño · 0 puerta |
| Huecos del diseño | 0 (sin `design-gaps.yaml`) |
| Huecos del generador | 0 en el código; G79 y G80 en las notas, comunes a los cuatro |
| Agujeros de la puerta | 0 |
| Convertidos en id | pendiente |
| Tokens | 28 k de salida / 1272 k de entrada+caché, 13 turnos |

Lote `profile-directory-20261209-1236`. Triage y proyecto en
`D:/keel-eval/cloud-runs/profile-directory-20261209-1236/dotnet-mysql/`. Clasificado por `corrida-classifier`.

## Lo que vio el clasificador

No duplica la unicidad: deja el 409 a la constraint. Señala que `historyNote` dice «vacío» donde el puerto de .NET devuelve null (G80).

Los cuatro envejecen el borrado con `ageDeletion` y adelantan la retención con `fireTimer`: ningún SQL a mano para eso. Ningún handler reimplementa la ventana de restauración, el filtro de vivas, la unicidad entre vivas, el diff del historial ni la purga.

## designGaps

Ninguno.
