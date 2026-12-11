#!/usr/bin/env node
// Restaura, compila, prueba y ARRANCA de verdad el proyecto que genera keel-dotnet.
//
// Por qué no está en `npm test`: necesita el SDK de .NET 10, red (NuGet descarga los paquetes la primera
// vez) y podman o docker (el servidor de referencia persiste en PostgreSQL), y tarda minutos. La suite de este paquete compara el texto emitido; esto es lo único que dice que
// ese texto es una solución que compila sin un solo warning, que sus pruebas pasan, que lo que NuGet
// resuelve tiene licencia permisiva (transitivas incluidas) y que el servidor arranca y responde a sus
// sondas con el contrato de los otros dos generadores. Es el equivalente de `ts-check` de keel-nest y de
// `compile-check` de keel-spring, y como ellos se lanza antes de dar por bueno cualquier cambio en lo que
// se emite.
//
//   node packages/keel-dotnet/scripts/cs-check.js [--keep] [--sabotage=<id>] [--fixtures [--only=<diseño,…>]] [--database=mysql]
//   npm run cs-check --workspace packages/keel-dotnet
//
// --keep deja el proyecto generado (y dice dónde) para inspeccionarlo.
//
// --database=mysql genera el proyecto de referencia sobre MySQL (el proveedor de Microting, el baseline de `dotnet ef`
// contra su dialecto) y lo arranca contra un MySQL de verdad. Sin él, sobre PostgreSQL.
//
// --sabotage=<id> rompe lo emitido CONSERVANDO LA FORMA (sigue compilando) y el check tiene que salir rojo
// en las pruebas, con las de esa regla y solo esas:
//   decimal-scale     el decimal se escribe normalizado (2.50 → 2.5)
//   decimal-exact     el decimal con más de 28 decimales se redondea en silencio en vez de rechazarse
//   timestamp-format  el instante se escribe sin los ceros finales del milisegundo (.000 → nada)
//   utf8              vuelve el codificador por defecto, que escapa lo que no es ASCII
//   wiring            el registro pierde el handler de una consulta
//   correlation       el middleware deja de abrir la correlación (el cuerpo de error la pierde)
//   method-405        un camino que existe con otro método responde como si no existiera
//   not-blank         la regla notBlank deja de rechazar el texto en blanco
//   log-correlation   la línea de log deja de llevar el correlationId en curso
//   log-levels        las categorías del servicio quedan con el nivel del framework (LOG_LEVEL_APP no cuenta)
//   log-node          la línea ECS pierde la réplica (service.node.name)

import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadService } from '@keel-system/keel-core';
import { makeWorkspace, mountDesign, runCommand, variantStack, CS_VARIANTS, DOTNET_READY_DESIGN, FIXTURES_DIR } from '../test/helpers/workspace.js';
import { planService } from '../src/scaffold/index.js';
import { solution } from '../src/scaffold/render.js';
import { build } from '../src/commands/build.js';
import { licenseProblems, verifiedLicense } from '../src/lib/dotnet-stack.js';
import { WIRE_SHAPES } from '@keel-system/keel-core/gen/wire';
import { tokenCases } from '@keel-system/keel-core/gen/token-cases';
import { tokenCaseMethod } from '../src/scaffold/token-contract-test.js';
import { TOKEN_SABOTAGES } from './lib/token-sabotages.js';
import { resolveRuntime, startDatabase, stopDatabase, run } from '../../keel-nest/scripts/lib/database-container.js';
import { recordGreen } from '../../keel-core/scripts/lib/net-status.js';

const keep = process.argv.includes('--keep');
const sabotage = process.argv.find((arg) => arg.startsWith('--sabotage='))?.split('=')[1] ?? null;
const engine = process.argv.find((arg) => arg.startsWith('--database='))?.split('=')[1] ?? 'postgresql';
if (!['postgresql', 'mysql'].includes(engine)) {
  console.error(`--database=${engine}: el proyecto de referencia se genera sobre postgresql o mysql.`);
  process.exit(2);
}

// Los sabotajes: [archivo, texto que se sustituye, sustituto]. Si el texto ya no está, el check lo dice y sale
// rojo: un sabotaje que dejó de aplicarse no puede pasar por medido.
const WIRE_DIR = 'src/ProductCatalog.Application/Support';
const REST_DIR = 'src/ProductCatalog.Api/Rest';
const LOGGING_DIR = 'src/ProductCatalog.Infrastructure/Logging';
const SABOTAGES = {
  'decimal-scale': [
    `${WIRE_DIR}/WireConverters.cs`,
    'writer.WriteRawValue(value.ToString(CultureInfo.InvariantCulture), skipInputValidation: true);',
    'writer.WriteRawValue((value / 1.000000000000000000000000000000000m).ToString(CultureInfo.InvariantCulture), skipInputValidation: true);'
  ],
  // `scale < 0` nunca es cierto y compila sin warning; un `&& false` sería código inalcanzable, y con los
  // warnings como errores el sabotaje no compilaría, que no falsa nada.
  'decimal-exact': [`${WIRE_DIR}/WireConverters.cs`, 'if (value.Scale != scale)', 'if (value.Scale != scale && scale < 0)'],
  'timestamp-format': [`${WIRE_DIR}/WireConverters.cs`, `"yyyy-MM-dd'T'HH:mm:ss.fff'Z'"`, `"yyyy-MM-dd'T'HH:mm:ss.FFF'Z'"`],
  utf8: [`${WIRE_DIR}/WireJson.cs`, 'options.Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping;', 'options.Encoder = JavaScriptEncoder.Default;'],
  // Nada depende del handler de una consulta, así que el contenedor arranca igual: solo la fila de esa
  // operación en UseCasesTests puede notarlo.
  wiring: [
    'src/ProductCatalog.Infrastructure/UseCase/UseCaseRegistration.cs',
    'services.AddScoped<IQueryHandler<GetProductQuery, GetProductResponseDto>, GetProductQueryHandler>();',
    '// (sabotaje) sin el handler de GetProductQuery'
  ],
  // La cabecera de la respuesta sigue saliendo: solo el cuerpo de error puede notar que no se abrió.
  correlation: [`${REST_DIR}/CorrelationMiddleware.cs`, 'using (CorrelationContext.Open(correlationId))', 'using ((IDisposable?)null)'],
  'method-405': [`${REST_DIR}/ApiErrorMiddleware.cs`, 'context.Response.StatusCode == StatusCodes.Status405MethodNotAllowed', 'context.Response.StatusCode < 0'],
  'not-blank': [`src/ProductCatalog.Application/Support/InputValidation.cs`, '(value is string text && string.IsNullOrWhiteSpace(text))', '(value is string text && text.Length < 0)'],
  // Los logs (incremento 14b): solo la prueba emitida ServiceLoggingTests puede notarlos, el servidor arranca igual.
  'log-correlation': [`${LOGGING_DIR}/KeelConsoleFormatter.cs`, 'logEntry.Exception, CorrelationContext.Get());', 'logEntry.Exception, (string?)null);'],
  'log-levels': [`${LOGGING_DIR}/LoggingRegistration.cs`, 'logging.AddFilter(LoggingSettings.AppCategory, settings.AppLevel);', 'logging.AddFilter(LoggingSettings.AppCategory, settings.RootLevel);'],
  'log-node': [`${LOGGING_DIR}/LoggingSettings.cs`, '"logging:structured:ecs:service:node-name"', '"logging:structured:ecs:service:node"']
};

// Los sabotajes de lo que solo emiten las FIXTURES (el proyecto de referencia no lo tiene): se aplican en la solución de
// todas ellas, y cae la prueba emitida de esa regla. Con `--fixtures` no se genera el proyecto de referencia.
//   circuit-strict      el circuito abre con la tasa ESTRICTAMENTE mayor que el umbral (la de cockatiel, no la de resilience4j)
//   circuit-4xx         el circuito cuenta como fallo todo lo que no sea el propio circuito abierto (un 4xx incluido)
//   retry-all           el retry reintenta cualquier fallo del proveedor, no los de su política
//   idempotency-random  la clave saliente cambia en cada intento
//   fallback-any        el fallback atiende cualquier excepción, también un cuerpo que viola el contrato
//   cancel-as-timeout   la cancelación de quien llama se toma por un timeout del proveedor
//   payment-key-random  la clave de idempotencia hacia la pasarela cambia en cada intento
//   payment-5xx-pending un 5xx de la pasarela al pedir el cobro se lee como un cobro pendiente, no como una duda
//   payment-rounding    un importe con más decimales que la moneda se redondea en silencio
//   payment-window      el aviso de Stripe se acepta fuera de su ventana
//   payment-notice-open un aviso que no verifica se responde 200
//   payment-mp-manifest el manifiesto de MercadoPago firma el data.id tal como llega, sin pasarlo a minúsculas
//   need-fail           con el proveedor caído, el need con onUnavailable: fail no lanza el error del diseño
//   lastknown-window    el último valor conocido se da por caducado justo en su edad máxima (y no después)
//   lastknown-key       el adaptador recuerda el último valor sin la clave de sus parámetros
//   oauth-reuse         la concesión no reutiliza el token: una petición al emisor por llamada
//   oauth-bearer        la concesión acepta un token que no es Bearer
//   signature-memory    la firma del comando no reconoce el ReadOnlyMemory de una subida y la firma por sus propiedades
//   actor-name          con un token, el autor es el nombre del principal y no su sujeto
//   multipart-limit     la entrada de una subida no corta por la longitud declarada (el 413 no llega)
//   multipart-empty     una parte obligatoria vacía pasa al handler como si nada (sin FILE_UNREADABLE)
//   telemetry-exemplar  la métrica no lleva el exemplar de la traza muestreada
//   telemetry-parent    el span ignora el padre explícito (el traceparent de quien llama o de la envoltura)
//   telemetry-host      un span del servicio cuelga del que abre ASP.NET Core para cada petición
//   telemetry-rejection un rechazo del dominio se cuenta como error del caso de uso
//   telemetry-b3        la entrada solo lee W3C: la traza de quien llama con B3 se corta
//   telemetry-log-trace la línea de log no lleva los ids de su traza
//   telemetry-series    una serie del runtime sale con otro nombre que el que consultan el panel y las alertas
//   telemetry-pool      la saturación del pool se lee de db.client.connection.pending_requests (sin el prefijo npgsql)
//   telemetry-pool-mysql  la del pool de MySqlConnector, con el nombre de Npgsql (db.client.connection.*, en singular)
const CLIENTS_DIR = 'stock-reservation/src/StockReservation.Infrastructure/Clients';
// La telemetría (incremento 14c), sobre la variante con mensajería: la prueba emitida TelemetryTests las caza.
const TELEMETRY_DIR = 'stock-reservation-otel/src/StockReservationOtel.Infrastructure/Telemetry';
const PAYMENT_DIR = 'payment-checkout/src/PaymentCheckout.Infrastructure/Payment';
const FIXTURE_SABOTAGES = {
  // La escritura condicional (api.concurrency, PLAN-DSL-225-ESCRITURA-CONDICIONAL.md): cada uno cae en exactamente su caso.
  'cw-no-428': ['catalog-conditional/src/CatalogConditional.Api/Rest/ConditionalRequests.cs', 'return required ? throw new PreconditionRequiredException() : null;', 'return null;'],
  'cw-weak-match': ['catalog-conditional/src/CatalogConditional.Api/Rest/ConditionalRequests.cs', '[GeneratedRegex("^\\"(0|', '[GeneratedRegex("^(?:W/)?\\"(0|'],
  'cw-error-map': ['catalog-conditional/src/CatalogConditional.Domain/Errors/PreconditionFailedException.cs', 'public const int ErrorStatus = 412;', 'public const int ErrorStatus = 409;'],
  // La caché de la lectura que da el ETag guarda solo el cuerpo: un acierto sale sin la versión de la lectura (CW-11).
  'cw-cache-etag': ['catalog-conditional/src/CatalogConditional.Application/Support/CachedOperations.cs', 'CachedOperation<Versioned<GetProductBySlugResponseDto>, GetProductBySlugQuery>', 'CachedOperation<GetProductBySlugResponseDto, GetProductBySlugQuery>'],
  'cw-cors': ['shop-conditional/src/ShopConditional.Infrastructure/Security/CorsPolicy.cs', ', "ETag"];', '];'],
  // La lectura acotada (DSL 2.27) fuera del adaptador, en la prueba emitida ReadScopeTests: la clave de caché sin el scope
  // cae en RS-9, y el claim ausente leído como todo, la mitad del borde de rs-empty-is-all, en RS-10.
  'rs-cache-key': ['vault-scoped/src/VaultScoped.Application/Support/CachedOperations.cs', 'CacheKey.Of(message.Id, message.ReadScope.CacheKey())', 'CacheKey.Of(message.Id)'],
  'rs-empty-is-all': ['vault-scoped/src/VaultScoped.Infrastructure/Security/ReadScopes.cs', 'ReadScope.Within(scope.ScopedValues())', 'ReadScope.Within(scope.ScopedValues()) is { Values.Count: 0 } ? ReadScope.Unrestricted() : ReadScope.Within(scope.ScopedValues())'],
  // G136: el helper que vuelve a despachar ante el conflicto de versión, en la prueba emitida MessagingTests (con
  // --only=stock-reservation): sin el reintento caen RD-2, RD-3, RD-4 y RD-6; reintentando cualquier error, RD-5 y RD-6.
  // G138: el tipo base del MIME, en la prueba emitida BucketPolicyTests (con --only=asset-vault): la lista con el tipo crudo
  // cae en MT-2 y MT-4; la firma con el tipo crudo, en MT-3 y MT-5.
  'mt-raw-type': ['asset-vault/src/AssetVault.Domain/Storage/BucketPolicy.cs', 'AllowedContentTypes.Contains(ContentSignature.BaseType(contentType))', 'AllowedContentTypes.Contains(contentType.ToLowerInvariant())'],
  'mt-raw-signature': ['asset-vault/src/AssetVault.Domain/Storage/ContentSignature.cs', 'Signatures.TryGetValue(BaseType(declaredContentType), out var alternatives)', 'Signatures.TryGetValue(declaredContentType.ToLowerInvariant(), out var alternatives)'],
  'rd-no-redispatch': ['stock-reservation/src/StockReservation.Infrastructure/Messaging/ConflictRedispatch.cs', 'IsVersionConflict(error) && attempt < Attempts', 'IsVersionConflict(error) && attempt < 1'],
  'rd-any-error': [
    'stock-reservation/src/StockReservation.Infrastructure/Messaging/ConflictRedispatch.cs',
    'catch (DomainException error) when (IsVersionConflict(error) && attempt < Attempts)',
    'catch (Exception) when (attempt < Attempts)'
  ],
  // El historial de cambios (DSL 2.29), en la prueba emitida HistorySupportTests (con --only=cards-history): el diff que se
  // deja las rutas de las hijas, y el id de la entrada que deja de crecer dentro del mismo milisegundo.
  'history-diff': [
    'cards-history/src/CardsHistory.Infrastructure/Persistence/History/HistorySupport.cs',
    'if (!string.Equals(was, now, StringComparison.Ordinal))',
    "if (!string.Equals(was, now, StringComparison.Ordinal) && !path.Contains('[', StringComparison.Ordinal))"
  ],
  'history-next-id': [
    'cards-history/src/CardsHistory.Infrastructure/Persistence/History/HistorySupport.cs',
    'if (string.CompareOrdinal(id.ToString("D"), lastId.ToString("D")) <= 0)',
    'if (string.CompareOrdinal(id.ToString("D"), lastId.ToString("D")) < int.MinValue + 1)'
  ],
  // level: optional (DSL 2.27), en la prueba emitida OptionalAuthTests: un token que no vale pasa como anónimo (OA-3), o la
  // identidad no llega nunca, ni con un token válido (OA-2).
  'oa-degrade': [
    'conduit-optional/src/ConduitOptional.Api/Rest/HttpSecurityMiddleware.cs',
    'catch (InvalidCredentialException)\n        {\n            await Reject(context, StatusCodes.Status401Unauthorized);\n            return;\n        }',
    'catch (InvalidCredentialException)\n        {\n            principal = null;\n        }'
  ],
  'oa-ignore-token': [
    'conduit-optional/src/ConduitOptional.Infrastructure/Security/CallerIdentity.cs',
    'SecurityContext.Get() is { Kind: PrincipalKind.Token } ? Resolve() : null;',
    'SecurityContext.Get() is { Kind: PrincipalKind.Token } ? null : null;'
  ],
  'telemetry-exemplar': [`${TELEMETRY_DIR}/KeelTelemetry.cs`, 'span is { Recorded: true }', 'span is { Recorded: false }'],
  'telemetry-parent': [`${TELEMETRY_DIR}/KeelTelemetry.cs`, 'return Source.StartActivity(name, kind, remote);', 'return Source.StartActivity(name, kind);'],
  'telemetry-host': [`${TELEMETRY_DIR}/KeelTelemetry.cs`, '            Activity.Current = null;\n', ''],
  'telemetry-rejection': [`${TELEMETRY_DIR}/KeelTelemetry.cs`, 'options.IsRejection?.Invoke(error) == true', 'options.IsRejection?.Invoke(error) == false'],
  'telemetry-b3': [`${TELEMETRY_DIR}/W3cOutB3InPropagator.cs`, 'if (fromW3c.ActivityContext.TraceId != default)', 'if (fromW3c.ActivityContext.TraceId != default || fromW3c.ActivityContext.TraceId == default)'],
  'telemetry-pool': [`${TELEMETRY_DIR}/KeelTelemetry.cs`, 'PoolValue("db.client.connection.npgsql.pending_requests", null)', 'PoolValue("db.client.connection.pending_requests", null)'],
  'telemetry-pool-mysql': [
    'stock-reservation-mysql-otel/src/StockReservationMysqlOtel.Infrastructure/Telemetry/KeelTelemetry.cs',
    'PoolValue("db.client.connections.pending_requests", null)',
    'PoolValue("db.client.connection.pending_requests", null)'
  ],
  'telemetry-series': [`${TELEMETRY_DIR}/KeelTelemetry.cs`, 'metrics.CreateGauge("keel_runtime_threadpool_queue_length"', 'metrics.CreateGauge("keel_runtime_threadpool_queue"'],
  'telemetry-log-trace': ['stock-reservation-otel/src/StockReservationOtel.Infrastructure/Logging/KeelConsoleFormatter.cs', 'KeelTelemetry.TraceIds()', '((string, string)?)null'],
  // El compuesto de una respuesta saliente (16), leído con un Deserialize genérico en vez del lector de la entrada: el
  // objeto al que le falta un obligatorio pasa con un 0 en el constructor.
  'outbound-composite': [
    'stock-reservation-compuesto-saliente/src/StockReservationCompuestoSaliente.Infrastructure/Clients/CancelStockResponse.cs',
    'ResponseReading.Composite(fields, "refund", "inventory.cancelStock.refund", "un Refund", ValueReaders.ReadRefund)',
    'ResponseReading.Optional<Refund?>(fields, "refund", "inventory.cancelStock.refund", "un Refund")'
  ],
  // El need bajo demanda con fail (13i): el fallback deja de lanzar el error del diseño.
  'need-fail': ['asset-vault-need-fail/src/AssetVaultNeedFail.Infrastructure/Clients/RenderingHttpAdapter.cs', 'throw new RenderingUnavailableError(', 'throw new InvalidOperationException('],
  // El último valor conocido y la concesión OAuth2 (13j).
  'lastknown-window': ['catalog-extended/src/Catalog.Infrastructure/Clients/LastKnownValues.cs', '> TimeSpan.FromSeconds(maxAgeSeconds)', '>= TimeSpan.FromSeconds(maxAgeSeconds)'],
  'lastknown-key': ['catalog-extended/src/Catalog.Infrastructure/Clients/PricingHttpAdapter.cs', 'lastKnown.Remember("getPrice", LastKnownValues.Key(sku), result);', 'lastKnown.Remember("getPrice", LastKnownValues.Key(), result);'],
  'oauth-reuse': ['catalog-extended/src/Catalog.Infrastructure/Clients/ClientCredentials.cs', 'clock.GetUtcNow() + lifetime - ClockSkew', 'clock.GetUtcNow() - lifetime - ClockSkew'],
  'oauth-bearer': ['catalog-extended/src/Catalog.Infrastructure/Clients/ClientCredentials.cs', 'string.Equals(tokenType.GetString(), "bearer", StringComparison.OrdinalIgnoreCase)', 'string.Equals(tokenType.GetString(), tokenType.GetString(), StringComparison.OrdinalIgnoreCase)'],
  // La firma del comando no sabe del contenido de una subida en tránsito (corrida asset-vault: todo POST de subida daba 500).
  'signature-memory': ['asset-vault/src/AssetVault.Application/Support/CommandSignature.cs', 'case ReadOnlyMemory<byte> memory:', 'case ReadOnlyMemory<byte> memory when memory.Length < 0:'],
  // La autoría (13h): con un token, el nombre del principal en vez de su sujeto.
  'actor-name': ['asset-vault/src/AssetVault.Infrastructure/Persistence/AuditActor.cs', 'is { Length: > 0 } subject ? subject : principal.Name', 'is { Length: > 0 } subject ? principal.Name : principal.Name'],
  'multipart-limit': ['catalog-extended/src/Catalog.Api/Rest/MultipartReading.cs', 'if (request.ContentLength > LimitBytes)', 'if (request.ContentLength > LimitBytes * 1000)'],
  'multipart-empty': ['catalog-extended/src/Catalog.Api/Rest/MultipartReading.cs', 'return file ?? throw new BadRequestException(', 'if (file is null) return new FileUpload(ReadOnlyMemory<byte>.Empty, "vacio", "", 1); return file ?? throw new BadRequestException('],
  'circuit-strict': [`${CLIENTS_DIR}/CircuitBreaker.cs`, '* 100.0 / outcomes.Count >= spec.FailureRateThreshold', '* 100.0 / outcomes.Count > spec.FailureRateThreshold'],
  'circuit-4xx': [`${CLIENTS_DIR}/OutboundResilience.cs`, 'ProviderFailures.Recorded.Contains(failure.Kind)', 'failure.Kind != ProviderFailureKind.CircuitOpen'],
  'retry-all': [`${CLIENTS_DIR}/OutboundResilience.cs`, 'retry.Retries.Contains(failure.Kind)', 'failure.Kind != ProviderFailureKind.CircuitOpen'],
  'idempotency-random': [`${CLIENTS_DIR}/OutboundIdempotency.cs`, 'CommandSignature.Of(new object?[] { call, payload })', 'CommandSignature.Of(new object?[] { call, payload, Guid.NewGuid() })'],
  'fallback-any': [
    `${CLIENTS_DIR}/InventoryHttpAdapter.cs`,
    'catch (ProviderFailureException failure) when (CancelStockFallback.Contains(failure.Kind))',
    'catch (Exception error) when (error is not OperationCanceledException && (error as ProviderFailureException ?? new ProviderTransportException(error.Message)) is var failure)'
  ],
  'cancel-as-timeout': [`${CLIENTS_DIR}/HttpExchange.cs`, 'when (!cancellationToken.IsCancellationRequested)', 'when (client.Timeout > TimeSpan.Zero)'],
  'payment-key-random': [`${PAYMENT_DIR}/GatewayKeys.cs`, '=> $"{reference}:{action}";', '=> $"{reference}:{action}:{Guid.NewGuid()}";'],
  // La devolución vuelve a la clave del cobro: dos devoluciones parciales comparten clave (corrida payment-go).
  'payment-refund-key': [`${PAYMENT_DIR}/Stripe/StripePaymentGateway.cs`, 'GatewayKeys.Idempotency(reference, "refund:" + refundReference)', 'GatewayKeys.Idempotency(reference, "refund")'],
  'payment-5xx-pending': [`${PAYMENT_DIR}/Stripe/StripePaymentGateway.cs`, 'throw Unavailable("authorize", answer);', 'return GatewayOutcome.Of(GatewayStatus.Pending, request.Reference, null);'],
  'payment-rounding': [`${PAYMENT_DIR}/MoneyAmounts.cs`, 'if (decimal.Round(amount, digits, MidpointRounding.ToZero) != amount)', 'if (decimal.Round(amount, digits, MidpointRounding.ToZero) != amount && digits < 0)'],
  // G5: la tabla del dominio deja de mirar la escala (cae LasMonedasDelDominioCumplenLosCasosDeKeelCore, en CU-2).
  'payment-currency-fits': [
    'payment-checkout/src/PaymentCheckout.Domain/Payment/Currencies.cs',
    'MinorUnits(currency) is int digits && decimal.Round(amount, digits, MidpointRounding.ToZero) == amount;',
    'MinorUnits(currency) is int digits && digits >= 0;'
  ],
  'payment-window': [`${PAYMENT_DIR}/Stripe/StripeNoticeVerifier.cs`, '> settings.NoticeToleranceSeconds)', '> settings.NoticeToleranceSeconds * 1000L)'],
  // DSL 2.33 y G9 (inc. 6b de PLAN-CORRIDAS-GELSA.md): el resumen leído de otra ruta, y el 3DS al guardar tomado por un rechazo.
  'payment-saved-card': [`${PAYMENT_DIR}/Stripe/StripePaymentGateway.cs`, 'TextOrNull(At(saved, "card", "brand"))', 'TextOrNull(At(saved, "card", "last4"))'],
  'payment-save-3ds': [`${PAYMENT_DIR}/Stripe/StripePaymentGateway.cs`, 'if (answer.Status >= 400 && AsksAuthentication(answer))', 'if (answer.Status >= 600 && AsksAuthentication(answer))'],
  'payment-notice-open': ['payment-checkout/src/PaymentCheckout.Api/Rest/PaymentNoticeEndpoint.cs', 'StatusCodes.Status401Unauthorized;', 'StatusCodes.Status200OK;'],
  'payment-mp-manifest': [
    'payment-checkout-mp/src/PaymentCheckoutMp.Infrastructure/Payment/Mercadopago/MercadopagoNoticeVerifier.cs',
    'manifest.Append("id:").Append(dataId.ToLowerInvariant())',
    'manifest.Append("id:").Append(dataId)'
  ]
};
// El contrato del token: cada sabotaje cae en EXACTAMENTE los casos IDT-* de su defecto, y lo dice un paso propio.
for (const [id, { edits }] of Object.entries(TOKEN_SABOTAGES)) FIXTURE_SABOTAGES[id] = edits;

if (sabotage && !SABOTAGES[sabotage] && !FIXTURE_SABOTAGES[sabotage]) {
  console.error(`Sabotaje desconocido: ${sabotage}. Los hay del proyecto (${Object.keys(SABOTAGES).join(', ')}) y de las fixtures (${Object.keys(FIXTURE_SABOTAGES).join(', ')}).`);
  process.exit(2);
}

// Las sondas que EJECUTAN lo emitido para todas las fixtures (scripts/probes/): C# de verdad, no plantillas.
const PROBES_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'probes');
// El dominio (DomainProbes) y la lectura de peticiones de la API (RestProbes).
const PROBES = ['DomainProbes', 'RestProbes'];

// Las variantes derivadas en memoria (CS_VARIANTS): viven en test/helpers/workspace.js porque las recorre también la red
// sin SDK, test/cs-syntax.test.js, y una sola lista es lo que impide que las dos redes miren cosas distintas.
const DERIVED = CS_VARIANTS;
const isWindows = process.platform === 'win32';
const results = [];

function step(name, ok, detail = '') {
  results.push({ name, ok });
  console.log(`${ok ? 'OK   ' : 'FALLA'} ${name}${detail ? ` — ${detail}` : ''}`);
  return ok;
}

function dotnet(projectDir, args) {
  // Sin el logo ni la telemetría de la primera ejecución en la salida, que es lo que se imprime si falla.
  const env = { ...process.env, DOTNET_NOLOGO: '1', DOTNET_CLI_TELEMETRY_OPTOUT: '1' };
  const result = spawnSync('dotnet', args, { cwd: projectDir, encoding: 'utf8', env, maxBuffer: 64 * 1024 * 1024 });
  return { ok: result.status === 0, output: `${result.stdout ?? ''}${result.stderr ?? ''}`, error: result.error };
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function get(port, route) {
  return new Promise((resolve) => {
    const request = http.get({ host: '127.0.0.1', port, path: route, timeout: 2000 }, (response) => {
      let body = '';
      response.on('data', (chunk) => (body += chunk));
      response.on('end', () => resolve({ status: response.statusCode, body }));
    });
    request.on('error', () => resolve(null));
    request.on('timeout', () => request.destroy());
  });
}

/** ¿Es el cuerpo un ErrorResponse con las claves del cable, en su orden, y con este status? */
function errorShaped(body, status) {
  try {
    const parsed = JSON.parse(body);
    return JSON.stringify(Object.keys(parsed)) === JSON.stringify(WIRE_SHAPES.errorResponse) && parsed.status === status && typeof parsed.correlationId === 'string';
  } catch {
    return false;
  }
}

async function waitFor(port, route, deadlineMs) {
  const until = Date.now() + deadlineMs;
  while (Date.now() < until) {
    const response = await get(port, route);
    if (response) return response;
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  return null;
}

/** La licencia que declara un paquete y versión en el catálogo de nuget.org (null si no declara una SPDX). */
async function nugetLicense(id, version) {
  const registration = await fetch(`https://api.nuget.org/v3/registration5-semver1/${id.toLowerCase()}/${version.toLowerCase()}.json`);
  if (!registration.ok) throw new Error(`${id} ${version}: el catálogo respondió ${registration.status}`);
  const entry = await (await fetch((await registration.json()).catalogEntry)).json();
  return entry.licenseExpression ?? null;
}

/** Los paquetes que NuGet resolvió para la solución, directos y transitivos, sin repetir. */
function resolvedPackages(projectDir) {
  const listed = dotnet(projectDir, ['list', 'package', '--include-transitive', '--format', 'json']);
  if (!listed.ok) throw new Error(listed.output);
  const packages = new Map();
  for (const project of JSON.parse(listed.output.slice(listed.output.indexOf('{'))).projects ?? []) {
    for (const framework of project.frameworks ?? []) {
      for (const item of [...(framework.topLevelPackages ?? []), ...(framework.transitivePackages ?? [])]) {
        packages.set(`${item.id}@${item.resolvedVersion}`, { id: item.id, version: item.resolvedVersion });
      }
    }
  }
  return [...packages.values()].sort((a, b) => a.id.localeCompare(b.id));
}

const sdk = dotnet(process.cwd(), ['--version']);
if (!step('SDK de .NET disponible', sdk.ok && /^10\./.test(sdk.output.trim()), sdk.ok ? sdk.output.trim() : 'instala el SDK 10: winget install Microsoft.DotNet.SDK.10')) {
  process.exit(1);
}

// --fixtures: solo la compilación del dominio y la aplicación de todas las fixtures (la más lenta de
// iterar), sin generar ni arrancar el proyecto de referencia.
if (process.argv.includes('--fixtures')) {
  const root = compileAllFixtures();
  await fixtureLicenses(root);
  if (keep) {
    const kept = fs.mkdtempSync(path.join(os.tmpdir(), 'keel-dotnet-kept-'));
    fs.cpSync(root, kept, { recursive: true });
    console.log(`Fixtures conservadas en ${kept}`);
  }
  const green = results.every((result) => result.ok);
  // Entera, sin sabotaje ni --only: la red de tipos del corpus de keel-dotnet en docs/redes/estado.json.
  if (green && !sabotage && !process.argv.some((arg) => arg.startsWith('--only='))) recordGreen('keel-dotnet:cs-check --fixtures');
  process.exit(green ? 0 : 1);
}

const workspace = makeWorkspace('keel-dotnet-cs-check-');
const secured = /^\s*security:/m.test(fs.readFileSync(path.join(mountDesign(workspace, DOTNET_READY_DESIGN.name, DOTNET_READY_DESIGN), 'service.keel.yaml'), 'utf8'));
const projectDir = path.join(workspace, 'services', `${DOTNET_READY_DESIGN.name}-dotnet`);
if (engine !== 'postgresql') {
  // El motor se elige como lo elige el diseñador: en el keel-stack.json del proyecto, que build lee antes de preguntar.
  fs.mkdirSync(projectDir, { recursive: true });
  fs.writeFileSync(path.join(projectDir, 'keel-stack.json'), JSON.stringify({ database: engine }));
}
const generated = await runCommand(workspace, build, `specs/${DOTNET_READY_DESIGN.name}`, { defaults: true, acceptUnready: true });
if (!step('build genera el proyecto', generated.exitCode === undefined && fs.existsSync(projectDir), generated.exitCode ? generated.output : '')) {
  process.exit(1);
}

if (sabotage && SABOTAGES[sabotage]) {
  const [file, from, to] = SABOTAGES[sabotage];
  const target = file ? path.join(projectDir, file) : null;
  const content = target && fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : '';
  if (!content.includes(from)) {
    console.error(`El sabotaje '${sabotage}' no se aplica a lo emitido hoy (¿cambió el texto?).`);
    process.exit(2);
  }
  fs.writeFileSync(target, content.replace(from, to));
  console.log(`(sabotaje: ${sabotage})`);
}

const restore = dotnet(projectDir, ['restore']);
if (!step('dotnet restore (escribe los packages.lock.json)', restore.ok)) {
  console.error(restore.output);
  process.exit(1);
}
const locked = dotnet(projectDir, ['restore', '--locked-mode']);
if (!step('dotnet restore --locked-mode (los lockfiles se sostienen)', locked.ok)) console.error(locked.output);

try {
  const packages = resolvedPackages(projectDir);
  const problems = [];
  for (const { id, version } of packages) {
    // Lo que solo declara una URL vale si está leído a mano para ESA versión (dotnet-stack.js, VERIFIED_LICENSES).
    problems.push(...licenseProblems({ id, version, license: (await nugetLicense(id, version)) ?? verifiedLicense(id, version) }));
  }
  if (!step(`licencias de los ${packages.length} paquetes resueltos, transitivos incluidos`, problems.length === 0, problems.join('; '))) {
    for (const problem of problems) console.error(`  ${problem}`);
  }
} catch (error) {
  step('licencias de los paquetes resueltos', false, error.message);
}

const compiled = dotnet(projectDir, ['build', '--no-restore', '-c', 'Release']);
if (!step('dotnet build sin warnings (TreatWarningsAsErrors)', compiled.ok)) console.error(compiled.output);
const tested = dotnet(projectDir, ['test', '--no-build', '-c', 'Release']);
if (!step('pruebas del proyecto bajo el perfil test (dotnet test)', tested.ok)) console.error(tested.output);

// El baseline del esquema, como lo crea el pase de calidad: `dotnet ef` (herramienta local, versión fijada) compara
// el modelo con la última migración —ninguna— y escribe la primera. Sin él, `develop` no arranca: EF se niega a
// migrar un modelo con cambios pendientes.
const tools = dotnet(projectDir, ['tool', 'restore']);
const baseline = tools.ok ? dotnet(projectDir, ['ef', 'migrations', 'add', 'Baseline', '--project', 'src/ProductCatalog.Infrastructure']) : tools;
const rebuilt = baseline.ok ? dotnet(projectDir, ['build', '-c', 'Release']) : baseline;
if (!step('dotnet ef genera el baseline desde el modelo y compila con él', rebuilt.ok)) console.error(rebuilt.output);

// El servidor arranca en `develop` (el único perfil que se redirige por entorno) contra un PostgreSQL de verdad: al
// arrancar aplica el baseline, y cada caso de uso abre su transacción en esa base.
const runtime = resolveRuntime();
let database = null;
if (results.every((result) => result.ok)) {
  if (!runtime) step('podman o docker disponible para la base del arranque', false, 'instala podman (o docker) y arráncalo');
  else {
    try {
      database = await startDatabase(runtime, engine);
    } catch (error) {
      step(`${engine} en contenedor`, false, error.message);
    }
  }
}

if (results.every((result) => result.ok) && database) {
  const port = await freePort();
  const dll = path.join(projectDir, 'src', 'ProductCatalog.Api', 'bin', 'Release', 'net10.0', 'ProductCatalog.Api.dll');
  const app = spawn('dotnet', [dll], {
    cwd: projectDir,
    env: {
      ...process.env,
      PROFILE: 'develop',
      SERVER_PORT: String(port),
      DB_URL: database.url,
      DB_USERNAME: database.user,
      DB_PASSWORD: database.password,
      DOTNET_NOLOGO: '1'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let appOutput = '';
  app.stdout.on('data', (chunk) => (appOutput += chunk));
  app.stderr.on('data', (chunk) => (appOutput += chunk));
  const exited = new Promise((resolve) => app.on('exit', (code, signal) => resolve({ code, signal })));

  const livez = await waitFor(port, '/livez', 30_000);
  step('arranca y GET /livez → 200 {"status":"UP"}', livez?.status === 200 && livez.body === '{"status":"UP"}', livez ? `${livez.status} ${livez.body}` : 'no respondió en 30 s');
  const readyz = await get(port, '/readyz');
  step('GET /readyz → 200 {"status":"UP"}', readyz?.status === 200 && readyz.body === '{"status":"UP"}', readyz ? `${readyz.status} ${readyz.body}` : 'sin respuesta');
  // Con security en el diseño (product-catalog desde su v1.2.0, inc. 11 de PLAN-DSL-230-LOTES.md), una petición sin
  // credencial no pasa de la cadena: cualquier ruta responde 401 UNAUTHENTICATED con el ErrorResponse, también la
  // que no existe, como en keel-spring.
  const missing = await get(port, '/no-existe');
  const missingStatus = secured ? 401 : 404;
  step(`una ruta que no existe → ${missingStatus} con ErrorResponse`, missing?.status === missingStatus && errorShaped(missing.body, missingStatus), missing ? `${missing.status} ${missing.body}` : 'sin respuesta');
  // Una ruta del DISEÑO, en el servidor arrancado de verdad: el uuid mal formado lo rechaza el lector antes de
  // llegar al handler, con el cuerpo de error del contrato; con security, la cadena antes que el lector.
  const malformed = await get(port, '/api/v1/products/no-es-un-uuid');
  step(
    secured
      ? 'GET /api/v1/products/no-es-un-uuid sin credencial → 401 UNAUTHENTICATED con ErrorResponse (la cadena antes que el lector)'
      : 'GET /api/v1/products/no-es-un-uuid → 400 «Petición malformada» con ErrorResponse',
    secured
      ? malformed?.status === 401 && errorShaped(malformed.body, 401) && JSON.parse(malformed.body).code === 'UNAUTHENTICATED'
      : malformed?.status === 400 && errorShaped(malformed.body, 400) && JSON.parse(malformed.body).message === 'Petición malformada',
    malformed ? `${malformed.status} ${malformed.body}` : 'sin respuesta'
  );

  // El arranque aplicó el baseline: las tablas del diseño y el historial de migraciones con su nombre propio.
  const tables =
    engine === 'mysql'
      ? run(runtime, ['exec', database.name, 'mysql', '-u', database.user, `-p${database.password}`, '-N', '-B', 'keel_db_check', '-e', "SELECT GROUP_CONCAT(table_name ORDER BY table_name) FROM information_schema.tables WHERE table_schema = 'keel_db_check'"])
      : run(runtime, ['exec', database.name, 'psql', '-U', database.user, '-d', 'keel_db_check', '-At', '-c', "SELECT string_agg(table_name, ',' ORDER BY table_name) FROM information_schema.tables WHERE table_schema = 'public'"]);
  step(
    'el arranque aplica el baseline (products y ef_migrations_history en la base)',
    tables.status === 0 && tables.stdout.trim().split(',').includes('products') && tables.stdout.trim().split(',').includes('ef_migrations_history'),
    tables.stdout.trim() || tables.stderr.trim()
  );

  // develop escribe la consola en JSON ECS (incremento 14b): cada línea se parsea y lleva nivel, logger y servicio, como
  // en el ts-check de keel-nest. Lo que la consola de serie de .NET escribía en texto (el arranque del host) ya no puede colarse.
  const logLines = appOutput.split(/\r?\n/).filter((line) => line.trim() !== '');
  const unparsed = logLines.filter((line) => {
    try {
      const parsed = JSON.parse(line);
      return !(parsed.log?.level && parsed.log?.logger && parsed.service?.name && parsed.ecs?.version);
    } catch {
      return true;
    }
  });
  step('la consola de develop es JSON ECS, línea a línea', logLines.length > 0 && unparsed.length === 0, unparsed.length > 0 ? `no ECS: ${unparsed[0].slice(0, 200)}` : `${logLines.length} líneas`);

  app.kill('SIGTERM');
  const end = await Promise.race([exited, new Promise((resolve) => setTimeout(() => resolve(null), 15_000))]);
  if (isWindows) {
    // En Windows SIGTERM termina el proceso sin dejarle ejecutar nada: el apagado ordenado no se puede
    // observar aquí. Se dice en voz alta en vez de darlo por bueno; lo cubre la prueba emitida del drenaje.
    console.log('(no medido) apagado ordenado tras SIGTERM — en Windows la señal mata el proceso sin ejecutar sus hooks');
  } else {
    step('SIGTERM → apagado ordenado con salida 0', end?.code === 0, end ? `code=${end.code} signal=${end.signal}` : 'no terminó en 15 s');
  }
  if (!end) app.kill('SIGKILL');
  if (results.some((result) => !result.ok)) console.error(appOutput);
}
if (database) stopDatabase(runtime, database);

/**
 * Las licencias de lo que NuGet resuelve para la solución de TODAS las fixtures, transitivos incluidos: el proyecto de
 * referencia solo trae los paquetes de su stack (PostgreSQL), y los del resto —Kafka, SNS/SQS, MongoDB— entran por las
 * fixtures. Cada paquete distinto se consulta una vez.
 */
async function fixtureLicenses(root) {
  try {
    const packages = resolvedPackages(root);
    const problems = [];
    for (const { id, version } of packages) {
      problems.push(...licenseProblems({ id, version, license: (await nugetLicense(id, version)) ?? verifiedLicense(id, version) }));
    }
    if (!step(`licencias de los ${packages.length} paquetes resueltos para todas las fixtures, transitivos incluidos`, problems.length === 0, problems.join('; '))) {
      for (const problem of problems) console.error(`  ${problem}`);
    }
  } catch (error) {
    step('licencias de los paquetes resueltos para todas las fixtures', false, error.message.split('\n')[0]);
  }
}

// ─── La solución ENTERA de todas las fixtures ────────────────────────────────────────────────────
// La frontera de keel-dotnet todavía rechaza casi todas las fixtures (persistencia, mensajería…), pero lo que
// ya se emite para ellas —dominio, aplicación, mediator y sus pruebas— tiene que compilar y pasar: es donde se
// cuelan los nombres que no son identificadores, los tipos que no existen, los usings que faltan y la
// dependencia sin registrar en el contenedor. Van todas en UNA solución, que MSBuild compila en paralelo, en
// vez de quince compilaciones sueltas, junto a las sondas que ejecutan el dominio (scripts/probes).
function compileAllFixtures() {
  const root = makeWorkspace('keel-dotnet-fixtures-');
  const projects = [];
  const fixtures = fs.readdirSync(FIXTURES_DIR).filter((name) => fs.existsSync(path.join(FIXTURES_DIR, name, 'service.keel.yaml')));
  // --only=<a,b>: solo esos diseños (fixtures o variantes), para iterar o falsar sin compilarlo todo.
  const only = process.argv.find((arg) => arg.startsWith('--only='))?.split('=')[1]?.split(',') ?? null;
  const designs = [...fixtures.map((name) => ({ name, from: name })), ...DERIVED].filter((design) => !only || only.includes(design.name));
  if (designs.length === 0) {
    console.error(`--only=${only.join(',')}: ningún diseño se llama así.`);
    process.exit(2);
  }
  const models = new Map();
  for (const { name, from, mutate, broker, paymentGateway, telemetry, database, auth } of designs) {
    const { manifest, layers } = loadService(path.join(FIXTURES_DIR, from));
    if (mutate) mutate(manifest, layers, name);
    // El stack de cada una, con sus defaults (RabbitMQ, Stripe): variantStack de test/helpers/workspace.js.
    const { files, model } = planService({ manifest, layers, workspace: FIXTURES_DIR, stack: variantStack(layers, { broker, paymentGateway, telemetry, database, auth }) });
    for (const file of files) {
      const target = path.join(root, name, file.path);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, file.content);
      // El SDK se fija desde la raíz de la solución común: el global.json de cualquier fixture vale (es el mismo).
      if (file.path === 'global.json') fs.writeFileSync(path.join(root, 'global.json'), file.content);
      if (file.path.endsWith('.csproj')) projects.push(`${name}/${file.path}`);
    }
    models.set(name, model);
  }
  if (sabotage && FIXTURE_SABOTAGES[sabotage]) {
    // Un sabotaje es una edición [archivo, texto, sustituto] o una lista de ellas.
    const entry = FIXTURE_SABOTAGES[sabotage];
    for (const [file, from, to] of Array.isArray(entry[0]) ? entry : [entry]) {
      const target = path.join(root, file);
      const text = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : '';
      if (!text.includes(from)) {
        console.error(`El sabotaje '${sabotage}' no se aplica a lo emitido hoy en ${file} (¿cambió el texto, o falta --only con ese diseño?).`);
        process.exit(2);
      }
      fs.writeFileSync(target, text.replace(from, to));
    }
    console.log(`(sabotaje de las fixtures: ${sabotage})`);
  }
  // Las sondas comunes referencian fixtures concretas: con --only, solo las pruebas emitidas de los diseños pedidos.
  const probesHere = only ? [] : PROBES;
  for (const probes of probesHere) fs.cpSync(path.join(PROBES_DIR, probes), path.join(root, probes), { recursive: true });
  // Las sondas encuentran los props comunes subiendo desde su carpeta: les vale los de cualquier fixture.
  for (const shared of ['Directory.Build.props', 'Directory.Packages.props']) fs.copyFileSync(path.join(root, designs[0].name, shared), path.join(root, shared));
  const lines = [...projects, ...probesHere.map((probes) => `${probes}/${probes}.csproj`)].map((p) => `  <Project Path="${p}" />`);
  fs.writeFileSync(path.join(root, 'Fixtures.slnx'), ['<Solution>', ...lines, '</Solution>', ''].join('\n'));
  const built = dotnet(root, ['build', 'Fixtures.slnx', '-c', 'Release']);
  // Que la solución compile no basta: tiene que haber salido un ensamblado por proyecto declarado.
  const assemblies = projects.filter((project) => {
    const dir = path.dirname(path.join(root, project));
    return fs.existsSync(path.join(dir, 'bin', 'Release', 'net10.0', `${path.basename(project, '.csproj')}.dll`));
  });
  const detail = `${assemblies.length}/${projects.length} ensamblados`;
  const title = only ? `la solución de ${designs.map((design) => design.name).join(', ')} compila sin warnings` : `la solución de las ${fixtures.length} fixtures y ${DERIVED.length} variante(s) compila sin warnings`;
  if (!step(title, built.ok && assemblies.length === projects.length, detail)) {
    const problems = new Set(built.output.split('\n').filter((line) => /(error|warning) [A-Za-z]+\d+/.test(line)));
    console.error([...problems].slice(0, 60).join('\n'));
    return root;
  }
  // Las pruebas emitidas de cada fixture (configuración, sondas, cable, cableado de los casos de uso, API) y las
  // sondas del dominio y de la lectura de peticiones, en una sola ejecución.
  const tested = dotnet(root, ['test', '--solution', 'Fixtures.slnx', '--no-build', '-c', 'Release']);
  const totals = [...tested.output.matchAll(/total: (\d+)/g)].map((match) => Number(match[1]));
  const total = totals.length > 0 ? Math.max(...totals) : null;
  if (TOKEN_SABOTAGES[sabotage]) tokenSabotageStep(models, tested.output);
  if (!step('las pruebas emitidas de todas las fixtures y las sondas del dominio y de la API pasan', tested.ok, total ? `${total} pruebas` : '')) {
    console.error(tested.output.split('\n').filter((line) => /con errores|failed|error/i.test(line)).slice(0, 80).join('\n'));
    // Los nombres no bastan para un fallo de limpieza o de tiempos: la salida entera, fuera de la raíz temporal.
    const log = path.join(os.tmpdir(), `keel-dotnet-cs-check-${Date.now()}.log`);
    fs.writeFileSync(log, tested.output);
    console.error(`Salida completa de dotnet test en ${log}`);
  }
  return root;
}

await fixtureLicenses(compileAllFixtures());

/**
 * Con un sabotaje del token, los casos IDT-* que cayeron tienen que ser EXACTAMENTE los marcados con su defecto en los
 * diseños que toca: ni uno de menos (no lo vería) ni uno de más (rompe otra regla).
 */
function tokenSabotageStep(models, output) {
  const { defects, edits } = TOKEN_SABOTAGES[sabotage];
  const touched = new Set(edits.map(([file]) => file.split('/')[0]));
  const expected = [...touched]
    .flatMap((design) => {
      const model = models.get(design);
      const tests = `${solution(model).unitTests.name}.TokenContractTests`;
      return tokenCases(model).filter((entry) => defects.includes(entry.defect)).map((entry) => `${tests}.${tokenCaseMethod(entry.id)}`);
    })
    .sort();
  // Microsoft.Testing.Platform nombra cada prueba caída («failed» o, con la interfaz en español, «con errores»).
  const fell = [...new Set([...output.matchAll(/(?:failed|con errores) ([\w.]+\.TokenContractTests\.IDT_\w+)/g)].map((match) => match[1]))].sort();
  step(`el sabotaje ${sabotage} cae en exactamente sus casos (${expected.join(', ')})`, expected.length > 0 && JSON.stringify(fell) === JSON.stringify(expected), `cayeron: ${fell.join(', ') || 'ninguno'}`);
}

const failed = results.filter((result) => !result.ok).length;
if (keep) {
  // El directorio temporal se borra al salir; para conservarlo se copia fuera.
  const kept = fs.mkdtempSync(path.join(os.tmpdir(), 'keel-dotnet-kept-'));
  fs.cpSync(projectDir, kept, { recursive: true });
  console.log(`Proyecto conservado en ${kept}`);
}
console.log(failed === 0 ? `\ncs-check: ${results.length}/${results.length} en verde.` : `\ncs-check: ${failed} paso(s) en rojo.`);
process.exit(failed === 0 ? 0 : 1);
