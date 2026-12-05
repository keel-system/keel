// Lo que el agente AMPLÍA en lo que escribió build, porque las convenciones se lo mandan (keel-core/gen/footprint-gate.js):
// la puerta de la huella no sella estas rutas, y la auditoría de una corrida comprueba que solo se añadió. El README va
// en COMMON_EXTENSIBLE, para los cuatro. La auditoría lo carga por convención: exporta `AGENT_EXTENSIBLE` y nada más.

export const AGENT_EXTENSIBLE = [
  {
    pattern: /^src\/main\/java\/.+\/domain\/repository\/[^/]+Repository\.java$/,
    why: 'el puerto del repositorio: la lectura que un handler necesita y el diseño no declara se añade aquí (read-composition.md)'
  },
  {
    pattern: /^src\/main\/java\/.+\/infrastructure\/persistence\/repositories\/[^/]+\.java$/,
    why: 'el adaptador del repositorio y su repositorio de Spring Data: la otra mitad del método añadido al puerto'
  },
  {
    pattern: /^src\/main\/resources\/parameters\/[^/]+\/[^/]+\.yaml$/,
    why: 'los parámetros por perfil: el agente declara aquí los que lee el código que escribe'
  }
];
