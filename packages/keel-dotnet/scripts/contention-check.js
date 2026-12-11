#!/usr/bin/env node
// EJECUTA el helper `ContendVersion` del arnés de keel-dotnet (G136 de extremo a extremo, keel-core/gen/version-contention.js)
// contra la base real de stock-reservation: el guion de keel-core por la entrada estándar en una sesión aparte, la sonda
// NOWAIT, la entrega y el final del guion, tal como lo emite Support/Harness.cs. En el papel del listener va el escritor de
// prueba de keel-core (`contentionWriterScript`). No arranca el servidor: la tabla la crea la red, con solo el id y la
// versión. Los casos y los sabotajes son los de los otros tres (CT-1, CT-2).
//
//   node packages/keel-dotnet/scripts/contention-check.js [--database=mysql] [--sabotage=contention-wait-zero|contention-ignore-exit] [--keep]
//
// Salidas: 0 verde (con sabotaje: cae en exactamente sus casos) · 1 rojo · 2 sin veredicto.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { loadService } from '@keel-system/keel-core';
import { DATABASES } from '@keel-system/keel-core/gen/infra-catalog';
import { CONTENTION_HARNESS_SABOTAGES, CONTENTION_NO_WAITER, contentionCliArgv, contentionWriterScript } from '@keel-system/keel-core/gen/version-contention';
import { resolveRuntime } from '../../keel-nest/scripts/lib/database-container.js';
import { planService } from '../src/scaffold/index.js';
import { csString } from '../src/scaffold/render.js';
import { FIXTURES_DIR, makeWorkspace } from '../test/helpers/workspace.js';

const args = process.argv.slice(2);
const keep = args.includes('--keep');
const database = args.find((arg) => arg.startsWith('--database='))?.split('=')[1] ?? 'postgresql';
const sabotage = args.find((arg) => arg.startsWith('--sabotage='))?.split('=')[1] ?? null;
const DESIGN = 'stock-reservation';

const SABOTAGES = {
  'contention-wait-zero': (text) => text.replace(/\.Replace\(":waitSeconds", "\d+", StringComparison\.Ordinal\)/, '.Replace(":waitSeconds", "0", StringComparison.Ordinal)'),
  'contention-ignore-exit': (text) => text.replace(/ {12}if \(session\.ExitCode != 0\)\n {16}throw new InvalidOperationException\(\$"ContendVersion: [^\n]*\n/, '')
};
if (sabotage && !SABOTAGES[sabotage]) {
  console.error(`No hay ningún sabotaje '${sabotage}'. Los hay: ${Object.keys(SABOTAGES).join(', ')}.`);
  process.exit(2);
}
const runtime = resolveRuntime();
if (!runtime) {
  console.error('contention-check necesita podman o docker en marcha.');
  process.exit(2);
}
const run = (command, commandArgs, options = {}) => {
  const result = spawnSync(command, commandArgs, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...options, env: { ...process.env, CONTAINER_RUNTIME: runtime } });
  return { status: result.status ?? 1, output: `${result.stdout ?? ''}${result.stderr ?? ''}` };
};

const workspace = makeWorkspace('keel-dotnet-contention-check-');
const dir = path.join(workspace, 'p');
const { manifest, layers } = loadService(path.join(FIXTURES_DIR, DESIGN));
const plan = planService({ manifest, layers, workspace, stack: { database, broker: 'rabbitmq' } });
for (const file of plan.files) {
  const target = path.join(dir, file.path);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, file.content);
}
const testsDir = path.join(dir, 'tests', fs.readdirSync(path.join(dir, 'tests')).find((name) => name.endsWith('.IntegrationTests')));
const testsProject = path.basename(testsDir);
const harness = path.join(testsDir, 'Support', 'Harness.cs');
const harnessText = fs.readFileSync(harness, 'utf8');
if (!harnessText.includes('public static void ContendVersion(')) {
  console.error('El arnés emitido no trae ContendVersion.');
  process.exit(1);
}
if (sabotage) {
  const changed = SABOTAGES[sabotage](harnessText);
  if (changed === harnessText) {
    console.error(`El sabotaje '${sabotage}' no se aplica al Harness.cs de hoy (¿cambió el texto?).`);
    process.exit(2);
  }
  fs.writeFileSync(harness, changed);
  console.log(`(sabotaje: ${sabotage}; tiene que caer ${CONTENTION_HARNESS_SABOTAGES[sabotage].breaks.join(', ')})`);
}

const entry = DATABASES[database];
const dbName = DESIGN.replaceAll('-', '_');
const container = `${DESIGN}-db`;
const argv = contentionCliArgv(database, entry, dbName);
const literal = (id) => `${entry.uuidLiteral.prefix}${id}${entry.uuidLiteral.suffix}`;
const target = { table: 'reservations', idColumn: 'id' };
const ids = { 'CT-1': crypto.randomUUID(), 'CT-2': crypto.randomUUID() };
const idType = database === 'postgresql' ? 'uuid' : 'binary(16)';
const setup = [`CREATE TABLE ${target.table} (${target.idColumn} ${idType} PRIMARY KEY, lock_version bigint NOT NULL);`, ...Object.values(ids).map((id) => `INSERT INTO ${target.table} (${target.idColumn}, lock_version) VALUES (${literal(id)}, 0);`)].join('\n');
const sql = (script) => run(runtime, ['exec', '-i', container, ...argv], { input: script });
const version = (id) => csString(`SELECT lock_version FROM ${target.table} WHERE id = ${literal(id)};`);

fs.writeFileSync(
  path.join(testsDir, 'ContentionProbe.cs'),
  `namespace ${testsProject};

using System.Diagnostics;
using ${testsProject}.Support;
using Xunit;

/// <summary>La red de ContendVersion (scripts/contention-check.js): no es parte del proyecto.</summary>
public sealed class ContentionProbe
{
    private static readonly string[] Arguments = [${['exec', '-i', container, ...argv].map(csString).join(', ')}];

    private static string Session(string script)
    {
        var start = new ProcessStartInfo(${csString(runtime)}) { RedirectStandardOutput = true, RedirectStandardError = true, RedirectStandardInput = true, UseShellExecute = false, StandardInputEncoding = new System.Text.UTF8Encoding(false), StandardOutputEncoding = System.Text.Encoding.UTF8, StandardErrorEncoding = System.Text.Encoding.UTF8 };
        foreach (var argument in Arguments) start.ArgumentList.Add(argument);
        using var process = Process.Start(start)!;
        process.StandardInput.Write(script);
        process.StandardInput.Close();
        var stderr = process.StandardError.ReadToEndAsync();
        var stdout = process.StandardOutput.ReadToEnd();
        process.WaitForExit();
        var last = stdout.Trim().Split('\\n').Where(line => line.Length > 0 && !line.StartsWith("mysql:", StringComparison.Ordinal)).LastOrDefault()?.Trim() ?? "";
        return process.ExitCode == 0 ? last : $"{last} (salida {process.ExitCode}: {stdout}{stderr.Result})";
    }

    [Fact]
    public async Task CT1_ElEscritorQueLeyoAntesSeQuedaSinFila()
    {
        Task<string>? writer = null;
        Harness.ContendVersion("Reservation", ${csString(ids['CT-1'])}, () => writer = Task.Run(() => Session(${csString(contentionWriterScript(database, target).replaceAll(':entityId', literal(ids['CT-1'])))})));
        Assert.NotNull(writer);
        Assert.Equal("0", await writer);
        Assert.Equal("1", Session(${version(ids['CT-1'])}));
    }

    [Fact]
    public void CT2_SinNadieQueEscribaElHelperFalla()
    {
        var failure = Assert.Throws<InvalidOperationException>(() => Harness.ContendVersion("Reservation", ${csString(ids['CT-2'])}, () => { }));
        Assert.Contains(${csString(CONTENTION_NO_WAITER.split(' (')[0])}, failure.Message, StringComparison.Ordinal);
        Assert.Equal("0", Session(${version(ids['CT-2'])}));
    }
}
`
);

console.log(`contention-check · ${DESIGN} (${database}) · ${runtime}`);
const compose = (more) => run(runtime, ['compose', '-f', 'infra/docker-compose.yaml', ...more], { cwd: dir });
let exitCode = 2;
try {
  const solution = fs.readdirSync(dir).find((name) => name.endsWith('.slnx'));
  const built = run('dotnet', ['build', solution, '-c', 'Debug', '--nologo'], { cwd: dir });
  const up = built.status === 0 ? compose(['up', '-d', 'db']) : built;
  if (up.status !== 0) {
    console.error(up.output.split('\n').filter((line) => /error|Error/.test(line)).slice(0, 30).join('\n') || up.output.slice(-3000));
  } else {
    const deadline = Date.now() + 180_000;
    let ready = false;
    while (!ready && Date.now() < deadline) {
      ready = sql('SELECT 1;').status === 0;
      if (!ready) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2000);
    }
    const created = ready ? sql(setup) : { status: 1, output: 'la base no aceptó conexiones a tiempo' };
    if (created.status !== 0) {
      console.error(`No se pudo preparar la tabla: ${created.output}`);
    } else {
      const report = path.join(dir, 'build', 'contention.xml');
      fs.mkdirSync(path.dirname(report), { recursive: true });
      const dll = path.join(testsDir, 'bin', 'Debug', 'net10.0', `${testsProject}.dll`);
      run('dotnet', [dll, '-noLogo', '-noColor', '-class', `${testsProject}.ContentionProbe`, '-result-junit', report], { cwd: dir });
      const xml = fs.existsSync(report) ? fs.readFileSync(report, 'utf8') : '';
      const results = [...xml.matchAll(/<testcase[^>]*\bname="([^"]+)"[^>]*?(\/>|>([\s\S]*?)<\/testcase>)/g)].map((match) => ({
        id: /CT(\d)_/.exec(match[1])?.[0].replace(/CT(\d)_/, 'CT-$1') ?? match[1],
        ok: !/<(failure|error)/.test(match[3] ?? ''),
        detail: /message="([^"]*)"/.exec(match[3] ?? '')?.[1]?.slice(0, 300) ?? ''
      }));
      if (results.length === 0) {
        console.error('La sonda no llegó a ejecutarse.');
      } else {
        for (const item of results) console.log(`  ${item.ok ? 'OK  ' : 'KO  '} ${item.id}${item.detail ? ` — ${item.detail}` : ''}`);
        const fell = results.filter((item) => !item.ok).map((item) => item.id).sort();
        if (sabotage) {
          const want = [...CONTENTION_HARNESS_SABOTAGES[sabotage].breaks].sort();
          const exact = fell.join() === want.join();
          console.log(`\n  cayeron ${fell.join(', ') || 'ninguno'}; tenían que caer ${want.join(', ')} → ${exact ? 'VERDE' : 'ROJO'}`);
          exitCode = exact ? 0 : 1;
        } else {
          console.log(`\n  ${results.length - fell.length}/${results.length} en verde`);
          exitCode = fell.length > 0 ? 1 : 0;
        }
      }
    }
  }
} finally {
  if (keep) console.log(`\n  --keep: el proyecto queda en ${dir} y la base en pie.`);
  else compose(['down', '-v']);
}
process.exit(exitCode);
