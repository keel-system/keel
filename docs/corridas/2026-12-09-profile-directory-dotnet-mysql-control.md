# Control de G79-G80 sobre la sonda `profile-directory` (dotnet-mysql)

| Etiqueta | Valor |
|---|---|
| Papel | control: mide G79 (la nota no manda lanzar lo que produce el adaptador o la constraint) y G80 (la palabra de la ausencia en el historial) |
| Diseño | `profile-directory` v1.2.0 (keel-probes `c1e5eb2`; relacional, sin mensajería) |
| Stack | `mysql · keycloak`, de `probes/profile-directory/matrix.yaml` |
| Generador | `keel-dotnet@0.3.0` en `64d0a82d` |
| Modelo del agente | `claude-sonnet-5-5`, sin `--model` (verificado en el proceso del sandbox y en `modelUsage`) |
| Diseño listo al generar | sí (13/13, `check` sin avisos) |
| Matriz final | **37/37 OK** |
| Huella del agente | 227 archivos registrados por `build`, 0 adoptados, **7 reescritos**, 0 borrados |
| Puerta de la huella | sin `generator-gaps.yaml`; `audit`: 0 sellados, 0 reformados, 1 ampliado (README), 6 con hueco |
| Clasificación de la huella | 7 TODO · 0 consulta · 0 generador · 0 diseño · 0 puerta |
| Huecos del diseño | 0 (sin `design-gaps.yaml`) |
| Huecos del generador | 0 en el código; G81 en la nota de la restauración (spring, nest y dotnet) |
| Agujeros de la puerta | 0 |
| Convertidos en id | G81 |
| Tokens | 30 k de salida / 1375 k de entrada+caché, 14 turnos |

Lote `profile-directory-20261209-1426`. Triage y proyecto en
`D:/keel-eval/cloud-runs/profile-directory-20261209-1426/dotnet-mysql/`. Clasificado por `corrida-classifier`.

## G79 y G80, medidos

- **G79:** ningún agente comprueba antes el correo, el subject ni la ventana en `saveMyCard` o `restoreMyCard` (diff build → agente); en la primera tanda nest y spring añadían `findByEmail`.
- **G80:** el agente trata la ausencia de `historyOf` como el no encontrado y una página sin entradas como página.

Descarta el `null` de `Restore` (`RestoreMyCardCommandHandler.cs:87`; G81). Pregunta abierta: `DeleteById` no dice si marcó algo, así que dos bajas a la vez responden 204 las dos.

## designGaps

Ninguno.
