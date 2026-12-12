// La prueba emitida de la API: `ApiTests` en el source set `test` (G148, segundo control de file-vault del 2026-12-11).
// Arranca el contexto REAL con el perfil `test` (el mismo de contextLoads: H2 o el mongod embebido) y le pide, por
// MockMvc, lo que el contrato fija sin depender de la lógica que escribe el agente: los MISMOS casos que piden las
// pruebas de keel-nest, keel-dotnet y keel-go (keel-core/gen/api-cases.js):
//   · una operación llega a su handler (sin afirmar qué responde: eso lo decide el agente);
//   · un cuerpo que no es JSON, uno que incumple lo declarado, un uuid de ruta mal formado;
//   · una ruta que no existe (404) y una que existe con otro método (405);
//   · la subida: la parte que falta, un JSON donde va un multipart y la subida completa;
//   · la correlación: la recibida vuelve en la respuesta y en el cuerpo de error; una inválida se sustituye;
//   · con seguridad, el 401 antes de enrutar y el 403 de una regla.
// Hasta G148 keel-spring no la emitía, y las sondas daban por hecho que esa prueba medía los 400 de la entrada.
//
// La credencial: con JWT, la de spring-security-test (`jwt()`), con los claims de un token que satisface toda regla
// (fullAccessClaims) y las authorities del plan de acceso; el caso mide la API, no la autorización (eso lo mide
// TokenContractTest). Con una clave de API (la del servicio o la de un cliente máquina) no se emite: su lectura no es la
// de un token y la medirá su propia red.

import { FRAMEWORK_ERRORS } from '@keel-system/keel-core';
import { accessPlan, fullAccessClaims } from '@keel-system/keel-core/gen/access-plan';
import { apiCases as neutralApiCases, securityCases } from '@keel-system/keel-core/gen/api-cases';
import { FRAMEWORK_RESPONSES as FW, missingParameterMessage, missingPartMessage } from '@keel-system/keel-core/gen/api-errors';
import { WIRE_SHAPES } from '@keel-system/keel-core/gen/wire';
import { javaFile, javaPath } from './render.js';

export const API_TESTS_CLASS = 'ApiTests';

const java = (value) => JSON.stringify(value);

/** Las operaciones con ruta del diseño. */
function routedOperations(model) {
  return (model.services ?? []).flatMap((service) => service.operations ?? []).filter((operation) => operation.route);
}

/** ¿Se emite la prueba? Con rutas, y sin una clave de API en el camino (ver la cabecera). */
export function usesApiTests(model) {
  if (routedOperations(model).length === 0) return false;
  const sec = model.security;
  if (!sec) return true;
  if (sec.protocol === 'api-key') return false;
  if (sec.serviceAuth?.protocol === 'api-key' && (sec.serviceClients?.length ?? 0) > 0) return false;
  return ['none', 'jwt', 'oidc'].includes(sec.protocol ?? 'none');
}

const usesJwt = (model) => ['jwt', 'oidc'].includes(model.security?.protocol);

/** Los componentes del mensaje de una operación, los que mira api-cases (nombre, obligatoriedad, archivo, identidad). */
export function messageComponents(model, operation) {
  // api-cases lee las reglas NEUTRALES (`rule`) en inputValidation; en keel-spring ese campo son anotaciones Java, y las
  // reglas como datos van en inputRules (keel-core/gen/constraints.js).
  const components = [...(operation.pathParams ?? []), ...(operation.bodyFields ?? [])];
  if (operation.paginated) components.push({ name: 'pageable', required: true, pageable: true });
  return components;
}

/** Los casos que el diseño permite ejercitar (keel-core/gen/api-cases.js), con los componentes de keel-spring. */
export function apiCases(model) {
  // api-cases lee las reglas NEUTRALES (`rule`) en inputValidation; en keel-spring ese campo son anotaciones Java, y las
  // reglas como datos van en inputRules (keel-core/gen/constraints.js).
  const neutral = (component) => ({ ...component, inputValidation: component.inputRules ?? [] });
  const neutralModel = {
    ...model,
    services: (model.services ?? []).map((service) => ({
      ...service,
      operations: (service.operations ?? []).map((operation) => ({
        ...operation,
        pathParams: (operation.pathParams ?? []).map(neutral),
        bodyFields: (operation.bodyFields ?? []).map(neutral)
      }))
    }))
  };
  return neutralApiCases(neutralModel, { components: (operation) => messageComponents(neutralModel, operation) });
}

/** Las authorities de toda regla del plan: con ellas, el `jwt()` de la prueba pasa cualquier regla. */
function planAuthorities(plan) {
  const requirements = plan.chains.flatMap((chain) => [...chain.rules.map((rule) => rule.requirement), chain.fallback]);
  return [...new Set(requirements.flatMap((requirement) => requirement.authorities ?? []))];
}

function javaValue(value) {
  if (Array.isArray(value)) return `List.of(${value.map(javaValue).join(', ')})`;
  if (value !== null && typeof value === 'object') return `Map.of(${Object.entries(value).flatMap(([key, item]) => [java(key), javaValue(item)]).join(', ')})`;
  return java(value);
}

const ruleTitle = (kind) => kind.charAt(0).toUpperCase() + kind.slice(1);

const VERB = { GET: 'get', POST: 'post', PUT: 'put', PATCH: 'patch', DELETE: 'delete' };

/** La petición de un caso, con la credencial. */
function request(entry, { json = null } = {}) {
  const body = json != null ? `.contentType(MediaType.APPLICATION_JSON).content(${java(json)})` : '';
  return `MockMvcRequestBuilders.${VERB[entry.method]}(${java(entry.url)})${body}`;
}

export function generate(model) {
  if (!usesApiTests(model)) return [];
  const cases = apiCases(model);
  const jwt = usesJwt(model);
  const plan = model.security ? accessPlan(model) : null;
  const security = plan ? securityCases(model, plan) : null;
  const validation = FRAMEWORK_ERRORS.validation.code;
  const imports = new Set([
    'java.nio.charset.StandardCharsets',
    'java.util.List',
    'java.util.Map',
    'org.junit.jupiter.api.Assertions',
    'org.junit.jupiter.api.Test',
    'org.springframework.beans.factory.annotation.Autowired',
    'org.springframework.boot.test.context.SpringBootTest',
    'org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc',
    'org.springframework.http.MediaType',
    'org.springframework.test.context.ActiveProfiles',
    'org.springframework.test.web.servlet.MockMvc',
    'org.springframework.test.web.servlet.MvcResult',
    'org.springframework.test.web.servlet.request.AbstractMockHttpServletRequestBuilder',
    'org.springframework.test.web.servlet.request.MockMvcRequestBuilders',
    'org.springframework.test.web.servlet.request.RequestPostProcessor',
    'tools.jackson.databind.JsonNode',
    'tools.jackson.databind.json.JsonMapper'
  ]);
  const tests = [];
  if (cases.reachesHandler) {
    // No afirma QUÉ responde el handler, solo que la ruta llega a él: así sigue en verde cuando el agente lo implementa
    // (con un handler en su TODO, sale el 500 del catch-all).
    tests.push(`    @Test
    void unaOperacionLlegaASuHandlerNiEl404NiEl405() throws Exception {
        MvcResult response = send(${request(cases.reachesHandler)});
        Assertions.assertNotEquals(405, response.getResponse().getStatus());
        if (response.getResponse().getStatus() >= 400) {
            JsonNode body = body(response);
            Assertions.assertEquals(ERROR_SHAPE, keys(body));
            Assertions.assertNotEquals(${java(FW.notFound.message)}, body.get("message").asString());
        }
    }`);
  }
  if (cases.malformedBody) {
    tests.push(`    @Test
    void unCuerpoQueNoEsJsonEs400PeticionMalformadaSinDetails() throws Exception {
        MvcResult response = send(${request(cases.malformedBody, { json: '{"roto":' })});
        JsonNode body = expectError(response, 400, ${java(FW.malformed.error)}, ${java(validation)}, ${java(FW.malformed.message)});
        Assertions.assertTrue(body.get("details").isNull(), "details: " + body.get("details"));
    }`);
  }
  if (cases.invalidBody) {
    // Un campo `notBlank` va EN BLANCO, no ausente: ausente lo rechaza también la rama del null.
    const payload = cases.invalidBody.message === 'must not be blank' ? JSON.stringify({ [cases.invalidBody.field]: '  ' }) : '{}';
    tests.push(`    @Test
    void unCuerpoQueIncumpleLoDeclaradoEs400ValidationErrorConElCampoEnDetails() throws Exception {
        MvcResult response = send(${request(cases.invalidBody, { json: payload })});
        JsonNode body = expectError(response, 400, ${java(FW.invalidBody.error)}, ${java(validation)}, ${java(FW.invalidBody.message)});
        Assertions.assertTrue(hasDetail(body, ${java(`${cases.invalidBody.field} ${cases.invalidBody.message}`)}), "details: " + body.get("details"));
    }`);
  }
  // G149: una regla de entrada de cada tipo (patrón, longitud, cotas de un entero), con su detalle de Bean Validation.
  for (const entry of cases.invalidRules ?? []) {
    tests.push(`    @Test
    void laReglaDeEntrada${ruleTitle(entry.kind)}Es400ConSuDetalle() throws Exception {
        MvcResult response = send(${request(entry, { json: entry.payload })});
        JsonNode body = expectError(response, 400, ${java(FW.invalidBody.error)}, ${java(validation)}, ${java(FW.invalidBody.message)});
        Assertions.assertTrue(hasDetail(body, ${java(entry.detail)}), "details: " + body.get("details"));
    }`);
  }
  if (cases.malformedPath) {
    tests.push(`    @Test
    void unUuidDeRutaMalFormadoEs400PeticionMalformada() throws Exception {
        MvcResult response = send(${request(cases.malformedPath, { json: ['POST', 'PUT', 'PATCH'].includes(cases.malformedPath.method) ? '{}' : null })});
        expectError(response, 400, ${java(FW.malformed.error)}, ${java(validation)}, ${java(FW.malformed.message)});
    }`);
  }
  if (cases.wrongMethod) {
    tests.push(`    @Test
    void unCaminoQueExisteConOtroMetodoEs405() throws Exception {
        MvcResult response = send(${request(cases.wrongMethod)});
        expectError(response, 405, ${java(FW.methodNotAllowed.error)}, null, ${java(FW.methodNotAllowed.message)});
    }`);
  }
  if (cases.upload) {
    const { url, part, fields, firstMissing, idempotencyKey } = cases.upload;
    imports.add('org.springframework.mock.web.MockMultipartFile');
    const keyHeader = idempotencyKey ? `.header(${java(idempotencyKey.name)}, ${java(idempotencyKey.value)})` : '';
    const expected = firstMissing.parameter
      ? `expectError(response, 400, ${java(FW.missingParameter.error)}, ${java(validation)}, ${java(missingParameterMessage(firstMissing.parameter))});`
      : `expectError(response, 400, "Bad Request", null, ${java(missingPartMessage(firstMissing.part))});`;
    tests.push(`    @Test
    void unaSubidaVaciaEchaEnFaltaLoPrimeroQueElMensajePide() throws Exception {
        MvcResult response = send(MockMvcRequestBuilders.multipart(${java(url)}));
        ${expected}
    }

    @Test
    void unCuerpoJsonEnUnaSubidaEs415() throws Exception {
        MvcResult response = send(MockMvcRequestBuilders.post(${java(url)}).contentType(MediaType.APPLICATION_JSON).content("{}"));
        expectError(response, 415, "Unsupported Media Type", null, ${java(FW.notMultipart.message)});
    }`);
    if (fields) {
      const params = Object.entries(fields).map(([name, value]) => `.param(${java(name)}, ${java(value)})`).join('');
      tests.push(`    @Test
    void unaSubidaCompletaLlegaASuHandler() throws Exception {
        MockMultipartFile file = new MockMultipartFile(${java(part)}, "muestra.pdf", "application/pdf", "%PDF-1.7 muestra".getBytes(StandardCharsets.UTF_8));
        MvcResult response = send(MockMvcRequestBuilders.multipart(${java(url)}).file(file)${params}${keyHeader});
        Assertions.assertFalse(List.of(400, 404, 405, 413, 415).contains(response.getResponse().getStatus()), "status " + response.getResponse().getStatus() + ": " + response.getResponse().getContentAsString(StandardCharsets.UTF_8));
    }`);
    }
  }
  if (security?.protectedPath) {
    tests.push(`    @Test
    void sinCredencialUnCaminoProtegidoEs401ExistaONo() throws Exception {
        MvcResult response = mvc.perform(MockMvcRequestBuilders.get(${java(security.protectedPath)})).andReturn();
        expectError(response, 401, ${java(FW.unauthenticated.error)}, ${java(FRAMEWORK_ERRORS.unauthenticated.code)}, ${java(FW.unauthenticated.message)});
    }`);
  }
  if (jwt && security?.forbidden) {
    const { forbidden } = security;
    tests.push(`    @Test
    void unaCredencialSinLoQueExigeLaReglaEs403() throws Exception {
        // ${forbidden.authorities.join(' o ')}
        MvcResult response = mvc.perform(MockMvcRequestBuilders.${VERB[forbidden.method]}(${java(forbidden.url)}).with(SecurityMockMvcRequestPostProcessors.jwt().jwt(token -> token.claim("sub", "keel-sin-permisos")))).andReturn();
        expectError(response, 403, ${java(FW.accessDenied.error)}, ${java(FRAMEWORK_ERRORS.accessDenied.code)}, ${java(FW.accessDenied.message)});
    }`);
  }

  let credential = '';
  if (jwt) {
    imports.add('org.springframework.security.core.authority.SimpleGrantedAuthority');
    imports.add('org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors');
    const claims = fullAccessClaims(model, plan);
    const authorities = planAuthorities(plan);
    credential = `
    /** Los claims de un token que satisface toda regla del diseño (keel-core, fullAccessClaims). */
    private static final Map<String, Object> FULL_ACCESS = Map.ofEntries(${Object.entries(claims).map(([key, value]) => `Map.entry(${java(key)}, ${javaValue(value)})`).join(', ')});

    /** La credencial de los casos: el caso mide la API, no la autorización. */
    private static RequestPostProcessor credential() {
        return SecurityMockMvcRequestPostProcessors.jwt()
                .jwt(token -> token.claims(claims -> claims.putAll(FULL_ACCESS)))
                .authorities(List.of(${authorities.map((authority) => `new SimpleGrantedAuthority(${java(authority)})`).join(', ')}));
    }
`;
  } else {
    credential = `
    /** Sin seguridad en el diseño: la petición va tal cual. */
    private static RequestPostProcessor credential() {
        return request -> request;
    }
`;
  }
  // Los puertos cuyo adaptador escribe el AGENTE y build no deja con un stub: sin bean, el contexto no arranca recién
  // generado. La prueba mide la API, no el almacén, así que van sustituidos (antes y después del agente).
  let agentPorts = '';
  if (model.storage) {
    imports.add('org.springframework.test.context.bean.override.mockito.MockitoBean');
    imports.add(`${model.service.basePackage}.domain.storage.FileStorage`);
    agentPorts = `
    /** El adaptador de almacenamiento lo escribe el agente: la prueba de la API no mide el almacén. */
    @MockitoBean
    private FileStorage fileStorage;
`;
  }
  const notFound = `${model.api.routeBase}/keel-ruta-que-no-existe`;
  const body = `/**
 * La prueba de la API: lo que el contrato fija sin depender de la lógica del agente, con los MISMOS casos que las de
 * keel-nest, keel-dotnet y keel-go (keel-core/gen/api-cases.js). Arranca el contexto con el perfil \`test\`, como
 * contextLoads. La escribe build: no la edites; si un caso no se cumple, el hueco es del generador.
 */
@SpringBootTest
@AutoConfigureMockMvc
@ActiveProfiles("test")
class ${API_TESTS_CLASS} {

    /** El orden de las claves de ErrorResponse: el del cable (keel-core, WIRE_SHAPES.errorResponse). */
    private static final List<String> ERROR_SHAPE = List.of(${WIRE_SHAPES.errorResponse.map(java).join(', ')});

    private static final JsonMapper JSON = JsonMapper.builder().build();

    @Autowired
    private MockMvc mvc;
${agentPorts}${credential}
    private MvcResult send(AbstractMockHttpServletRequestBuilder<?> request) throws Exception {
        return mvc.perform(request.with(credential())).andReturn();
    }

    private static JsonNode body(MvcResult response) throws Exception {
        return JSON.readTree(response.getResponse().getContentAsString(StandardCharsets.UTF_8));
    }

    /** ¿Lleva «details» exactamente ese texto? Cada detalle es «<campo> <mensaje>». */
    private static boolean hasDetail(JsonNode body, String detail) {
        for (JsonNode entry : body.get("details")) {
            if (detail.equals(entry.asString())) return true;
        }
        return false;
    }

    private static List<String> keys(JsonNode node) {
        return node.properties().stream().map(Map.Entry::getKey).toList();
    }

    /** Un ErrorResponse con la forma del contrato y la correlación de la propia respuesta. */
    private static JsonNode expectError(MvcResult response, int status, String error, String code, String message) throws Exception {
        String raw = response.getResponse().getContentAsString(StandardCharsets.UTF_8);
        Assertions.assertEquals(status, response.getResponse().getStatus(), raw);
        JsonNode body = JSON.readTree(raw);
        Assertions.assertEquals(ERROR_SHAPE, keys(body), raw);
        Assertions.assertEquals(status, body.get("status").asInt(), raw);
        Assertions.assertEquals(error, body.get("error").asString(), raw);
        Assertions.assertEquals(code, body.get("code").isNull() ? null : body.get("code").asString(), raw);
        Assertions.assertEquals(message, body.get("message").asString(), raw);
        Assertions.assertTrue(body.get("timestamp").asString().matches("\\\\d{4}-\\\\d{2}-\\\\d{2}T\\\\d{2}:\\\\d{2}:\\\\d{2}\\\\.\\\\d{3}Z"), raw);
        Assertions.assertEquals(response.getResponse().getHeader("X-Correlation-Id"), body.get("correlationId").asString(), raw);
        return body;
    }

    @Test
    void unaRutaQueNoExisteEs404ConErrorResponse() throws Exception {
        MvcResult response = send(MockMvcRequestBuilders.get(${java(notFound)}));
        expectError(response, 404, ${java(FW.notFound.error)}, null, ${java(FW.notFound.message)});
    }

    @Test
    void laCorrelacionRecibidaVuelveYUnaQueNoCumpleElFormatoSeSustituye() throws Exception {
        MvcResult kept = send(MockMvcRequestBuilders.get(${java(notFound)}).header("X-Correlation-Id", "pedido-42"));
        Assertions.assertEquals("pedido-42", kept.getResponse().getHeader("X-Correlation-Id"));
        MvcResult replaced = send(MockMvcRequestBuilders.get(${java(notFound)}).header("X-Correlation-Id", "con espacios\\ny saltos"));
        Assertions.assertTrue(String.valueOf(replaced.getResponse().getHeader("X-Correlation-Id")).matches("[0-9a-f-]{36}"), replaced.getResponse().getHeader("X-Correlation-Id"));
        MvcResult generated = send(MockMvcRequestBuilders.get(${java(notFound)}));
        Assertions.assertTrue(String.valueOf(generated.getResponse().getHeader("X-Correlation-Id")).matches("[0-9a-f-]{36}"), generated.getResponse().getHeader("X-Correlation-Id"));
    }

${tests.join('\n\n')}
}`;
  return [{ path: javaPath(model, null, API_TESTS_CLASS, 'test'), content: javaFile(model.service.basePackage, [...imports], body) }];
}
