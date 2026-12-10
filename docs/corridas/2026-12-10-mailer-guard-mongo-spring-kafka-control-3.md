# Control de G105-G107 sobre la sonda `mailer-guard-mongo` limpia (spring-kafka)

| Etiqueta | Valor |
|---|---|
| Papel | control de G105-G107 y de la sonda sin remisiones colgantes (`CHK-SCEN-DANGLING-REF`) |
| Generador | `keel-spring@0.4.0` en `08f0a124` |
| Modelo del agente | `claude-sonnet-5-5` |
| Matriz final | 15/15 OK |
| Huella del agente | 17 reescritos de 333 (0 sellados, 0 reformados, 3 ampliados, 14 con hueco); `audit` sin nada sin declarar |
| Clasificación de la huella | 14 TODO · 4 consulta · 0 generador · 0 diseño · 1 puerta (envío parcial) |
| Tokens (salida / entrada+caché) | 110 k / 8158 k, 16 turnos, 29.1 min |
| Sandbox | small (2 CPU, 4 GB) |

Lote `mailer-guard-mongo-20261210-0619`. Clasificado por `corrida-classifier`.

## Lo que vio el clasificador

- `contextLoads` falla en el sandbox: el perfil `test` documental arranca el mongod embebido (flapdoodle) y la descarga de `fastdl.mongodb.org` la corta el proxy (403). Del entorno, pero el javadoc del test emitido dice «sin contenedores y sin red», que en documental es falso. El agente de calidad reportó KO por ello.
- Envío parcial: el agente lo da por `sent` (lo empuja la skill `keel-spring-mail`); go lo da por `failed`. El diseño calla y la clase 17 de `gap-analysis.md` no lo pregunta: agujero de la puerta.
- `acceptNotificationRequest` lanza `ApplicationInactiveError`, que la operación no declara (inalcanzable hoy).
- G107 se sostiene: el agente comprueba la clave (APPLICATION_ALREADY_EXISTS) antes de las credenciales y de guardar. La nota es simétrica: la de la constraint que pierde también dice «comprueba ANTES…», y el agente comprueba las dos (N+1 innecesario). Candidato G108: la nota de la perdedora debe decir que la rival gana y que esta no hace falta comprobarla antes.
- La sonda limpia se sostiene: 0 menciones de FL-APP-001-B, FL-TPL-003, FL-TPL-011, FL-EVT-002 y FL-EVT-003 en `agent.jsonl`.
- Duración: la suite de integración tarda 620-1000 s por pasada, casi todo en esperas (FL-CLU-001 unos 200 s, FL-EVT-001-B 86-194 s, FL-OBX-002 38-215 s, FL-DSP-001 36-131 s), y el pipeline la pasa 2-3 veces. Reloj de pared de 45-61 min para 11-29 min de agente.
