// `keel-spring check` — ¿es factible generar este diseño, y qué va a costar?
//
// Se ejecuta DESDE EL WORKSPACE DE DISEÑO y no escribe nada. Existe por una asimetría
// cara: todo lo que este generador sabe decir sobre un diseño lo decía solo `build`, o
// sea cuando el diseño ya se había dado por cerrado, el stack ya se había elegido y el
// proyecto ya estaba sembrado. Un hueco descubierto ahí no cuesta una corrección: cuesta
// volver al YAML, reabrir la sesión de diseño, regenerar los derivados y rehacer el
// camino — y si no se descubre ahí, lo descubre un agente dentro del proyecto, que es un
// ciclo entero de cinco agentes y una suite contra infraestructura real.
//
// Lo que NO es: no es `keel validate --for spring`. keel-core sigue sin saber que Spring
// existe; es el generador el que viene al workspace a opinar, no el núcleo el que
// pregunta por un generador.
//
// Y no se confunde con `build --check`, que opina sobre otra cosa: aquel mira si un
// proyecto YA GENERADO se quedó atrás respecto al generador instalado. Este mira si un
// DISEÑO puede generarse, y corre cuando todavía no hay proyecto ninguno.
import path from 'node:path';
import pc from 'picocolors';
import { isKeelWorkspace, resolveServiceDir, loadService, loadFixtures, validateService, assessReadiness, classifyWarnings } from '@keel-system/keel-core';
import { SUPPORTED_DSL } from '../lib/assets.js';
import { checkSupportedFeatures } from '../lib/supported-features.js';
import { planService } from '../scaffold/index.js';
import { DATABASES, PAYMENT_GATEWAYS } from '../lib/stack-catalog.js';
import { gatewayCoverage } from '../lib/gateway-support.js';
import { readDesignGaps } from '@keel-system/keel-core/gen/design-gaps';
import { identityCoverage } from '@keel-system/keel-core/gen/identity-support';
import { AUTH } from '@keel-system/keel-core/gen/infra-catalog';
import { readGeneratorGaps } from '@keel-system/keel-core/gen/footprint-gate';

// El archivo que el cierre del pipeline escribe en la raíz del proyecto generado.

const bullet = (color, message) => console.log(`  ${pc[color]('•')} ${message}`);

function heading(title) {
  console.log();
  console.log(pc.bold(title));
}

export function check(inputPath, { database = null, paymentGateway = null, strict = false } = {}) {
  const workspace = process.cwd();
  if (!isKeelWorkspace(workspace)) {
    console.error(pc.red('Este directorio no es un workspace Keel (falta schema/service.schema.json).'));
    console.error(`Ejecuta primero ${pc.cyan('keel init')}.`);
    process.exitCode = 1;
    return;
  }
  if (!inputPath) {
    console.error(pc.red('Falta el servicio a comprobar: keel-spring check specs/<servicio>'));
    process.exitCode = 1;
    return;
  }
  if (paymentGateway && !PAYMENT_GATEWAYS[paymentGateway]) {
    console.error(pc.red(`✘ La pasarela '${paymentGateway}' no está en el catálogo: ${Object.keys(PAYMENT_GATEWAYS).join(', ')}.`));
    process.exitCode = 1;
    return;
  }
  if (database && !DATABASES[database]) {
    console.error(pc.red(`✘ El motor '${database}' no está en el catálogo: ${Object.keys(DATABASES).join(', ')}.`));
    process.exitCode = 1;
    return;
  }

  const { dir, error: resolveError } = resolveServiceDir(inputPath);
  if (resolveError) {
    console.error(pc.red(resolveError));
    process.exitCode = 1;
    return;
  }

  const { manifest, layers, errors: loadErrors } = loadService(dir);
  if (!manifest) {
    for (const message of loadErrors) console.error(pc.red(`✘ ${message}`));
    process.exitCode = 1;
    return;
  }
  if (!SUPPORTED_DSL.includes(manifest.keel)) {
    console.error(
      pc.red(`✘ DSL keel ${manifest.keel ?? '(sin declarar)'} no soportado por keel-spring (soporta: ${SUPPORTED_DSL.join(', ')}).`)
    );
    process.exitCode = 1;
    return;
  }

  let blocking = 0;
  let notices = 0;

  // 1 — La frontera del generador: lo que el diseño declara y keel-spring no materializa.
  const features = checkSupportedFeatures(manifest, layers);
  heading('Frontera del generador');
  if (features.errors.length === 0 && features.warnings.length === 0) {
    console.log(pc.dim('  Todo lo que declara el diseño tiene traducción en keel-spring.'));
  }
  for (const message of features.errors) {
    bullet('red', message);
    blocking += 1;
  }
  for (const message of features.warnings) {
    bullet('yellow', message);
    notices += 1;
  }

  // 2 — El diseño contra sí mismo. Estricta, sin --wip: un diseño en progreso no se
  // genera, y esta comprobación existe precisamente para el momento de cerrarlo.
  const validation = validateService(dir, { wip: false });
  heading('Diseño');
  const designProblems = [
    ...validation.loadErrors,
    ...validation.schemaErrors.map(({ file }) => `${file}: no cumple su schema (detalle en keel validate)`),
    ...validation.crossRefErrors,
    ...validation.pending.map((message) => `pendiente: ${message}`),
    ...validation.obligations.errors,
    ...[...validation.obligations.open, ...validation.obligations.stale].map(
      (item) => `${item.id} ${item.scope}: ${item.message}`
    )
  ];
  if (designProblems.length === 0) {
    console.log(pc.dim('  keel validate en verde, decisiones de diseño cerradas.'));
  }
  for (const message of designProblems) {
    bullet('red', message);
    blocking += 1;
  }
  // Lo que decisions.yaml ya acepta no es un aviso: se contestó (misma vara que keel validate).
  for (const { message } of classifyWarnings(validation.warnings, validation.undecided, validation.incoherences).shown) {
    bullet('yellow', message);
    notices += 1;
  }

  // 2b — Si el diseño está LISTO, no solo si es generable: la misma checklist que
  // `keel validate --ready` y que build exige. Desde la fase 2 build se niega sin
  // --accept-unready, así que check —que predice lo que hará build— sale en ROJO, con o sin
  // --strict. No suma a `blocking`: la traducción a código de abajo se sigue intentando, porque
  // sus avisos son justo lo que ayuda a cerrar el diseño.
  const readiness = assessReadiness(dir, { validation });
  heading('Diseño listo para generar');
  if (readiness.ready) {
    console.log(pc.dim('  Todos los criterios del cierre se cumplen.'));
  } else {
    for (const entry of readiness.criteria.filter((item) => !item.ok)) {
      bullet('yellow', `${entry.title} ${pc.dim(`[${entry.id}]`)}${entry.detail ? pc.dim(` — ${entry.detail}`) : ''}`);
    }
    console.log(
      pc.dim(
        `  build se negará a generarlo salvo con --accept-unready. Detalle: keel validate --ready ${path.relative(workspace, dir).split(path.sep).join('/')}`
      )
    );
  }

  // 3 — El modelo: lo que solo se ve al traducir el diseño a código. Aquí viven las
  // familias que han costado una corrida cada una (el rescate sin reloj, la
  // reconciliación con dos entidades en espera, la llamada sin method/path, la clave
  // natural que nombra un campo inexistente). Solo tiene sentido si el diseño es
  // consistente: sobre uno roto, buildModel hablaría de referencias que no existen.
  // 2b — Con capa payments, qué pasarelas pueden servir este diseño. Es la portabilidad del diseño
  // de un vistazo: la promesa es un único diseño para todas, y aquí se ve para cuáles se cumple.
  let servingGateway = paymentGateway;
  if (layers.payments) {
    heading('Pasarelas de pago');
    const ids = paymentGateway ? [paymentGateway] : Object.keys(PAYMENT_GATEWAYS);
    const coverage = gatewayCoverage(layers, ids);
    for (const entry of coverage) {
      if (entry.errors.length === 0) {
        console.log(`  ${pc.green('✔')} ${entry.id}${entry.warnings.length > 0 ? pc.dim(` — ${entry.warnings.length} sin verificar`) : ''}`);
      } else {
        console.log(`  ${pc.red('✘')} ${entry.id}`);
      }
      for (const message of entry.errors) bullet('red', message);
      for (const message of entry.warnings) bullet('yellow', message);
      notices += entry.warnings.length;
    }
    const serving = coverage.filter((entry) => entry.errors.length === 0);
    // Con una pasarela pedida, que no la cubra bloquea. Sin ella, bloquea solo que no la cubra ninguna.
    if (serving.length === 0) blocking += 1;
    servingGateway = serving[0]?.id ?? null;
  }

  // 2c — Con identidad por token, qué proveedores del catálogo pueden servir lo que el diseño lee del token
  // (keel-core/gen/identity-support.js, la misma matriz en los cuatro generadores).
  const identityProviders = identityCoverage(layers, Object.keys(AUTH));
  if (identityProviders.some((entry) => entry.cells.length > 0)) {
    heading('Proveedores de identidad');
    for (const entry of identityProviders) {
      const extra = entry.errors.length === 0 && entry.warnings.length > 0 ? pc.dim(` — ${entry.warnings.length} con configuración`) : '';
      console.log(`  ${entry.errors.length === 0 ? pc.green('✔') : pc.red('✘')} ${entry.id}${extra}`);
      for (const message of entry.errors) bullet('red', message);
      for (const message of entry.warnings) bullet('yellow', message);
      notices += entry.errors.length + entry.warnings.length;
    }
  }

  heading('Traducción a código');
  if (blocking > 0) {
    console.log(pc.dim('  (no se intenta: primero hay que cerrar lo de arriba)'));
  } else {
    let plan;
    try {
      const stack = { ...(database ? { database } : {}), ...(servingGateway ? { paymentGateway: servingGateway } : {}) };
      plan = planService({ manifest, layers, fixtures: loadFixtures(dir).doc, workspace, stack: Object.keys(stack).length > 0 ? stack : null });
    } catch (error) {
      bullet('red', `el generador no puede construir el proyecto: ${error.message}`);
      blocking += 1;
    }
    if (plan) {
      if (plan.model.warnings.length === 0) {
        console.log(pc.dim(`  Sin avisos. ${plan.files.length} archivos se generarían sin intervención.`));
      }
      for (const message of plan.model.warnings) {
        bullet('yellow', message);
        notices += 1;
      }
      // El motor no lo elige el diseño, así que un aviso de dialecto puede depender de
      // una decisión que todavía no se ha tomado. Decirlo es la diferencia entre un
      // informe y un informe en el que se puede confiar.
      if (!database && plan.stack.database) {
        console.log(
          pc.dim(
            `  Supuesto: ${plan.stack.database} (default del modelo '${layers.persistence?.default?.model ?? 'relational'}'). ` +
              `Con --database <motor> se comprueba el que vayas a usar.`
          )
        );
      }
    }
  }

  // 4 — Lo que la generación ya encontró y volvía al diseñador a mano.
  //
  // El pipeline de agentes escribe sus `designGaps` en la raíz del proyecto generado, y
  // hasta aquí morían en un informe en prosa: alguien tenía que acordarse de abrirlo y de
  // traerlos de vuelta al YAML. Como este comando corre DESDE el workspace y el proyecto
  // vive en services/<servicio>-<tech>/, leerlo no cuesta ningún comando nuevo.
  //
  // Se cuentan como avisos, no como bloqueos: son propuestas del generador sobre el
  // diseño, y quien decide es el diseñador.
  const gaps = readDesignGaps(workspace, manifest, 'spring');
  if (gaps.entries.length > 0 || gaps.error) {
    heading('Huecos que reportó la generación');
    if (gaps.error) {
      bullet('yellow', gaps.error);
      notices += 1;
    }
    if (gaps.stale) {
      console.log(
        pc.dim(
          `  Son de la v${gaps.version} y el diseño va por v${manifest.service?.version}: reléelos antes de darlos por vigentes.`
        )
      );
    }
    // El estampado de build: si el proyecto salió de un diseño que no estaba listo, sus
    // huecos pueden ser de ESE diseño y no del método. Es exactamente la confusión que el
    // estampado existe para evitar.
    if (gaps.design && gaps.design.ready === false) {
      console.log(
        pc.dim(
          `  El build que los produjo partió de un diseño no listo (v${gaps.design.version}, faltaban: ` +
            `${gaps.design.missing.join(', ')}` +
            `${gaps.design.acceptedUnready ? '; generado a sabiendas con --accept-unready' : ''}` +
            `): pueden ser del diseño y no del método.`
        )
      );
    }
    for (const gap of gaps.entries) {
      const donde = gap.unit ? `${gap.layer}.${gap.unit}` : gap.layer;
      bullet('yellow', `${pc.cyan(donde)} [${gap.kind}] ${gap.proposal}`);
      notices += 1;
    }
  }

  // 5 — El veredicto.
  // Lo que la puerta de la huella hizo declarar (generator-gaps.yaml, keel-core/gen/footprint-gate.js): archivos que build
  // dejó completos y el agente tuvo que cambiar. No son del diseño ni cuentan como aviso: vuelven a quien mantiene el generador.
  const generatorGaps = readGeneratorGaps(workspace, manifest, 'spring');
  if (generatorGaps.entries.length > 0 || generatorGaps.error) {
    heading('Huecos del generador que declaró la generación');
    if (generatorGaps.error) console.log(`  ${pc.yellow('•')} ${generatorGaps.error}`);
    for (const gap of generatorGaps.entries) console.log(`  ${pc.magenta('•')} ${pc.cyan(gap?.file ?? '?')} — ${gap?.missing ?? ''}`);
    console.log(pc.dim('  Son del generador, no del diseño: no se cierran con /keel-evolve.'));
  }

  heading('Resumen');
  if (blocking > 0) {
    console.log(pc.red(`  ${blocking} bloqueo(s) y ${notices} aviso(s). El diseño todavía no es generable.`));
    process.exitCode = 1;
    return;
  }
  if (!readiness.ready) {
    const missing = readiness.criteria.filter((item) => !item.ok).length;
    console.log(
      pc.red(
        `  Generable, pero no listo: faltan ${missing} criterio(s) del cierre y ${notices} aviso(s). ` +
          'build se negará salvo con --accept-unready.'
      )
    );
    process.exitCode = 1;
    return;
  }
  if (notices > 0 && strict) {
    console.log(pc.red(`  ${notices} aviso(s), y --strict los trata como bloqueo.`));
    process.exitCode = 1;
    return;
  }
  console.log(
    notices > 0
      ? pc.yellow(`  Factible con ${notices} aviso(s). Cada uno dice qué se genera en su lugar: léelos antes de cerrar.`)
      : pc.green('  Factible, sin avisos.')
  );
  console.log(pc.dim(`  Siguiente paso: ${pc.cyan(`keel-spring build ${path.relative(workspace, dir).split(path.sep).join('/')}`)}`));
}
