# Leer el triage de un lote

`<lote>/TRIAGE.md` lo escribe `cloud-runs.js` al traer cada corrida (`watch` o `fetch`; `triage <lote>` lo rehace). Una fila por corrida y, debajo, el detalle. Todo sale de lo que dejó la corrida, no de su informe.

| Columna | De dónde sale | Cómo se lee |
|---|---|---|
| Matriz | la última línea `RESULTADO:` de `infra/score-scenarios.sh` en la salida del agente | `OK (n)`: los n escenarios en verde. `KO`: hay escenarios en FALLO o pruebas en rojo que no son escenarios. `—`: el agente no llegó a puntuar (murió, paró por la cuota o no terminó) |
| Huella | `footprintOf` de `corrida-metrics` | reescritos de lo que registró build. Sola no juzga nada |
| audit: sin declarar | `audit` de `corrida-metrics` | sellados o reformados SIN declarar en `generator-gaps.yaml`: cada uno es un candidato a hueco del generador. 0 es lo esperado |
| Tokens | el `result` de `claude -p --output-format stream-json` | salida / entrada (con caché). Es lo que cuesta la corrida en cuota; sirve para dimensionar las tandas |
| Notas | | **LÍMITE DE USO**: la corrida paró por la cuota, no juzga nada. «sin `result`»: el agente no terminó. `generator-gaps.yaml` / `design-gaps.yaml`: el agente declaró algo, se lee entero |

## Qué mirar a mano, en este orden

1. **El límite de uso o un OOM** (`status` lo cuenta): la corrida no juzga al generador. Se relanza; no se clasifica.
2. **`audit` sin declarar**: cada archivo es un hueco del generador hasta que se demuestre lo contrario. Diff del archivo contra lo que emite build hoy (`corrida-metrics.js audit <proyecto>` lo lista; `git -C <proyecto> diff <commit de build> -- <archivo>` lo enseña, porque el proyecto viaja con su git y el primer commit es el build).
3. **`generator-gaps.yaml`**: lo que el agente declaró que le faltaba a build. Cada entrada es un candidato a G.
4. **`design-gaps.yaml`**: con una sonda 13/13 debería estar vacío. Si no, o la sonda tiene un hueco (se corrige la sonda) o `--ready` tiene un agujero (grave: se cuenta como agujero de la puerta).
5. **La matriz en KO**: el escenario en FALLO dice qué Then no se cumplió; la evidencia va en `build/keel-failures/<FL-id>.json` del proyecto.
6. **Los TODO resueltos (`audit`: con hueco del agente)**: son trabajo legítimo del agente, pero se leen los que tocan el mecanismo de la sonda: un TODO que rodea un defecto de build no sale como sellado.

Después, el agente `corrida-classifier` con contexto limpio. El usuario arbitra los desacuerdos entre su clasificación y la de esta lectura.
