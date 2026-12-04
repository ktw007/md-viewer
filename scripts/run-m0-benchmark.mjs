import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createBenchmarkDocument } from '../packages/editor/src/benchmark.ts';

const root = resolve(import.meta.dirname, '..');
const executable = resolve(root, 'target/release/md-viewer-desktop.exe');
const smoke = process.argv.includes('--smoke');
await stat(executable).catch(() => {
  throw new Error('Build the release desktop app first: pnpm desktop:build --no-bundle');
});
await mkdir(resolve(root, 'artifacts/benchmarks'), { recursive: true });
const runId = Date.now();
const reportPath = resolve(
  root,
  `artifacts/benchmarks/tauri-${smoke ? 'smoke-' : ''}${runId}.json`,
);
const progressPath = reportPath.replace(/\.json$/, '.progress.json');
const fixtureRoot = resolve(root, `artifacts/benchmarks/m0-${smoke ? 'smoke' : 'bench'}-${runId}`);
const note = resolve(fixtureRoot, `project/${smoke ? 'note' : 'performance'}.md`);
const secondNote = resolve(fixtureRoot, 'project/second.md');
const fixture =
  '# M0 native smoke fixture\n\n本地编码与原子保存验证。\n\n![local](assets/sample.svg)\n';
await mkdir(resolve(fixtureRoot, 'project/assets'), { recursive: true });
const svg = await readFile(resolve(root, 'apps/desktop/public/sample.svg'));
await writeFile(resolve(fixtureRoot, 'project/assets/sample.svg'), svg);
if (smoke) {
  await Promise.all([
    writeFile(note, fixture),
    writeFile(secondNote, '# M0 forwarded instance fixture\n'),
    writeFile(
      resolve(fixtureRoot, 'project/secret.md'),
      '# This document is outside the explicit file grant.\n',
    ),
    writeFile(resolve(fixtureRoot, 'outside.svg'), svg),
  ]);
} else {
  const excerpt = await readFile(resolve(root, 'apps/desktop/src/fixtures/welcome.md'), 'utf8');
  await writeFile(note, createBenchmarkDocument(excerpt));
}
const started = performance.now();
const nativeEnv = { ...process.env, MDV_M0_BENCHMARK_OUTPUT: reportPath };
if (smoke) nativeEnv.MDV_M0_SMOKE = '1';
else delete nativeEnv.MDV_M0_SMOKE;
const child = spawn(executable, [note], {
  cwd: root,
  windowsHide: true,
  env: nativeEnv,
  stdio: ['ignore', 'pipe', 'pipe'],
});
let diagnostics = '';
let finished = false;
let secondExit = null;
child.stdout.on('data', (chunk) => {
  diagnostics += chunk;
});
child.stderr.on('data', (chunk) => {
  diagnostics += chunk;
});
const externalStages = new Set();
const driver = (async () => {
  while (smoke && !finished) {
    let stage;
    try {
      stage = JSON.parse(await readFile(progressPath, 'utf8'));
    } catch {
      /* The checkpoint may be between writes. */
    }
    if (stage && !externalStages.has(stage)) {
      externalStages.add(stage);
      if (stage === 'external-change')
        await writeFile(note, fixture + `\nNative saved.\n\nExternal write at ${Date.now()}\n`);
      if (stage === 'second-instance') {
        const forwardedEnv = { ...process.env };
        delete forwardedEnv.MDV_M0_BENCHMARK_OUTPUT;
        delete forwardedEnv.MDV_M0_SMOKE;
        const forwarded = spawn(executable, [secondNote], {
          cwd: root,
          windowsHide: true,
          env: forwardedEnv,
          stdio: 'ignore',
        });
        const secondTimeout = setTimeout(() => forwarded.kill(), 5000);
        try {
          secondExit = await new Promise((resolve, reject) => {
            forwarded.once('error', reject);
            forwarded.once('exit', resolve);
          });
        } finally {
          clearTimeout(secondTimeout);
        }
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
})().catch((error) => {
  child.kill();
  return error;
});
const timeout = setTimeout(() => {
  child.kill();
}, 120_000);
let code;
try {
  code = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', resolve);
  });
} finally {
  finished = true;
  clearTimeout(timeout);
}
const driverError = await driver;
if (driverError) throw driverError;
if (code !== 0) throw new Error(`Desktop measurement exited ${code}. ${diagnostics}`);
const report = JSON.parse(await readFile(reportPath, 'utf8'));
report.wallTotalMs = performance.now() - started;
if (smoke) report.secondInstanceExitCode = secondExit;
await writeFile(reportPath, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ reportPath, ...report }, null, 2));
const invalidLoad =
  !smoke && (report.loadSource !== 'native-file' || report.metrics?.loadMethod !== 'callback');
const incompleteSmoke =
  smoke &&
  !['nativeFormulaRendered', 'katexFontLoaded', 'head'].every(
    (check) => report.smoke?.checks?.[check] === true,
  );
if (invalidLoad || incompleteSmoke)
  console.error(
    'The executable does not match the current measurement harness. Rebuild the desktop app.',
  );
if (
  report.error ||
  report.runtime !== 'tauri' ||
  report.cspViolations?.length ||
  invalidLoad ||
  incompleteSmoke ||
  (smoke && (!report.smoke?.passed || secondExit !== 0))
)
  process.exitCode = 1;
