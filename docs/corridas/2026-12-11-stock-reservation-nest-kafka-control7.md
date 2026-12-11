# Sonda `stock-reservation`: control de G136 (nest-kafka)

| Etiqueta | Valor |
|---|---|
| Papel | control de G136 (el helper de build que vuelve a despachar ante el conflicto de versión) |
| Generador | `keel-nest@0.3.0` en `3e254f99` |
| Modelo del agente | `claude-sonnet-5-5` |
| Matriz final | 23/23 OK |
| Huella del agente | 11 reescritos de 284; `audit` sin nada sin declarar |
| Clasificación de la huella | TODO legítimos y una consulta de negocio (el barrido) · 0 generador · 0 diseño · 0 puerta |
| Tokens (salida / entrada+caché) | 42 k / 2475 k, 15 turnos |
| Sandbox | small, 9 min de reloj |

Lote `stock-reservation-20261211-1147`. Clasificado por `corrida-classifier`.

## Lo que vio el clasificador

- **G136 confirmado**: los listeners despachan dentro del helper de build y ninguno escribe su propio bucle; solo capturan la transición inválida (la carrera resuelta), y la suscripción `tryRecord` (`noteStockCount`) despacha igual con el helper.
- Ningún hueco del generador. Ningún escenario fuerza un conflicto de versión en un listener: la corrida mide que el agente usa el helper; que el helper funcione lo mide su prueba emitida en cada generador.
