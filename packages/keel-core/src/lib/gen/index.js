// Núcleo NEUTRAL de los generadores: lo que interpreta el diseño sin saber en qué lenguaje
// se va a escribir. Se importa como `@keel-system/keel-core/gen`.
//
// Existe para que dos generadores del mismo diseño (keel-spring, keel-nest) tomen cada
// decisión en UN sitio: el nombre físico de una cola, el `code` que sustituye a un canónico,
// la cadencia de un barrido. Escrita dos veces, una decisión diverge al primer matiz, y dos
// servidores del mismo diseño dejan de ser equivalentes sin que ningún test lo note.
// Regla: nada de aquí nombra un tipo, una anotación ni una librería de un lenguaje concreto
// (lo vigila test/gen-neutral.test.js).

export { designEnumValue } from './enum-values.js';
export { pascalCase, camelCase, kebabCase, snakeCase, screamingSnake, pluralize, brokerSafeName } from './naming.js';
export {
  declaredErrorFor,
  effectiveErrorCode,
  idempotencyOutcomeCodes,
  idempotencyOutcomeCode,
  declaredUniquenessErrorFor,
  declaredReferenceError,
  namedUniquenessError,
  errorByCode
} from './declared-errors.js';
export {
  deadLetterName,
  subscriptionGroupId,
  subscriptionKey,
  subscriptionDestination,
  publishedDestination,
  deadLetterDestination,
  usesDeadLetter,
  deadLetterSubscriptions,
  retryMaxAttempts,
  retryInitialDelayMs,
  retryMaxDelayMs,
  rabbitListenerRetry,
  kafkaListenerRetry,
  retriesMissingTarget,
  missingTargetRetryDestinations
} from './dead-letter.js';
export { idempotencyStoredField, guardedByNaturalKey, storedInNote } from './natural-key-guard.js';
export {
  CONDITIONAL_WRITE_POLICIES, ETAG_HEADER, IF_MATCH_HEADER, EXPECTED_VERSIONS_FIELD, LOAD_EXPECTING, VERSIONED_TYPE, VERSION_FIELD,
  etagOf, expectedVersionsFrom, ifMatchAbsent, versionMatches, IF_MATCH_CASES, conditionalWritesOfLayers, conditionalWritesOf,
  usesConditionalWrites, undecidedConditionalWrites, conditionalWritePolicy, conditionalWrite, etagReader, returnsVersioned, versionOf,
  conditionalWriteErrors, PRECONDITION_ORDER, conditionalWriteNote, conditionalWriteGateRows, conditionalWritesFrontierErrors, conditionalWritesPendingErrors,
  CHECK_CONDITIONAL_WRITES_SH, conditionalWritesGateScript, corsExposedHeaders, corsAllowedHeaders,
  CW_CASES, CW_SABOTAGES
} from './conditional-writes.js';
export {
  READ_MISS, SCOPABLE_LEVELS, READ_SCOPE_FIELD, READ_SCOPE_TYPE, READ_SCOPE_KINDS, LOAD_SCOPED, READ_MISS_ORDER, UNRESTRICTED, ownedBy, within,
  claimValues, readScopeFor, scopeAdmits, scopedLoadOutcome, toOnePaths, readShapeOf, readScopesOfLayers, readScopeOfOperation, optionalAuthRules, isOptionalAuth, optionalIdentityNote,
  readScopeText, readScopeNote, optionalAuthFrontierErrors, READ_SCOPE_CASES, OPTIONAL_AUTH_CASES, READ_SCOPE_SABOTAGES,
  OPTIONAL_AUTH_SABOTAGES, readScopePath, scopedLoadOf, scopedReadsOf, scopedRootsOf, readScopeGenerationErrors, readScopeCacheKey,
  READ_SCOPE_KEY_CASES, readMissMessage
} from './read-scope.js';
export {
  DELETION_MODES, RETENTION_OUTCOMES, FROM_DELETED, DELETED_AT_FIELD, ANONYMOUS_PREFIX, anonymousSubstitute, anonymizedValue,
  retentionSpan, retentionCutoffMs, isRetentionDue, isRestorable, retentionKind, lifecycleRoots, personalFields,
  dataLifecyclePendingErrors, DATA_LIFECYCLE_CASES, DATA_LIFECYCLE_SABOTAGES
} from './data-lifecycle.js';
export { hidesDeleted, implicitPredicates, hasImplicitPredicate } from './implicit-predicates.js';
export { PERSONAL_DATA_FILE, usesPersonalData, personalFieldNames, personalDataInventory } from './personal-data.js';
export { OPERATIONS_MANUAL_FILE, operationsManual } from './operations-manual.js';
export {
  HISTORY_CHANGES, HISTORY_FILTERS, HISTORY_ENTRY_FIELDS, historyShape, historyDiff, historyEntry, historyMatches,
  compareHistoryEntries, topFieldOf, historyPendingErrors, historyRootNames, usesHistory, historyOperations,
  HISTORY_CASES, HISTORY_SABOTAGES, historyPersonalPatterns, anonymizeHistoryChanges, anonymizedEntryChanges, historyNote
} from './history.js';
export {
  BATCH_ATOMICITIES, BATCH_EXECUTIONS, BATCH_SYNC_MAX_ITEMS, BATCH_ITEM_STATUSES, BATCH_MULTI_STATUS, BATCH_ABORTED_MESSAGE,
  batchOperations, batchExecutionOf, batchOverField, batchMaxItems, batchItemPath, isItemFailure, batchResponse, batchItem,
  batchBody, batchPendingErrors, batchModelOperations, usesBatch, batchNote, BATCH_CASES, BATCH_SABOTAGES
} from './batch.js';
export {
  CHANGE_HISTORY,
  CHANGE_HISTORY_FIELD,
  CHANGE_HISTORY_COLLECTION,
  HISTORY_ENGINES,
  HISTORY_FILTER_ORDER,
  historyFieldRows,
  historyStatements,
  historyPageSql,
  historyCountSql
} from './history-store.js';
export { domainGuardKind } from './domain-guard.js';
export { cronPeriodSeconds, fastestSchedulePeriod } from './cron-period.js';
export { orphanInternalOperations, dispatchingOperations, usesCommandDispatcher, dispatchNote } from './dispatch.js';
export { RANGE_OPERATORS, FINDER_PROBE_TEXT, criterionNullable, queryFinder, findersOf, criterionText, finderNote, finderTextProbes } from './query-filters.js';
export { ENTRY_GATE_FIELD, ENTRY_GATES, entryGates, carriesEntryGate, usesEntryGate, entryGateNote, entryGateFor } from './entry-gates.js';
export { ownershipRulesOf, ownershipNotes, usesCallerRoles } from './ownership.js';
export { CONTRACT_DOCS, contractDocs } from './contract-docs.js';
export {
  HTTP_STUB_ADMIN,
  HTTP_STUB_ENDPOINTS,
  HTTP_STUB_FAULT,
  HTTP_STUB_INITIAL_STATE,
  stubOkResponse,
  stubSlowResponse,
  stubDelayedResponse,
  stubFaultResponse,
  stubMapping,
  stubSequenceMappings,
  stubCriterion
} from './http-stub-probes.js';
export {
  PROVIDER_FAILURES,
  fallbackFailures,
  recordedFailures,
  retriedFailures,
  neverRetriedFailures,
  DEFAULT_RETRY_ON,
  RESILIENCE_DEFAULTS,
  resiliencePolicy,
  retryWaitMs,
  circuitBreakerReference
} from './outbound-resilience.js';
export { compositeUrlParams, compositeUrlParamErrors } from './outbound-params.js';
export { messagingWithoutPersistenceErrors } from './messaging-frontier.js';
export {
  RECONCILIATION_CLAIM,
  RECONCILIATION_PURGE,
  reconciliationClaimDocumentId,
  DEFAULT_UNANSWERED_AFTER_SECONDS,
  RECONCILIATION_BATCH_SIZE,
  reconciliationClaimTimeoutMs,
  reconciliationParameters,
  reconciledActivations,
  reconciliationClaims,
  reconciliationWindow,
  reconciliationClaimReference
} from './reconciliation-stores.js';
export {
  scheduledOperations,
  hasScheduledOperations,
  scheduleSeconds,
  scheduleCron,
  feedsGuardedEffect,
  scheduleDispatch,
  scheduleRepeatClause,
  BATCHED_PURGE,
  batchedPurgeParameters,
  batchedPurgeReference,
  SWEEP_BATCH_DEFAULT,
  sweepClaims,
  claimsForEntity,
  claimOrderField,
  sweepConfig,
  rescueShape,
  stallSql,
  missingClockCountSql,
  rescueProbes
} from './scheduling.js';
export {
  FORMAT_TEXT_BASES,
  numericConstraints,
  inheritedTypePattern,
  inheritedFormat,
  textConstraints,
  validationRules,
  elementValidationRules,
  DECIMAL_PRECISION
} from './constraints.js';
export { guardedFields } from './domain-guards.js';
export { physicalBucketName, declaredBuckets, isPublicBucket, uploadNotes } from './buckets.js';
export {
  isReservedSqlWord,
  quoteIdentifierFor,
  columnSpec,
  foldedShadow,
  keyShadow,
  LOCK_VERSION,
  AUDIT_COLUMNS,
  usesAuditableEntity,
  persistedMembers,
  elementTable,
  joinColumnOf,
  parentColumnOf,
  orderingFieldOf,
  orderingTieBreakerOf,
  naturalKeyBatchReason,
  replicaReadInListing,
  backReferenceTo,
  collectInternalEntities,
  collectionBatchSize,
  tableOf,
  uniqueFields,
  indexName,
  foreignKeyName,
  foreignKeyIndexName,
  partialUniqueIndexes,
  storedWhenValue,
  crossAggregateForeignKeys,
  uniqueConstraints,
  columnsFor,
  collectionIndexesOf,
  collectionIndexWithOwner,
  foreignKeyIndexColumns,
  sqlLiteral,
  discriminatorColumn,
  partialIndexSpecs,
  relievingOperations,
  childReliefs,
  childReliefNote,
  DELETED_AT,
  ANONYMIZED_AT,
  isLogicallyDeleted,
  liveUniqueColumns
} from './relational.js';
export {
  DOCUMENT_STORAGE,
  DOCUMENT_ID,
  storageOf,
  documentValueObjects,
  valueObjectShape,
  documentShape,
  documentPathsFor,
  naturalKeyIndexName,
  documentIndexSpecs,
  partialDocumentIndexSpecs,
  nestedIndexWarnings,
  nestedIndexSpecs,
  storeDocumentIndexes,
  documentIndexes,
  INDEX_EXPORT_FILE,
  exportIndexesScript,
  storeDocumentKey,
  storeDocumentFields
} from './document.js';
export {
  constraintErrors,
  raceOnlyConstraint,
  declaredConcurrencyError,
  CONCURRENT_MODIFICATION_MESSAGE,
  UNKNOWN_INTEGRITY_MESSAGE,
  TRANSACTION_TIMEOUT_MESSAGE
} from './constraint-errors.js';
export {
  GATEWAY_STATES,
  GATEWAY_REQUIREMENTS,
  gatewayRequirements,
  checkGatewaySupport,
  gatewayCoverage,
  PAYMENT_NOTICE_PATH,
  PAYMENT_TEST_SECRETS,
  paymentIdempotencyKey,
  refundIdempotencyKey,
  PAYMENT_ACTIONS,
  savedMethodIdempotencyKey,
  SAVED_METHOD_SEPARATOR,
  GATEWAY_TRANSLATIONS,
  gatewayTranslation,
  CURRENCY_MINOR_UNITS,
  CURRENCY_TABLE_PUBLISHED,
  JDK_MISSING_CURRENCIES,
  CURRENCY_CASES,
  currencyDigits,
  amountFitsCurrency,
  currencyNote,
  sweepIsolationNote
} from './payment-gateways.js';
export { cachedOperations, cacheInvalidations, unbackedInvalidations, CACHE_ENTRY_SEPARATOR, CACHE_KEY_PART_SEPARATOR } from './cache-plan.js';
export { refTargets, isRefTarget, refTargetsOf, listedIdQueries, idBatchReason, listedIdsNote } from './ref-targets.js';
export { usesOpenapi, openapiDocument, openapiYaml, derivedOpenapiFiles } from './openapi.js';
export { PAGEABLE_DEFAULT_SIZE, PAGEABLE_MAX_SIZE, translatableSort, pageableDefaults } from './pagination.js';
export { lastKnownNeeds as lastKnownNeedsNeutral, servesLastKnown, lastKnownNeedsOf } from './last-known.js';
export {
  usesTelemetry,
  OBSERVATIONS,
  OUTBOX_DEAD_LETTERED,
  ATTRIBUTES,
  OUTCOMES,
  INSTRUMENTATION,
  instrumentationFor,
  METRICS_TRANSPORT,
  promMetric,
  promGauge,
  promTag
} from './telemetry-vocabulary.js';
export { observabilityAssets, dashboardUid } from './observability-assets.js';
export { deployFiles, publishedUrls, postmanEnvironmentPath, builtinScopes, appImage } from './deploy.js';
export { DEPLOY_CASES, probeDeployBackend, trafficPath, httpRead } from './deploy-probes.js';
export {
  GENERATOR_TABLES,
  STEP_ENGINES,
  STEP_MARK,
  STEP_PREFIX,
  storeColumnType,
  schemaStepSql,
  stepHeader,
  stepSlug,
  createdTablesInSql,
  isGeneratorStep,
  nextStepVersion,
  planSchemaSteps,
  schemaStepFiles
} from './schema-steps.js';
export { internalUniqueKeys } from './internal-unique.js';
