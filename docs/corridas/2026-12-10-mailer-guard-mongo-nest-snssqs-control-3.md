# Control de G105-G107 sobre la sonda `mailer-guard-mongo` limpia (nest-snssqs)

| Etiqueta | Valor |
|---|---|
| Papel | control de G105-G107 y de la sonda sin remisiones colgantes (`CHK-SCEN-DANGLING-REF`) |
| Generador | `keel-nest@0.3.0` en `08f0a124` |
| Modelo del agente | `claude-sonnet-5-5` |
| Matriz final | 15/15 OK |
| Huella del agente | 17 reescritos de 321 (0 sellados, 0 reformados, 3 ampliados, 14 con hueco); `audit` sin nada sin declarar |
| Clasificación de la huella | 19 TODO · 2 consulta · 0 generador · 0 diseño (1 latente) · 0 puerta |
| Tokens (salida / entrada+caché) | 81 k / 5739 k, 23 turnos, 11.2 min |
| Sandbox | small (2 CPU, 4 GB) |

Lote `mailer-guard-mongo-20261210-0619`. Clasificado por `corrida-classifier`.

## Lo que vio el clasificador

- designGap `TemplateVariable.name`/`subject` sin `minLength`: el DSL fija que `""` es válido y el servidor lo cumple; el agente no tuvo que elegir. Nace de dos casos de rechazo inventados por `keel-nest-tests` que el árbitro atribuyó a la prueba. Propuesta para `/keel-evolve`.
- Envío parcial: `partial()` cuenta como enviado.
- G107 se sostiene: el agente comprueba la clave (APPLICATION_ALREADY_EXISTS) antes de las credenciales y de guardar. La nota es simétrica: la de la constraint que pierde también dice «comprueba ANTES…», y el agente comprueba las dos (N+1 innecesario). Candidato G108: la nota de la perdedora debe decir que la rival gana y que esta no hace falta comprobarla antes.
- La sonda limpia se sostiene: 0 menciones de FL-APP-001-B, FL-TPL-003, FL-TPL-011, FL-EVT-002 y FL-EVT-003 en `agent.jsonl`.
- Duración: la suite de integración tarda 620-1000 s por pasada, casi todo en esperas (FL-CLU-001 unos 200 s, FL-EVT-001-B 86-194 s, FL-OBX-002 38-215 s, FL-DSP-001 36-131 s), y el pipeline la pasa 2-3 veces. Reloj de pared de 45-61 min para 11-29 min de agente.
