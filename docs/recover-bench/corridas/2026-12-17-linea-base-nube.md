# Línea base de keel-recover en la nube (R0 y R1 de la fase 2)

Fecha: 2026-12-17. Plan: `PLAN-KEEL-RECOVER-FASE2.md`, incrementos R0 y R1. Primera vez que keel-recover corre en
Linux con Docker (sandboxes `sbx --cloud`, tamaño medium, `nets.js`), sin agente: solo sus redes y su suite.

## Lote 20261217-0724 (commit 4034b12d, sin cambios)

| Red | Resultado | Tiempo | Pico |
|---|---|---|---|
| `keel-recover:test` | verde | 4,1 min | 359 MB |
| `verify-check` (MongoDB / PostgreSQL / MySQL) | verde / verde / verde | 2,7 / 3,5 / 5,3 min | 495 / 461 / 831 MB |
| `characterize-check` (MongoDB / PostgreSQL / MySQL) | verde / verde / verde | 1,7 / 1,4 / 1,6 min | 588 / 465 / 381 MB |
| `target-db-check` | verde | 1,5 min | 1562 MB |
| `probe-check` (MongoDB) | **rojo**: sabotaje `parallel-exec` | 9 min | 999 MB |
| `probe-check --database=postgresql` | **rojo**: base, carrera de Q-006 en 3/10 (mínimo 5/10) | 4,6 min | 463 MB |
| `probe-check --database=mysql` | **rojo**: sabotaje `parallel-exec` | 5,2 min | 787 MB |

Todo lo que era de Windows o de podman funciona sin tocar nada en Linux con docker:

- el runtime se resuelve solo;
- `MSYS_NO_PATHCONV` no afecta;
- la red `internal: true` de verify cierra el egreso;
- docker compose pone las etiquetas `com.docker.compose.*` que busca `target`.

### Clasificación de los tres rojos

Los tres son **de la red, no de la herramienta**: la captura de los efectos y los cinco sabotajes de canal están en
verde en los tres motores. Lo que falla es cómo se mide la concurrencia.

1. **El sabotaje `parallel-exec` depende del host.** Ese sabotaje recupera el defecto de b4cd893: un exec por paso
   paralelo en lugar de un solo curl.
   - En Windows, `podman exec` cuesta tanto que las dos peticiones llegaban separadas.
   - En Linux, `docker exec` cuesta milisegundos y siguen chocando. El control (un solo curl) vio la carrera en 9/10
     (MongoDB) y 10/10 (MySQL); el sabotaje, en 5/10 y 6/10, por encima de «la mitad del control».
   - La herramienta está bien. Lo que deja de discriminar en Linux es el sabotaje.
2. **El umbral del 50 % sobre 10 repeticiones es ruido.** La misma sonda de PostgreSQL (Q-006) dio 3/10 en la ronda
   base y 9/10 en el control del sabotaje, en el mismo sandbox y sin calentar el pool en ninguna de las dos. No lo
   explica el pool frío medido en shop-api.

### Arreglo (R1)

Lo que se mantiene:

- **El mecanismo**: los pasos paralelos salen de un solo curl. Lo sigue guardando sin contenedores
  `test/observe.test.js`: el fallo `parallel-exec` lanza dos execs a la vez, y el doble lo ve. Esa prueba no depende
  del host.

Lo que cambia en `probe-check`:

- **La ronda base** exige que la carrera se vea **al menos una vez**. Es lo que necesita el diseñador, que la
  grabación tenga los dos desenlaces, y sigue cazando el defecto original, que daba 0 de 10.
- **El sabotaje nuevo es `serial-steps`**: los pasos van uno detrás de otro y la carrera no puede verse en ningún
  host. El control tiene que verla y el sabotaje, nunca.

Además, la prueba de `observe` tardaba 244 s (365 s con el caso nuevo). El doble del runtime no contestaba al `curl`
con que `waitReady` espera a la app tras volcar la cobertura, así que cada ronda agotaba los 180 s de arranque. Ahora
contesta 200, y la suite de keel-recover baja de unos 6 minutos a menos de uno.

Otro cambio de R1: `resolveRuntime()` respeta `CONTAINER_RUNTIME`, como la `infra/` y el `deploy/` de los
generadores. Forzado y parado, devuelve null en vez de caer en el otro runtime. Lo falsa `test/containers.test.js`.

## Lote 20261217-0747 (con el arreglo)

| Red | Resultado | Tiempo |
|---|---|---|
| `keel-recover:test` | verde | 6,1 min (antes del arreglo del doble) |
| `probe-check` (MongoDB / PostgreSQL / MySQL) | verde / verde / verde | 9,1 / 4,6 / 5,2 min |

## Coste de partida (para R3)

Las transcripciones de la corrida ticker-svc (2026-10-27) ya no existen en disco. La tabla de partida es la que quedó
medida entonces: **151M tokens** en total. El diseño inicial se llevó 37M en 173 turnos (contexto máximo 373k), el
`apply` de las respuestas 26M, el `apply` de los huecos 19M y el orquestador 34M. Desde R4, cada corrida en la nube
guarda sus jsonl con el resultado, para que esta tabla se pueda rehacer.

## Pendiente de R1

- `bench-verify` y `bench-check` siguen excluidos de la nube, porque leen `../keel-recover-lab`. Entran cuando R4
  haga viajar los legacys.
- Qué corta el proxy al construir un legacy viejo (imágenes antiguas, Maven Central, npm sin lockfile): se mide en la
  primera corrida de R4.
