# Sonda `stock-reservation`: control de G134 (dotnet-snssqs-mysql)

| Etiqueta | Valor |
|---|---|
| Papel | control de G134 (el arnés espera los sondeos largos huérfanos de SQS al parar el servidor principal) |
| Generador | `keel-dotnet@0.3.0` en `0867e335` |
| Modelo del agente | `claude-sonnet-5-5` |
| Matriz final | 23/23 OK, a la primera y sin arbitraje |
| Huella del agente | 11 reescritos de 312; `audit` sin nada sin declarar |
| Clasificación de la huella | 10 TODO · 1 consulta · 0 generador · 0 diseño · 0 puerta |
| Tokens (salida / entrada+caché) | 43 k / 2381 k, 14 turnos |
| Sandbox | small, 19,9 min de reloj |

Lote `stock-reservation-20261211-0855`. Clasificado por `corrida-classifier`.

## Lo que vio el clasificador

- **G134 confirmado**: CompensationFlow en verde en las dos pasadas completas (la corrida anterior, 7 KO de 9); FL-CMP-001 tarda 9,06 s, frente a los ~36 s del evento retenido por un sondeo huérfano. `FlowServer.Stop` lleva la espera; el agente no tocó `Support/`. La espera no deja rastro en ningún log (el `Thread.Sleep` no escribe y el `server.log` del humo se sobrescribe).
- **Candidato G135 (infra neutral)**: `infra/init-messaging.sh` no espera a LocalStack, y el agente de infraestructura de keel-dotnet (y el de keel-nest) lo manda ejecutar justo después de levantar y ANTES del sondeo: con LocalStack aún arrancando falla con `Could not connect to the endpoint URL`, `validate-infra.sh` da 9 FALLO y el agente perdió 7 minutos hasta repetirlo. El script es neutral (`keel-core/src/lib/gen/messaging-provisioning.js`).
