// Las credenciales del arnés de integración: lo que en keel-spring da AbstractFlowIT (`tokenFor`, `serviceCredential`,
// `tokenAs`, `scopedResource`, `tokenWithScope`), en keel-nest `flow.ts` y en keel-dotnet `Support/Credentials.cs`, aquí
// como `tests/integration/credentials_test.go`: métodos de `*Scenario` (`TokenFor`, `SecondTokenFor`, `ServiceCredential`,
// `TokenAs`, `TokenWithScope`), `ScopedResource` y `Bearer`, la cabecera con la que viajan.
//
// Los valores salen de `infra/test-credentials.env`, que escribe build junto al script que siembra el proveedor
// (keel-core/gen/identity-provisioning.js): un solo productor, un solo consumidor, ningún literal inventado a los dos
// lados. Una variable de entorno del mismo nombre manda sobre el archivo.
//
// Se emite solo con capa security de token; y cada función, solo si el diseño la hace posible: sin roles no hay
// usuarios a los que pedir un token, sin `serviceAuth` no hay clientes máquina, y sin la identidad en un claim no hay
// personas (además, staticcheck rechaza lo que no se usa). Qué credencial satisface la regla de cierre (la del humo)
// lo decide keel-core (`closingCredentialOf`), la misma para los cuatro generadores.
//
// Lo que la frontera de keel-go aún rechaza (la clave de API: `ApiKey` de los otros tres) no se emite: llegará con la
// primera fixture que lo mida.

import { closingCredentialOf, usesTokenProtocol } from '@keel-system/keel-core/gen/access-plan';
import { usesIdentityHarness } from '@keel-system/keel-core/gen/features';
import { credentialClientId, tokenContract } from '@keel-system/keel-core/gen/identity-providers';
import {
  EMULATOR_MAX_SCOPE_VALUES,
  EMULATOR_PARAMS,
  EMULATOR_PERSONA_CLAIM_UNKNOWN,
  EMULATOR_SCOPE_VALUES_EXCEEDED,
  PERSONA_SUB_MAX,
  PERSONA_SUB_TOO_LONG,
  emulatorPersonaClaims,
  keycloakAdminCredentials,
  personaTokenMechanism,
  scopedTokenMechanism,
  secondUserOf,
  tokenUrl,
  TEST_USER_PASSWORD,
  userTestClient,
  usesPersonaTokens,
  usesRealmAdmin,
  usesScopedTokens
} from '@keel-system/keel-core/gen/identity-realm';
import { goString, keyedLiteral } from '../lib/go-source.js';

export { usesIdentityHarness };

/** El archivo de las credenciales, dentro del paquete de las pruebas de flujo. */
export const CREDENTIALS_FILE = 'credentials_test.go';

const roles = (model) => model.security.roles ?? [];
const machineTokens = (model) => Boolean(model.security.serviceAuth) && model.security.serviceAuth.protocol !== 'api-key';
const userTokens = (model) => roles(model).length > 0 || usesPersonaTokens(model);

/** ¿Lleva el arnés tokens? Solo con un protocolo de token: la clave de API la rechaza la frontera. */
export function usesTokenHarness(model) {
  return usesIdentityHarness(model) && usesTokenProtocol(model.security);
}

/**
 * Las cabeceras de la credencial que satisface la regla de cierre, como expresión Go dentro de un escenario (`s`):
 * null si no hay ninguna con la que llamar o el cierre es público.
 */
export function closingCredentialExpression(model) {
  if (!usesTokenHarness(model)) return null;
  const credential = closingCredentialOf(model);
  switch (credential?.kind) {
    case 'role':
      return `Bearer(s.TokenFor(${goString(credential.name)}))`;
    case 'persona':
      return `Bearer(s.TokenAs(Persona{Sub: ${goString(credential.name)}}))`;
    case 'client':
      return `Bearer(s.ServiceCredential(${goString(credential.name)}))`;
    default:
      return null;
  }
}

/** SMOKE-5: el proveedor de identidad emite las credenciales con las que van a llamar los flujos. */
export function smokeCredentialsCase(model) {
  if (!usesTokenHarness(model)) return null;
  const checks = [];
  const role = roles(model)[0];
  const client = machineTokens(model) ? model.security.serviceClients?.[0]?.name : null;
  // TokenFor y ServiceCredential ya terminan el escenario si el proveedor no da el token; el humo solo los ejerce.
  if (role) checks.push(`\t\tif s.TokenFor(${goString(role)}) == "" {\n\t\t\ts.Error(${goString(`el proveedor no devolvió token para el rol '${role}'`)})\n\t\t}`);
  if (client) {
    checks.push(`\t\tif s.ServiceCredential(${goString(client)}) == "" {\n\t\t\ts.Error(${goString(`no hay credencial de máquina para '${client}': revisa infra/test-credentials.env`)})\n\t\t}`);
  }
  if (checks.length === 0) return null;
  return `\tf.Scenario("SMOKE-5: el proveedor de identidad emite credenciales", func(s *Scenario) {
\t\t// Sin ellas, cada flujo autenticado fallaría con un 401 que parece de negocio. ¿Se sembró el proveedor (infra/init-keycloak.sh)?
${checks.join('\n')}
\t})`;
}

/** Los imports que puede usar `credentials_test.go`: el colector deja solo los que el cuerpo usa. */
export const CREDENTIALS_IMPORTS = [
  'context',
  'encoding/base64',
  'encoding/json',
  'errors',
  'fmt',
  'io',
  'maps',
  'net/http',
  'net/url',
  'os',
  'path/filepath',
  'slices',
  'strings',
  'sync',
  'time',
  'unicode/utf16'
];

/** El cuerpo de `credentials_test.go`, o null sin tokens. */
export function credentialsBody(model) {
  if (!usesTokenHarness(model)) return null;
  const parts = [readerGo(), tokenCacheGo(model)];
  if (userTokens(model)) parts.push(passwordGrantGo(model));
  if (roles(model).length > 0) parts.push(tokenForGo());
  if (machineTokens(model)) parts.push(serviceCredentialGo(model));
  if (model.security.scoping) parts.push(scopedResourceGo(model));
  if (usesPersonaTokens(model)) parts.push(personaTokenMechanism(model) === 'emulator' ? emulatorPersonaGo(model) : personaGo(model));
  if (usesScopedTokens(model)) parts.push(scopedTokenMechanism(model) === 'emulator' ? emulatorScopedGo(model) : scopedTokenGo(model));
  if (usesRealmAdmin(model)) parts.push(adminGo(model));
  return parts.join('\n\n');
}

function readerGo() {
  return String.raw`// Las credenciales del proveedor de identidad de prueba para los flujos. Cada valor sale, por orden, de la variable de
// entorno, de infra/test-credentials.env —lo escribe build junto al script que siembra el proveedor: los nombres de
// cliente y los secretos tienen un ÚNICO productor— o del valor convencional.

// Bearer es la cabecera Authorization de un token: s.Get(ruta, Bearer(s.TokenFor("rol"))). Si el escenario necesita
// otra cabecera, se añade a la que devuelve (Set) o se pasa aparte: Get y compañía las juntan.
func Bearer(token string) http.Header {
	return http.Header{"Authorization": {"Bearer " + token}}
}

// credential es un valor de credencial: el entorno, después infra/test-credentials.env, después fallback.
func credential(name, fallback string) string {
	if value := strings.TrimSpace(os.Getenv(name)); value != "" {
		return value
	}
	if value, ok := provisioned()[name]; ok {
		return value
	}
	return fallback
}

// provisioned son las líneas NOMBRE=valor de infra/test-credentials.env; sin el archivo, ninguna.
var provisioned = sync.OnceValue(func() map[string]string {
	values := map[string]string{}
	root, err := projectRoot()
	if err != nil {
		return values
	}
	data, err := os.ReadFile(filepath.Join(root, "infra", "test-credentials.env"))
	if err != nil {
		return values
	}
	for line := range strings.Lines(string(data)) {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		if name, value, ok := strings.Cut(line, "="); ok && strings.TrimSpace(name) != "" {
			values[strings.TrimSpace(name)] = strings.TrimSpace(value)
		}
	}
	return values
})`;
}

function tokenCacheGo(model) {
  return String.raw`// identityClient pide los tokens, con su plazo. No es el de los escenarios: pedir un token no es un intercambio que
// el escenario afirme, y no entra en su evidencia.
var identityClient = &http.Client{Timeout: 20 * time.Second}

// renewalMargin es el margen con el que se renueva un token antes de su exp.
const renewalMargin = 30 * time.Second

// tokens guarda cada token por su clave (el usuario, el cliente o la persona) durante la suite.
var tokens = struct {
	sync.Mutex
	byKey map[string]string
}{byKey: map[string]string{}}

// cachedToken es el token guardado con key, pedido de nuevo con mint si le queda poca vida. El realm de prueba
// emite tokens de CINCO minutos: un flujo con esperas reales se pasa de ahí, y un token guardado en una variable
// empieza a dar 401 a mitad del flujo, con un síntoma que no se parece a su causa.
func cachedToken(key string, mint func() (string, error)) (string, error) {
	tokens.Lock()
	cached, ok := tokens.byKey[key]
	tokens.Unlock()
	if ok && !expiresWithin(cached, renewalMargin) {
		return cached, nil
	}
	fresh, err := mint()
	if err != nil {
		return "", err
	}
	tokens.Lock()
	tokens.byKey[key] = fresh
	tokens.Unlock()
	return fresh, nil
}

// expiresWithin dice si a token le queda menos de margin. Uno cuyo exp no se lee se da por caducado.
func expiresWithin(token string, margin time.Duration) bool {
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return true
	}
	payload, err := base64.RawURLEncoding.DecodeString(strings.TrimRight(parts[1], "="))
	if err != nil {
		return true
	}
	var claims struct {
		Exp *float64 ` + '`json:"exp"`' + String.raw`
	}
	if json.Unmarshal(payload, &claims) != nil || claims.Exp == nil {
		return true
	}
	return !time.Now().Add(margin).Before(time.Unix(int64(*claims.Exp), 0))
}

// tokenURL es el endpoint de token del proveedor (AUTH_TOKEN_URL).
func tokenURL() string {
	return credential("AUTH_TOKEN_URL", ${goString(tokenUrl(model))})
}

// requestToken pide un token al proveedor con el formulario form.
func requestToken(ctx context.Context, form url.Values) (string, error) {
	return postForm(ctx, tokenURL(), form, "¿Está la infraestructura arriba y sembrada (bash infra/up.sh)?")
}

// postForm manda form a endpoint y devuelve el access_token de la respuesta; si no llega, el error lleva hint.
func postForm(ctx context.Context, endpoint string, form url.Values, hint string) (string, error) {
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, strings.NewReader(form.Encode()))
	if err != nil {
		return "", fmt.Errorf("armar la petición de token a %s: %w", endpoint, err)
	}
	request.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	response, err := identityClient.Do(request)
	if err != nil {
		return "", fmt.Errorf("el proveedor de identidad (%s) no responde: %w. %s", endpoint, err, hint)
	}
	defer response.Body.Close()
	body, err := io.ReadAll(response.Body)
	if err != nil {
		return "", fmt.Errorf("leer la respuesta del proveedor de identidad: %w", err)
	}
	if response.StatusCode != http.StatusOK {
		return "", fmt.Errorf("el proveedor de identidad (%s) devolvió %d: %s. %s", endpoint, response.StatusCode, body, hint)
	}
	var granted struct {
		AccessToken string ` + '`json:"access_token"`' + String.raw`
	}
	if json.Unmarshal(body, &granted) != nil || granted.AccessToken == "" {
		return "", fmt.Errorf("el proveedor de identidad no devolvió access_token: %s", body)
	}
	return granted.AccessToken, nil
}`;
}

function passwordGrantGo(model) {
  return String.raw`// passwordGrant pide el token de un usuario del realm con el cliente público de prueba.
func passwordGrant(ctx context.Context, username string) (string, error) {
	return requestToken(ctx, url.Values{
		"grant_type": {"password"},
		"client_id":  {credential("AUTH_TEST_CLIENT", ${goString(userTestClient(model))})},
		"username":   {username},
		"password":   {credential("AUTH_TEST_PASSWORD", ${goString(TEST_USER_PASSWORD)})},
	})
}`;
}

function tokenForGo() {
  return String.raw`// TokenFor es el token de acceso del usuario de prueba con el rol role. El realm siembra DOS usuarios por rol
// (SecondTokenFor es el segundo, para los escenarios de titularidad) y uno autenticado sin roles: TokenFor("no-role").
// Se llama en CADA petición y no se guarda lo que devuelve: el token dura cinco minutos y se renueva aquí.
func (s *Scenario) TokenFor(role string) string {
	s.Helper()
	return s.userToken(role)
}

// SecondTokenFor es el token del SEGUNDO usuario del rol role (${secondUserOf('<rol>')}): otro titular con los mismos permisos.
func (s *Scenario) SecondTokenFor(role string) string {
	s.Helper()
	return s.userToken(${secondUserGo()})
}

// userToken es el token del usuario username, o el escenario termina aquí.
func (s *Scenario) userToken(username string) string {
	s.Helper()
	token, err := cachedToken("user:"+username, func() (string, error) { return passwordGrant(s.Context(), username) })
	if err != nil {
		s.Fatalf("token del usuario %q: %v", username, err)
	}
	return token
}`;
}

/** El nombre del segundo usuario de un rol, en Go, a partir de la misma convención que siembra el realm. */
function secondUserGo() {
  const suffix = secondUserOf('');
  return `role + ${goString(suffix)}`;
}

function serviceCredentialGo(model) {
  // Con un proveedor que genera el id de cada cliente, el client_id que se manda es ese id (AUTH_CLIENT_ID_<CLIENTE>), no el nombre.
  if (!tokenContract(model.stack?.auth).opaqueClients) {
    return String.raw`// ServiceCredential es el token de máquina (client_credentials) del cliente client: uno de security.serviceClients o de
// la matriz de prueba (test-m2m-*). El secreto sale de infra/test-credentials.env. Se llama en cada petición.
func (s *Scenario) ServiceCredential(client string) string {
	s.Helper()
	secret := credential(clientSecretVariable(client), "")
	if secret == "" {
		secret = credential("AUTH_CLIENT_SECRET", client+"-secret")
	}
	token, err := cachedToken("client:"+client, func() (string, error) {
		return requestToken(s.Context(), url.Values{"grant_type": {"client_credentials"}, "client_id": {client}, "client_secret": {secret}})
	})
	if err != nil {
		s.Fatalf("credencial de máquina de %q: %v", client, err)
	}
	return token
}

// clientSecretVariable es la variable del secreto propio de un cliente: AUTH_CLIENT_SECRET_<CLIENTE>.
func clientSecretVariable(client string) string {
	return "AUTH_CLIENT_SECRET_" + strings.Map(func(r rune) rune {
		if r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' {
			return r
		}
		return '_'
	}, strings.ToUpper(client))
}`;
  }
  return String.raw`// ServiceCredential es el token de máquina (client_credentials) del cliente client: uno de security.serviceClients o de
// la matriz de prueba (test-m2m-*). El secreto sale de infra/test-credentials.env, y el client_id es el id que el
// proveedor generó para el cliente (AUTH_CLIENT_ID_<CLIENTE>); sin él, el nombre. Se llama en cada petición.
func (s *Scenario) ServiceCredential(client string) string {
	s.Helper()
	secret := credential("AUTH_CLIENT_SECRET_"+clientVariableSuffix(client), "")
	if secret == "" {
		secret = credential("AUTH_CLIENT_SECRET", client+"-secret")
	}
	clientID := s.ClientID(client)
	token, err := cachedToken("client:"+client, func() (string, error) {
		return requestToken(s.Context(), url.Values{"grant_type": {"client_credentials"}, "client_id": {clientID}, "client_secret": {secret}})
	})
	if err != nil {
		s.Fatalf("credencial de máquina de %q: %v", client, err)
	}
	return token
}

// ClientID es el id que el proveedor generó para el cliente (AUTH_CLIENT_ID_<CLIENTE>); sin él, el nombre. Es el client_id
// del token de ServiceCredential(client): el valor que tiene que llevar un dato que el servicio casa con la credencial (los
// credentialKeys de un alta), no el nombre declarado (G168).
func (s *Scenario) ClientID(client string) string {
	s.Helper()
	return credential("AUTH_CLIENT_ID_"+clientVariableSuffix(client), client)
}

${CLIENT_VARIABLE_SUFFIX_GO}`;
}

const CLIENT_VARIABLE_SUFFIX_GO = String.raw`// clientVariableSuffix es el sufijo de las variables de un cliente en infra/test-credentials.env: su nombre en
// mayúsculas, con '_' en lo que no es letra ni dígito.
func clientVariableSuffix(client string) string {
	return strings.Map(func(r rune) rune {
		if r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' {
			return r
		}
		return '_'
	}, strings.ToUpper(client))
}`;

function scopedResourceGo(model) {
  const { claim, exemptRoles, testResource } = model.security.scoping;
  return String.raw`// ScopedResource es el recurso al que alcanzan los usuarios de prueba NO exentos del alcance por recurso (el claim ${claim} de
// su token). No lo escribas a mano en un escenario: sale de infra/test-credentials.env. Los roles exentos
// (${exemptRoles.join(', ') || 'ninguno'}) no llevan el claim: alcanzan cualquier recurso.
func ScopedResource() string {
	return credential("AUTH_SCOPED_RESOURCE", ${goString(testResource)})
}`;
}

function scopedTokenGo(model) {
  const { claim } = model.security.scoping;
  return String.raw`// scopedUsers son los usuarios del alcance que esta suite ya dejó en el realm.
var scopedUsers = struct {
	sync.Mutex
	done map[string]bool
}{done: map[string]bool{}}

// TokenWithScope es el token de un usuario del rol role cuyo claim ${claim} enumera EXACTAMENTE values; sin valores, el usuario
// del rol SIN el claim. Es lo que necesita «un titular con otro alcance». Se llama en cada petición, como TokenFor.
func (s *Scenario) TokenWithScope(role string, values ...string) string {
	s.Helper()
	wanted := slices.Compact(slices.Sorted(slices.Values(values)))
	username := fmt.Sprintf("scoped-%s-%x", role, javaStringHash(strings.Join(wanted, "\n")))
	token, err := cachedToken("scope:"+username, func() (string, error) {
		if err := ensureScopedUser(s.Context(), username, role, wanted); err != nil {
			return "", err
		}
		return passwordGrant(s.Context(), username)
	})
	if err != nil {
		s.Fatalf("token del usuario del alcance %q: %v", username, err)
	}
	return token
}

// javaStringHash es el String.hashCode de Java sobre las unidades UTF-16: el nombre del usuario es el MISMO que en
// keel-spring, keel-nest y keel-dotnet, así que la siguiente ejecución lo reutiliza.
func javaStringHash(text string) uint32 {
	var hash uint32
	for _, unit := range utf16.Encode([]rune(text)) {
		hash = 31*hash + uint32(unit)
	}
	return hash
}

// ensureScopedUser da de alta (una vez por rol y valores) al usuario con el rol y el atributo ${claim}, que el mapper
// sembrado por infra/init-keycloak.sh proyecta al claim; si ya existe, no se toca. Se comprueba lo que falla en silencio: que
// el atributo quedara guardado (el User Profile descarta lo que no conoce, y el token saldría sin claim).
func ensureScopedUser(ctx context.Context, username, role string, values []string) error {
	scopedUsers.Lock()
	defer scopedUsers.Unlock()
	if scopedUsers.done[username] {
		return nil
	}
	admin, err := adminToken(ctx)
	if err != nil {
		return err
	}
	id, err := userID(ctx, admin, username)
	if err != nil {
		return err
	}
	if id == "" {
		user := map[string]any{
			"username":        username,
			"enabled":         true,
			"email":           username + "@example.com",
			"emailVerified":   true,
			"firstName":       "Test",
			"lastName":        "Scoped",
			"requiredActions": []string{},
			"credentials":     []map[string]any{{"type": "password", "value": credential("AUTH_TEST_PASSWORD", ${goString(TEST_USER_PASSWORD)}), "temporary": false}},
		}
		if len(values) > 0 {
			user["attributes"] = map[string]any{${goString(claim)}: values}
		}
		if _, err := adminCall[any](ctx, admin, http.MethodPost, "/users", user); err != nil {
			return err
		}
		if id, err = userID(ctx, admin, username); err != nil {
			return err
		}
		if id == "" {
			return fmt.Errorf("keycloak no dio de alta al usuario del alcance %s", username)
		}
		realmRole, err := adminCall[map[string]any](ctx, admin, http.MethodGet, "/roles/"+url.PathEscape(role), nil)
		if err != nil {
			return err
		}
		if _, err := adminCall[any](ctx, admin, http.MethodPost, "/users/"+url.PathEscape(id)+"/role-mappings/realm", []any{realmRole}); err != nil {
			return err
		}
	}
	stored, err := adminCall[struct {
		Attributes map[string][]string ` + '`json:"attributes"`' + String.raw`
	}](ctx, admin, http.MethodGet, "/users/"+url.PathEscape(id), nil)
	if err != nil {
		return err
	}
	got := slices.Compact(slices.Sorted(slices.Values(stored.Attributes[${goString(claim)}])))
	if !slices.Equal(got, values) {
		return fmt.Errorf("el usuario del alcance %s tiene ${claim}=%v y el escenario pidió %v: ¿se ejecutó infra/init-keycloak.sh (User Profile)?", username, got, values)
	}
	scopedUsers.done[username] = true
	return nil
}`;
}

// El tipo Persona, el mismo con el realm y con el emulador.
const PERSONA_TYPE = String.raw`// Persona es el llamante de un escenario que el diseño identifica por un claim: «el perfil de sub-ana-001», «el mismo
// token sin email». TokenFor no puede darlo (su sub lo asigna el realm y no lleva más claims), y TokenAs sí.
type Persona struct {
	// Sub es el claim sub exacto del token.
	Sub string
	// Claims son los claims que lleva el token además del sub (nunca el sub).
	Claims map[string]string
	// Without son los claims que el token NO lleva: «el mismo token sin email».
	Without []string
	// Role es el rol de realm de la persona; vacío, ninguno.
	Role string
}

`;

function personaGo(model) {
  return String.raw`${PERSONA_TYPE}// TokenAs es el token de la persona p: la da de alta (o la deja como la pide el escenario) por la API de
// administración del realm y pide su token. Se llama en cada petición, como TokenFor.
func (s *Scenario) TokenAs(p Persona) string {
	s.Helper()
	if _, ok := p.Claims["sub"]; ok || slices.Contains(p.Without, "sub") {
		s.Fatal("el sub de la persona va en Persona.Sub, no entre sus claims")
	}
	claims, err := json.Marshal(p.Claims)
	if err != nil {
		s.Fatalf("los claims de la persona %q: %v", p.Sub, err)
	}
	// Los claims QUITADOS también entran en la clave: «sin email» es otro token que «con email».
	key := "persona|" + p.Sub + "|" + p.Role + "|" + string(claims) + "|" + strings.Join(personaClaims(p), ",")
	token, err := cachedToken(key, func() (string, error) {
		if err := ensurePersona(s.Context(), p); err != nil {
			return "", err
		}
		return passwordGrant(s.Context(), p.Sub)
	})
	if err != nil {
		s.Fatalf("token de la persona %q: %v", p.Sub, err)
	}
	return token
}

// personaClaims son los claims que la persona nombra, los que lleva y los que no, ordenados.
func personaClaims(p Persona) []string {
	names := slices.Concat(slices.Collect(maps.Keys(p.Claims)), p.Without)
	slices.Sort(names)
	return slices.Compact(names)
}

// personas es lo que esta suite ya dejó en el realm: el User Profile preparado, los mappers de claim y cada persona
// como quedó. Un mutex para todo: dar de alta a una persona son varias llamadas que no se pueden cruzar.
var personas = struct {
	sync.Mutex
	realmReady bool
	mappers    map[string]bool
	applied    map[string]string
}{mappers: map[string]bool{}, applied: map[string]string{}}

// ensurePersona deja a la persona como la pide el escenario. Tres cosas que no son evidentes y costaron una pasada
// cada una en keel-spring: el alta va por partialImport (Keycloak 26 ignora el id de POST /users, y el sub es el id),
// los claims salen de atributos propios (kp_<claim>) con un mapper por claim, y el User Profile deja de exigir email
// y nombre.
func ensurePersona(ctx context.Context, p Persona) error {
	if len(p.Sub) > ${PERSONA_SUB_MAX} {
		return fmt.Errorf("el sub %q tiene %d caracteres. ${PERSONA_SUB_TOO_LONG}", p.Sub, len(p.Sub))
	}
	personas.Lock()
	defer personas.Unlock()
	admin, err := adminToken(ctx)
	if err != nil {
		return err
	}
	if !personas.realmReady {
		if err := preparePersonaRealm(ctx, admin); err != nil {
			return err
		}
		personas.realmReady = true
	}
	for _, claim := range personaClaims(p) {
		if personas.mappers[claim] {
			continue
		}
		if err := ensurePersonaMapper(ctx, admin, claim); err != nil {
			return err
		}
		personas.mappers[claim] = true
	}
	claims, err := json.Marshal(p.Claims)
	if err != nil {
		return fmt.Errorf("los claims de la persona %s: %w", p.Sub, err)
	}
	applied := p.Role + "|" + string(claims)
	if personas.applied[p.Sub] == applied {
		return nil
	}
	attributes := map[string]any{}
	for name, value := range p.Claims {
		attributes["kp_"+name] = []string{value}
	}
	user := map[string]any{
		"username":        p.Sub,
		"enabled":         true,
		"emailVerified":   true,
		"requiredActions": []string{},
		"attributes":      attributes,
	}
	id, err := userID(ctx, admin, p.Sub)
	if err != nil {
		return err
	}
	if id != "" && id != p.Sub {
		// Resto de otra ejecución creado con un id aleatorio: con él, el sub no sería el pedido.
		if _, err := adminCall[any](ctx, admin, http.MethodDelete, "/users/"+url.PathEscape(id), nil); err != nil {
			return err
		}
		id = ""
	}
	if id == "" {
		created := maps.Clone(user)
		created["id"] = p.Sub
		created["credentials"] = []map[string]any{{"type": "password", "value": credential("AUTH_TEST_PASSWORD", ${goString(TEST_USER_PASSWORD)}), "temporary": false}}
		if _, err := adminCall[any](ctx, admin, http.MethodPost, "/partialImport", map[string]any{"ifResourceExists": "SKIP", "users": []any{created}}); err != nil {
			return err
		}
		if id, err = userID(ctx, admin, p.Sub); err != nil {
			return err
		}
		if id != p.Sub {
			return fmt.Errorf("el realm no respetó el id pedido para la persona %s (asignó %q): el claim sub del token no sería el del escenario", p.Sub, id)
		}
	} else if _, err := adminCall[any](ctx, admin, http.MethodPut, "/users/"+url.PathEscape(id), user); err != nil {
		return err
	}
	if err := syncPersonaRole(ctx, admin, id, p.Role); err != nil {
		return err
	}
	personas.applied[p.Sub] = applied
	return nil
}

// syncPersonaRole deja a la persona con el rol pedido y SOLO ese, también cuando ya existía: el PUT del usuario no toca
// sus role mappings, así que «la misma persona sin rol» después de pedirla con rol conservaba el rol (concedía de más), y
// al revés no lo ganaba. Los default-roles-<realm> se quedan: los pone el realm a todo usuario.
func syncPersonaRole(ctx context.Context, admin, id, role string) error {
	route := "/users/" + url.PathEscape(id) + "/role-mappings/realm"
	mappings, err := adminCall[[]map[string]any](ctx, admin, http.MethodGet, route, nil)
	if err != nil {
		return err
	}
	held := false
	var stale []map[string]any
	for _, mapping := range mappings {
		name, _ := mapping["name"].(string)
		switch {
		case name == role:
			held = true
		case !strings.HasPrefix(name, "default-roles-"):
			stale = append(stale, mapping)
		}
	}
	if len(stale) > 0 {
		if _, err := adminCall[any](ctx, admin, http.MethodDelete, route, stale); err != nil {
			return err
		}
	}
	if role == "" || held {
		return nil
	}
	realmRole, err := adminCall[map[string]any](ctx, admin, http.MethodGet, "/roles/"+url.PathEscape(role), nil)
	if err != nil {
		return err
	}
	_, err = adminCall[any](ctx, admin, http.MethodPost, route, []any{realmRole})
	return err
}

// preparePersonaRealm deja el User Profile del realm con email y nombre opcionales y admite atributos no declarados.
func preparePersonaRealm(ctx context.Context, admin string) error {
	profile, err := adminCall[map[string]any](ctx, admin, http.MethodGet, "/users/profile", nil)
	if err != nil {
		return err
	}
	attributes, _ := profile["attributes"].([]any)
	for _, attribute := range attributes {
		if entry, ok := attribute.(map[string]any); ok && slices.Contains([]any{"email", "firstName", "lastName"}, entry["name"]) {
			delete(entry, "required")
		}
	}
	profile["unmanagedAttributePolicy"] = "ENABLED"
	_, err = adminCall[any](ctx, admin, http.MethodPut, "/users/profile", profile)
	return err
}

// ensurePersonaMapper pone en el cliente de prueba un mapper que saca el claim claim del atributo kp_<claim>.
func ensurePersonaMapper(ctx context.Context, admin, claim string) error {
	clientID := credential("AUTH_TEST_CLIENT", ${goString(userTestClient(model))})
	clients, err := adminCall[[]map[string]any](ctx, admin, http.MethodGet, "/clients?clientId="+url.QueryEscape(clientID), nil)
	if err != nil {
		return err
	}
	if len(clients) == 0 {
		return fmt.Errorf("no existe el cliente de prueba %q (¿se ejecutó infra/init-keycloak.sh?)", clientID)
	}
	internalID, _ := clients[0]["id"].(string)
	route := "/clients/" + url.PathEscape(internalID) + "/protocol-mappers/models"
	existing, err := adminCall[[]map[string]any](ctx, admin, http.MethodGet, route, nil)
	if err != nil {
		return err
	}
	name := "persona-" + claim
	if slices.ContainsFunc(existing, func(mapper map[string]any) bool { return mapper["name"] == name }) {
		return nil
	}
	_, err = adminCall[any](ctx, admin, http.MethodPost, route, map[string]any{
		"name":           name,
		"protocol":       "openid-connect",
		"protocolMapper": "oidc-usermodel-attribute-mapper",
		"config": map[string]string{
			"user.attribute":       "kp_" + claim,
			"claim.name":           claim,
			"jsonType.label":       "String",
			"access.token.claim":   "true",
			"id.token.claim":       "true",
			"userinfo.token.claim": "true",
		},
	})
	return err
}`;
}

/** El password grant del cliente de usuario contra el emulador, como campos de `url.Values` alineados por gofmt. */
function emulatorForm(model, username, extra) {
  const pairs = [
    ['"grant_type"', '{"password"}'],
    ['"client_id"', `{credential("AUTH_TEST_CLIENT", ${goString(credentialClientId(model.stack.auth, userTestClient(model)))})}`],
    ['"username"', `{${username}}`],
    ['"password"', `{credential("AUTH_TEST_PASSWORD", ${goString(TEST_USER_PASSWORD)})}`],
    ...extra
  ];
  return `form := url.Values{\n${keyedLiteral(pairs, '\t\t').join('\n')}\n\t}`;
}

/**
 * `TokenAs` contra el EMULADOR del proveedor (incremento 4.3 de PLAN-PROVEEDOR-IDENTIDAD.md): no hay usuarios que dar de
 * alta, la persona viaja en la petición con los parámetros de `EMULATOR_PARAMS`. La referencia de lo que manda es
 * `emulatorPersonaForm`; la del emulador que la recibe, `emulator-check` de keel-core. La petición va en una función libre,
 * `personaToken`, para que `emulator-harness-check` la ejecute sin escenario.
 */
function emulatorPersonaGo(model) {
  const P = EMULATOR_PARAMS;
  const claims = emulatorPersonaClaims(model);
  return String.raw`${PERSONA_TYPE}// personaClaimNames son los claims que una persona puede llevar en el emulador del proveedor: los que el diseño lee del
// token. El emulador no guarda usuarios; cada forma de token (con rol o sin él, y qué claims lleva) es un mapping de su
// configuración.
var personaClaimNames = []string{${claims.map(goString).join(', ')}}

// TokenAs es el token de la persona p, pedido al emulador del proveedor con la forma de la persona en la petición. Se
// llama en cada petición, como TokenFor.
func (s *Scenario) TokenAs(p Persona) string {
	s.Helper()
	token, err := personaToken(s.Context(), p)
	if err != nil {
		s.Fatalf("token de la persona %q: %v", p.Sub, err)
	}
	return token
}

// personaToken pide al emulador el token de la persona p: los claims que lleva (sin los de Without), ordenados.
func personaToken(ctx context.Context, p Persona) (string, error) {
	if _, ok := p.Claims["sub"]; ok || slices.Contains(p.Without, "sub") {
		return "", errors.New("el sub de la persona va en Persona.Sub, no entre sus claims")
	}
	var names []string
	for name := range p.Claims {
		if !slices.Contains(p.Without, name) {
			names = append(names, name)
		}
	}
	slices.Sort(names)
	for _, name := range names {
		if !slices.Contains(personaClaimNames, name) {
			return "", fmt.Errorf("TokenAs: %s: %s", name, ${goString(EMULATOR_PERSONA_CLAIM_UNKNOWN)})
		}
	}
	shape := "norole"
	if p.Role != "" {
		shape = "role"
	}
	${emulatorForm(model, 'p.Sub', [
    [goString(P.persona), '{shape + ":" + strings.Join(names, ",")}'],
    [goString(P.sub), '{p.Sub}']
  ])}
	if p.Role != "" {
		form.Set(${goString(P.role)}, p.Role)
	}
	for _, name := range names {
		form.Set(${goString(P.claimPrefix)}+name, p.Claims[name])
	}
	return cachedToken("persona|"+form.Encode(), func() (string, error) {
		return requestToken(ctx, form)
	})
}`;
}

/** `TokenWithScope` contra el EMULADOR: un mapping por aridad, cada valor en su parámetro (`emulatorScopedForm`). */
function emulatorScopedGo(model) {
  const P = EMULATOR_PARAMS;
  const { claim } = model.security.scoping;
  return String.raw`// TokenWithScope es el token de un usuario del rol role cuyo claim ${claim} enumera EXACTAMENTE values; sin valores, el usuario
// del rol SIN el claim. El emulador del proveedor lo da sin estado: un mapping por cantidad de valores, hasta ${EMULATOR_MAX_SCOPE_VALUES}. Se
// llama en cada petición, como TokenFor.
func (s *Scenario) TokenWithScope(role string, values ...string) string {
	s.Helper()
	token, err := scopedToken(s.Context(), role, values)
	if err != nil {
		s.Fatalf("token del titular del alcance del rol %q: %v", role, err)
	}
	return token
}

// scopedToken pide al emulador el token del titular del rol role con esos valores, distintos y ordenados.
func scopedToken(ctx context.Context, role string, values []string) (string, error) {
	wanted := slices.Compact(slices.Sorted(slices.Values(values)))
	if len(wanted) > ${EMULATOR_MAX_SCOPE_VALUES} {
		return "", fmt.Errorf("TokenWithScope: %d valores: %s", len(wanted), ${goString(EMULATOR_SCOPE_VALUES_EXCEEDED)})
	}
	username := fmt.Sprintf("scoped-%s-%x", role, javaStringHash(strings.Join(wanted, "\n")))
	${emulatorForm(model, 'username', [
    [goString(P.scoped), '{fmt.Sprint(len(wanted))}'],
    [goString(P.user), '{username}'],
    [goString(P.role), '{role}']
  ])}
	for i, value := range wanted {
		form.Set(fmt.Sprintf(${goString(`${P.valuePrefix}%d`)}, i+1), value)
	}
	return cachedToken("scope:"+username, func() (string, error) {
		return requestToken(ctx, form)
	})
}

// javaStringHash es el String.hashCode de Java sobre las unidades UTF-16: el nombre del titular es el MISMO que en
// keel-spring, keel-nest y keel-dotnet.
func javaStringHash(text string) uint32 {
	var hash uint32
	for _, unit := range utf16.Encode([]rune(text)) {
		hash = 31*hash + uint32(unit)
	}
	return hash
}`;
}

function adminGo(model) {
  const admin = keycloakAdminCredentials();
  return String.raw`// userID es el id del usuario username (Keycloak lo guarda en minúsculas), o "" si no existe.
func userID(ctx context.Context, admin, username string) (string, error) {
	users, err := adminCall[[]map[string]any](ctx, admin, http.MethodGet, "/users?exact=true&username="+url.QueryEscape(username), nil)
	if err != nil {
		return "", err
	}
	for _, user := range users {
		if name, _ := user["username"].(string); strings.EqualFold(name, username) {
			id, _ := user["id"].(string)
			return id, nil
		}
	}
	return "", nil
}

// adminToken es un token de administración del realm master, con las credenciales de infra/test-credentials.env.
func adminToken(ctx context.Context) (string, error) {
	base, _, err := keycloakRealm()
	if err != nil {
		return "", err
	}
	return postForm(ctx, base+"/realms/master/protocol/openid-connect/token", url.Values{
		"grant_type": {"password"},
		"client_id":  {"admin-cli"},
		"username":   {credential("AUTH_ADMIN_USER", ${goString(admin.user)})},
		"password":   {credential("AUTH_ADMIN_PASSWORD", ${goString(admin.password)})},
	}, "Revisa AUTH_ADMIN_USER y AUTH_ADMIN_PASSWORD en infra/test-credentials.env.")
}

// adminCall llama a la API de administración del realm de prueba y lee la respuesta como T (sin cuerpo, su cero).
func adminCall[T any](ctx context.Context, admin, method, route string, body any) (T, error) {
	var result T
	base, realm, err := keycloakRealm()
	if err != nil {
		return result, err
	}
	var payload io.Reader
	if body != nil {
		data, err := json.Marshal(body)
		if err != nil {
			return result, fmt.Errorf("serializar la petición de administración %s %s: %w", method, route, err)
		}
		payload = strings.NewReader(string(data))
	}
	request, err := http.NewRequestWithContext(ctx, method, base+"/admin/realms/"+url.PathEscape(realm)+route, payload)
	if err != nil {
		return result, fmt.Errorf("armar la petición de administración %s %s: %w", method, route, err)
	}
	request.Header.Set("Authorization", "Bearer "+admin)
	if body != nil {
		request.Header.Set("Content-Type", "application/json")
	}
	response, err := identityClient.Do(request)
	if err != nil {
		return result, fmt.Errorf("administración del realm %s %s: %w", method, route, err)
	}
	defer response.Body.Close()
	data, err := io.ReadAll(response.Body)
	if err != nil {
		return result, fmt.Errorf("leer la respuesta de administración %s %s: %w", method, route, err)
	}
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return result, fmt.Errorf("administración del realm %s %s devolvió %d: %s", method, route, response.StatusCode, data)
	}
	if len(data) == 0 {
		return result, nil
	}
	if err := json.Unmarshal(data, &result); err != nil {
		return result, fmt.Errorf("leer la respuesta de administración %s %s: %w", method, route, err)
	}
	return result, nil
}

// keycloakRealm son la base del servidor y el nombre del realm, sacados de AUTH_TOKEN_URL: una sola fuente de los dos.
func keycloakRealm() (base, realm string, err error) {
	endpoint := tokenURL()
	base, rest, ok := strings.Cut(endpoint, "/realms/")
	if !ok {
		return "", "", errors.New("la variable AUTH_TOKEN_URL no es el endpoint de token de un realm de Keycloak: " + endpoint)
	}
	realm, _, _ = strings.Cut(rest, "/")
	return base, realm, nil
}`;
}
