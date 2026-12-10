# Control de G105-G107 sobre la sonda `mailer-guard-mongo` limpia (dotnet-rabbitmq)

| Etiqueta | Valor |
|---|---|
| Papel | control de G105-G107 y de la sonda sin remisiones colgantes (`CHK-SCEN-DANGLING-REF`) |
| Generador | `keel-dotnet@0.3.0` en `08f0a124` |
| Modelo del agente | `claude-sonnet-5-5` |
| Matriz final | 15/15 OK |
| Huella del agente | 17 reescritos de 347 (0 sellados, 0 reformados, 3 ampliados, 14 con hueco); `audit` sin nada sin declarar |
| Clasificación de la huella | 13 TODO · 2 consulta · 0 generador · 0 diseño · 0 puerta |
| Tokens (salida / entrada+caché) | 87 k / 5695 k, 28 turnos, 11.5 min |
| Sandbox | small (2 CPU, 4 GB) |

Lote `mailer-guard-mongo-20261210-0619`. Clasificado por `corrida-classifier`.

## Lo que vio el clasificador

- G106 se sostiene: la factory de `TemplateVariable` ya no pide aplicar invariantes (queda «fije el estado inicial del lifecycle», sin lifecycle: cosmético).
- Candidato fuera de la rúbrica: aviso NU1903 de `Microsoft.Bcl.Cryptography` 10.0.2, transitiva, citado en el informe.
- `acceptNotificationRequest` con la aplicación dada de baja lanza un error no declarado que va a la DLQ (inalcanzable hoy).
- Envío parcial: `Partial()` cuenta como enviado.
- G107 se sostiene: el agente comprueba la clave (APPLICATION_ALREADY_EXISTS) antes de las credenciales y de guardar. La nota es simétrica: la de la constraint que pierde también dice «comprueba ANTES…», y el agente comprueba las dos (N+1 innecesario). Candidato G108: la nota de la perdedora debe decir que la rival gana y que esta no hace falta comprobarla antes.
- La sonda limpia se sostiene: 0 menciones de FL-APP-001-B, FL-TPL-003, FL-TPL-011, FL-EVT-002 y FL-EVT-003 en `agent.jsonl`.
- Duración: la suite de integración tarda 620-1000 s por pasada, casi todo en esperas (FL-CLU-001 unos 200 s, FL-EVT-001-B 86-194 s, FL-OBX-002 38-215 s, FL-DSP-001 36-131 s), y el pipeline la pasa 2-3 veces. Reloj de pared de 45-61 min para 11-29 min de agente.
