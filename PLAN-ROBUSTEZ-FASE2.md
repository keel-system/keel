# Plan de robustez, fase 2: después del barrido amplio

## Contexto

El ciclo de sondas (`PLAN-CICLO-CON-SONDAS.md`) cerró G136–G169. Las últimas ~40 corridas (rotaciones de stack,
telemetría, Cognito) solo dieron G169 y dos detalles del contrato `openapi`. Repetir las mismas sondas con otro stack ya
rinde poco.

Los huecos recientes salieron de tres sitios:

- **Combinaciones raras.**
  - G165: una entidad que se llama `Document`.
  - G167: Cognito sin clientes exentos.
  - G169: MercadoPago con devolución total.
- **El arnés de pruebas:** G156, G158, G163, G164, G166 y G168.
- **Reglas que el diseño solo dice en prosa:** `dispatches` y las consultas de negocio.

Y hay cosas que nada mide todavía:

- diseños reales grandes;
- la evolución sobre una base poblada;
- los proveedores reales;
- la concurrencia entre réplicas.

Este plan ordena esos frentes de mayor a menor prioridad.

## Cómo leer este plan

Cada frente dice:

- qué pregunta contesta;
- cuánto cuesta (cuota de corridas o trabajo en el generador);
- qué señal espera encontrar;
- **qué decisión te toca**, con mi recomendación.

La regla de siempre sigue en pie: un arreglo a la vez, desde main, con su sabotaje, sus redes en la nube y su control.

## Prioridad 1: evolución de un proyecto ya generado

Sin decisión previa: se empieza aquí.

- **Qué mide.**
  1. Generar un servicio y poblar su base.
  2. Cambiar el diseño: un campo nuevo, un índice, un estado del ciclo de vida, una operación.
  3. Regenerar con `build --refresh` y dejar que el agente haga la evolución con `EVOLUTION.md`.
- **Por qué primero.** Es el camino de un proyecto real y ninguna corrida de agente de esta fase lo ha pisado. G159 ya
  avisó de que una base desplegada no recibe un índice cambiado.
- **Cómo.**
  - Una sonda nueva, `catalog-evolution`, en keel-probes, con dos versiones del diseño (v1 y v2).
  - Una tanda de dos fases en cloud-runs:
    1. build v1, agente y siembra de datos;
    2. build v2 con `--refresh`, agente en modo evolución y puntuación.
  - Hace falta una extensión pequeña de `scripts/cloud-runs/cloud-runs.js`: un `--evolve-from` o un paso posterior.
- **Señal esperada.**
  - Pasos de esquema que no llegan a la base: tablas del generador (`GENERATOR_TABLES`) y migraciones de goose, EF o
    Flyway.
  - Conflictos de `pendingMerge`.
  - TODO perdidos.
- **Decisión tuya.** Ninguna para empezar. Más adelante, si la evolución de índices sobre bases desplegadas (el caso de
  G159) se automatiza en build o se queda como aviso en `EVOLUTION.md`. *Recomendación:* aviso con el SQL propuesto, no
  automático.

## Prioridad 2: un diseño real grande

- **Qué mide.** Muchas capas a la vez (mensajería, pagos, almacenamiento, historial, lectura acotada) con la complejidad
  de un servicio de verdad. Las sondas aíslan los mecanismos; aquí se combinan.
- **Cómo.** Una corrida completa (no una sonda) de un diseño del registry, en los cuatro generadores, clasificada igual
  que las sondas.
- **Coste.** Cuatro corridas de 30 a 60 minutos.
- **Decisión tuya: qué diseño.**
  - *Recomendación:* `room-bookings` del registry, que ya está casi listo.
  - *Alternativa:* un servicio real tuyo, que da más señal si existe.

## Prioridad 3: el aviso de `dispatches` en `keel validate`

- **Qué cierra.** Los cuatro agentes cablean a mano el despacho de una operación interna porque el diseño lo dice en
  prosa. Pasa en todas las sondas derivadas de `notification-mailer`.
- **Cómo.**
  - Un aviso nuevo, `CHK-USECASES-DISPATCH-UNDECLARED`, con naturaleza `undecided`, en `keel-core/src/lib/crossrefs.js`.
    Salta cuando una operación interna no tiene quien la dispare (`orphanInternalOperations` de `gen/dispatch.js`) y su
    nombre aparece en las `rules` de otra operación.
  - Su mutación en `test/design-mutations/catalog.js`.
- **Decisión tuya: cómo cerrarlo en el par del MVP** (`notification-mailer`[-mongo]).
  - (a) Declarar `dispatches` en el YAML. Obliga a repetir el careo de flujos del par.
  - (b) Aceptar el aviso en `decisions.yaml`. No hay careo, pero el diseño sigue diciéndolo en prosa.
  - *Recomendación:* (a). Es lo correcto y cuesta una sesión.

## Prioridad 4: las consultas de negocio en prosa

Es una decisión de producto.

- **Qué cierra.** Consultas como «la versión siguiente» o «las reservas pendientes de sincronizar», que los cuatro
  agentes escriben a mano, cada uno a su manera.
  - En keel-go van a un archivo con TODO.
  - En los otros tres, el agente amplía el puerto que escribe build.
- **Opciones.**
  - (a) Una capacidad del DSL para declarar la consulta (filtro, orden, límite, agregación `max`), como los finders de
    2.22, para que build la emita en los cuatro.
  - (b) Igualar solo el sitio: el archivo de consultas con TODO también en spring, nest y dotnet.
  - (c) Dejarlo como está.
- **Recomendación.** (a), limitada a lo que ya se ha visto en las sondas:
  - un `max` sobre un campo con filtro de igualdad;
  - un listado acotado por estado, con orden y límite.

  Es una versión nueva del DSL y lleva plan propio, como 2.22.
- **Decisión tuya.** Si se abre una versión del DSL para esto.

## Prioridad 5: proveedores reales, una vez

Necesita credenciales tuyas.

- **Qué mide.** Que lo que pasa contra los emuladores (WireMock como pasarela, el emulador de Cognito) se cumple también
  con el proveedor real: el sandbox de Stripe, el de MercadoPago y un user pool de Cognito.
- **Cómo.** `payment-check` y `security-check` con un modo `--real` que lee las credenciales del entorno. No usa
  corridas de agente.
- **Decisión tuya.** Si quieres crear cuentas de sandbox y meter las credenciales en la nube.
  - *Recomendación:* Stripe primero, que es gratis e inmediato.
  - Cognito, solo si vas a desplegar con él.

## Prioridad 6: sondas cortas de mecanismos poco ejercidos por agentes

Sin decisión; sigue en segundo plano.

- **Mecanismos.**
  - Lotes asíncronos con clave.
  - Historial con anonimización.
  - Plazos sobre una hija.
  - Réplica de lectura (`needs`).
  - Pago con medio guardado.
- **Cómo.** Una sonda corta por mecanismo, con el procedimiento de la skill `harden-generators`.
- **Señal esperada.** Baja o media: es el mismo método que ya rinde poco, pero sobre mecanismos que ningún agente ha
  ejercitado todavía.

## Prioridad 7: concurrencia real entre réplicas

Es la más cara.

- **Qué mide.** Que dos réplicas reales del servicio no pisen sus reclamos, el relay del outbox ni el cronómetro bajo
  carga. Hoy se mide con sondas contra la base, no con dos procesos bajo tráfico.
- **Cómo.** Un `cluster-check` que levanta `deploy/` con dos réplicas y un generador de carga.
- **Decisión tuya.** Si merece la pena antes de tener un despliegue real. *Recomendación:* posponerlo hasta después de
  la prioridad 2.

## Pendiente que no es un frente

- G159 en bases desplegadas: va dentro de la prioridad 1.
- Las dudas menores de los clasificadores, anotadas en `docs/corridas/2026-12-12-barrido-regresion.md`: sin acción.

## Cómo se mide el avance

- **Medida por frente.** Huecos del generador por corrida, y si su control sale limpio.
- **Cierre de un frente.** Su control sale limpio y no aparecen huecos nuevos.
- **Registro.** En `docs/corridas/` y en el § Estado de este documento.

## Estado

- 2026-12-14: plan creado. Sin frentes empezados.
