// Lo que el agente AMPLÍA en lo que escribió build, porque las convenciones se lo mandan (keel-core/gen/footprint-gate.js):
// la puerta de la huella no sella estas rutas, y la auditoría de una corrida comprueba que solo se añadió. El README va
// en COMMON_EXTENSIBLE, para los cuatro. La auditoría lo carga por convención: exporta `AGENT_EXTENSIBLE` y nada más.
//
// En keel-go el puerto y el adaptador llevan la cabecera de código generado y no se tocan: lo que el agente añade va a
// los `<raíz>_queries.go`, que el puerto incrusta.

export const AGENT_EXTENSIBLE = [
  {
    pattern: /^internal\/domain\/[^/]+_queries\.go$/,
    why: 'las consultas de negocio que escribe el agente: el puerto incrusta esta interfaz'
  },
  {
    pattern: /^internal\/infrastructure\/[^/]+\/[^/]+_queries\.go$/,
    why: 'la implementación de esas consultas en el adaptador'
  }
];
