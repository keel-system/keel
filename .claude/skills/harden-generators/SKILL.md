---
name: harden-generators
description: Robustecer los cuatro generadores de Keel (keel-spring, keel-nest, keel-dotnet, keel-go) con diseños sonda cortos corridos en paralelo en sandboxes de la nube, con varios stacks por diseño. Úsala cuando el usuario pida robustecer o endurecer los generadores, lanzar una tanda de corridas de sonda, evaluar una característica en los cuatro generadores, o pasar las redes y pruebas en la nube tras un arreglo.
---

# Robustecer los generadores con sondas

El ciclo (plan: `PLAN-CICLO-CON-SONDAS.md`; guía de las herramientas: `CORRIDAS-EN-LA-NUBE.md`):

```
1. elegir la sonda          probe-coverage.js → keel-probes/probes/<sonda>/ (o promover una nueva)
2. lanzar la tanda          cloud-runs.js launch --matrix  (4 corridas a la vez, en sandboxes)
3. vigilar y traer          cloud-runs.js watch            (trae, hace el triage y detiene cada una)
4. clasificar               agente corrida-classifier, contexto limpio, sobre TRIAGE.md y audit
5. registrar                docs/corridas/<fecha>-<sonda>-<tech>-<variante>.md + G-nuevos en el plan abierto
6. arreglar, UNO A UNO      keel-core primero, después los cuatro; cada arreglo con su sabotaje
   y verificar en la nube   nets.js run (las redes del arreglo, en paralelo; sin tokens)
7. control                  relanzar la MISMA matriz; cerrar con commit
```

Tres reglas gobiernan todo lo demás:

1. **Lo que gasta la cuota de la suscripción es la corrida, no la red.** Las corridas (paso 2) consumen el límite de uso del usuario; las redes y las pruebas (paso 6) solo cómputo. Paralelizar redes es gratis en cuota; paralelizar corridas no ahorra cuota, solo reloj. Por defecto 4 corridas a la vez (decisión del usuario, 2026-12-08); `--max-parallel` lo baja. Si `watch` marca `quota-exhausted`, NO se relanza a mano: `cloud-runs.js resume <lote>` cuando la cuota se renueve.
2. **Los arreglos son secuenciales desde main.** Un arreglo toca keel-core y los cuatro generadores; nunca en paralelo, nunca con subagentes que editen paquetes (agotaban la cuota y ninguno terminaba). Lo que se paraleliza es su verificación.
3. **El juez de una corrida no es su informe.** Los agentes rodean defectos y los presentan como decisión propia (G19, G34). Se juzga con `TRIAGE.md` (matriz de `score-scenarios`, `audit` de corrida-metrics, `generator-gaps.yaml`, `design-gaps.yaml`) y con el agente `corrida-classifier`, que no ve esta conversación.

## 1. Elegir la sonda

```bash
node scripts/cloud-runs/probe-coverage.js          # mecanismos del catálogo neutral × sondas de ../keel-probes/probes
```

- Se elige por la pregunta que se quiere contestar: el mecanismo que acaba de cambiar, el que tuvo un G reciente, o uno `SIN SONDA`.
- Si ninguna sonda lo ejercita, se crea una: [references/probe-design.md](references/probe-design.md). Una sonda es un activo: se hace una vez y se corre muchas.
- La sonda tiene que pasar `keel validate --ready` (13/13) y `keel-<tech> check` SIN avisos en los cuatro antes de lanzar nada: con un diseño no listo la corrida mezcla huecos del diseño con huecos del generador y no mide nada.

## 2. Lanzar la tanda

Desde el workspace de sondas (`../keel-probes`), con los generadores COMMITEADOS (viaja HEAD de keel-system):

```bash
node ../keel-system/scripts/cloud-runs/cloud-runs.js launch --design . --service <sonda> \
     --matrix probes/<sonda>/matrix.yaml
```

- Una sola tanda viva por sonda: `launch` se niega si la sonda tiene corridas en marcha (`--replace` las para y las borra, perdiendo lo gastado).
- El modelo es Sonnet 5.5 por defecto (`cloud-runs.js` y `provision-sandbox.sh`, fijado por una prueba): no hace falta `--model`, y las corridas nunca caen en el modelo de la cuenta.

- La matriz va en diagonal (cada generador con otro stack): 4 corridas cubren los cuatro generadores y varios motores o brokers. El mismo diseño con varios stacks NO es otro diseño; MongoDB sí lo es (cambia `persistence`): un gemelo `-mongo`.
- Antes de gastar cuota en una matriz nueva: `--setup-only` (prepara y hace el build en cada sandbox sin lanzar al agente) y `remove`.

## 3. Vigilar y traer

```bash
node ../keel-system/scripts/cloud-runs/cloud-runs.js watch <lote>          # cada 5 min; trae, triage, detiene, lanza la cola
node ../keel-system/scripts/cloud-runs/cloud-runs.js status <lote>         # en cualquier momento (tokens de salida, memoria, OOM)
```

- **No se toca una corrida en curso.** Ni `score-scenarios.sh` ni nada sobre su proyecto hasta que `watch` la dé por terminada: `score-scenarios.sh` EJECUTA la suite y reescribe `test-results/`.
- `status` cuenta muertes por falta de memoria: una corrida con OOM no juzga al generador; se relanza con `--size medium`.
- Al terminar el lote: `<lote>/TRIAGE.md` y `remove <lote>` cuando ya no se necesiten los sandboxes (detenidos no pagan cómputo, pero ocupan).

## 4. Clasificar

Un agente `corrida-classifier` por corrida (contexto limpio, solo lectura), con la ruta de `<lote>/<clave>/`, la del diseño (`specs/<sonda>/`) y la rúbrica. Devuelve cada reescrito y cada hueco en una clase: TODO legítimo, consulta de negocio, hueco del generador, hueco del diseño, agujero de la puerta. El usuario arbitra los desacuerdos. Cómo leer el triage y qué mirar a mano: [references/triage.md](references/triage.md).

## 5. Registrar

- **Antes de borrar el lote:** `docs/corridas/<AAAA-MM-DD>-<sonda>-<tech>-<variante>.md` con la tabla de etiquetas fijas de `docs/corridas/README.md`, más las filas `Tokens` (salida / entrada+caché del triage) y `Sandbox` (tamaño, minutos, pico).
- `footprint` va tal cual. Los `designGaps` van con su clave estable.
- Cada hueco del generador recibe su número G siguiente en el plan abierto (`PLAN-CICLO-CON-SONDAS.md` § Estado o el de robustez), con la corrida que lo destapó.

## 6. Arreglar, uno a uno, y verificar en la nube

Por cada G, en este orden: [references/fix-loop.md](references/fix-loop.md). En resumen:

- El arreglo va donde dice la tabla «Dónde se añade cada cosa» de `CLAUDE.md` (y la receta entera de la fila, en el ancla de `docs/donde-se-anade/` que enlaza): lo neutral en `keel-core/src/lib/gen/`, y los cuatro generadores lo leen.
- Cada arreglo se falsa: un sabotaje que conserva la forma y cae en EXACTAMENTE sus casos.
- Se verifica en la nube, en paralelo:

  ```bash
  node scripts/cloud-runs/nets.js run --nets "keel-nest:test;keel-nest:ts-check;keel-nest:ts-check --sabotage=<id>"
  node scripts/cloud-runs/nets.js run --group typecheck        # tocar un emisor exige la red de tipos de su generador
  node scripts/cloud-runs/nets.js run --group unit --replace   # si cambiaste el árbol con una tanda en marcha: para la vieja y lanza esta
  ```

- Las redes en sandbox corren en Linux: miden lo que Windows se salta (el SIGTERM de G65). `npm test` en Windows sigue siendo la referencia para lo que depende del sistema; el grupo `unit` en Linux es un adelanto.
- Cada arreglo, su commit.

## 7. Control

- Se relanza la MISMA matriz sobre la MISMA sonda con los arreglos commiteados.
- El ciclo de la sonda se cierra cuando la tanda sale:
  - con la matriz en OK;
  - con `audit` sin sellados ni reformados sin declarar;
  - sin G nuevos.
- Si sale un G nuevo, vuelta al paso 4.
- La medida que importa es **huecos del generador por corrida**, no la matriz en verde (la matriz sale verde con defectos rodeados).

## Lo que NO se hace

- Lanzar una tanda sobre un diseño que no está 13/13 o con avisos de `check`.
- Arreglar en paralelo o con subagentes que editen paquetes.
- Dar por buena una corrida por su informe.
- Relanzar `score-scenarios.sh` sobre una corrida terminada.
- Dejar sandboxes encendidos: `watch` los detiene, `nets.js` los borra; al acabar, `sbx --cloud ls` vacío o solo lo que se quiere conservar.
