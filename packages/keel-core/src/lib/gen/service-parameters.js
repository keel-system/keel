// Los parámetros de DESPLIEGUE del servicio (`service.keel.yaml § parameters`, DSL 2.15): su valor en
// cada perfil, como decisión neutral.
//
// Los dos servidores del mismo diseño leen el parámetro de la misma clave (`<artifactId>.<key>`) y con
// la misma variable de entorno, y tienen que escribir el MISMO gradiente: literal en los perfiles de
// prueba, variable con default en develop, y en producción la variable PELADA si el parámetro es
// obligatorio y no tiene default —un default silencioso ahí es un valor que nadie eligió, y el servicio
// tiene que negarse a arrancar—.

//
// El `testValue` es el valor de los ESCENARIOS y solo vale en los perfiles de prueba. En develop y production
// el respaldo de la variable es el `default` del diseño: con `actionRequiredTimeoutHours { default: 24,
// testValue: 1 }`, production salía con `${…:1}` y el barrido anulaba un 3DS a la hora (corrida
// payment-dotnet, 2026-11-30, G11). Sin `default`, develop conserva el `testValue` de respaldo, para que
// deploy/ arranque sin tocar nada.

/** El valor del parámetro en el perfil, ya como texto de configuración (con su placeholder). */
export function parameterProfileValue(parameter, profile) {
  if (profile === 'local' || profile === 'test') {
    return String(parameter.testValue ?? parameter.default ?? `\${${parameter.envVar}}`);
  }
  if (profile === 'production' && parameter.requiredInProduction && parameter.default === null) return `\${${parameter.envVar}}`;
  return `\${${parameter.envVar}:${parameterDeployedValue(parameter) ?? ''}}`;
}

/**
 * El valor de un parámetro FUERA de los perfiles de prueba: el `default` del diseño, y el `testValue` solo
 * si no hay default. Es el respaldo de develop y production y el valor del `.env` de deploy/, que corre con
 * develop: si el `.env` llevara el `testValue`, pisaría por interpolación el default de develop.
 */
export function parameterDeployedValue(parameter) {
  return parameter.default ?? parameter.testValue ?? null;
}

/** La clave de configuración del parámetro: `<artifactId>.<key>`. */
export function parameterProperty(model, parameter) {
  return `${model.service.artifactId}.${parameter.key}`;
}
