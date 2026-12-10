# Control de G105-G107 sobre la sonda `mailer-guard-mongo` limpia (go-kafka)

| Etiqueta | Valor |
|---|---|
| Papel | control de G105-G107 y de la sonda sin remisiones colgantes (`CHK-SCEN-DANGLING-REF`) |
| Generador | `keel-go@0.3.0` en `08f0a124` |
| Modelo del agente | `claude-sonnet-5-5` |
| Matriz final | 15/15 OK |
| Huella del agente | 17 reescritos de 309 (16 con hueco, 1 ampliado); `audit` sin nada sin declarar |
| Clasificación de la huella | 16 TODO · 0 consulta · 1 generador (en una nota, no en lo reescrito) · 2 diseño · 0 puerta |
| Tokens (salida / entrada+caché) | 95 k / 5602 k, 21 turnos, 11.2 min |
| Sandbox | small (2 CPU, 4 GB) |

Lote `mailer-guard-mongo-20261210-0619`. Clasificado por `corrida-classifier`.

## Lo que vio el clasificador

- G105 se sostiene: la nota del Reply-To fijo es otra frase.
- Candidato G109 (nota, en keel-go, keel-dotnet y keel-nest; revisar keel-spring): la nota de idempotencia por cabecera dice «RECLAMA PRIMERO … y SOLO DESPUÉS ejecuta el negocio» y la frase siguiente «Y por eso el orden de arriba: con Save al final…», que describe el orden antiguo. El agente siguió la primera.
- designGap del envío parcial: el agente lo deja en `failed`; la nota de build insinúa «salió» sin decir el estado. Los otros tres lo dan por `sent`.
- Un fallo de base al componer deja `failed` (segunda corrida seguida): el diseño solo pone `failed` para el relay.
- G107 se sostiene: el agente comprueba la clave (APPLICATION_ALREADY_EXISTS) antes de las credenciales y de guardar. La nota es simétrica: la de la constraint que pierde también dice «comprueba ANTES…», y el agente comprueba las dos (N+1 innecesario). Candidato G108: la nota de la perdedora debe decir que la rival gana y que esta no hace falta comprobarla antes.
- La sonda limpia se sostiene: 0 menciones de FL-APP-001-B, FL-TPL-003, FL-TPL-011, FL-EVT-002 y FL-EVT-003 en `agent.jsonl`.
- Duración: la suite de integración tarda 620-1000 s por pasada, casi todo en esperas (FL-CLU-001 unos 200 s, FL-EVT-001-B 86-194 s, FL-OBX-002 38-215 s, FL-DSP-001 36-131 s), y el pipeline la pasa 2-3 veces. Reloj de pared de 45-61 min para 11-29 min de agente.
