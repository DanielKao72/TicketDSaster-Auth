const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const os = require('node:os');

const Telemetry = require('./Telemetry');

const run = promisify(execFile);
const TELEMETRY = path.join(__dirname, 'Telemetry.js');
const LOGGER = path.join(__dirname, '..', 'logging', 'Logger.js');
const OTEL_API = require.resolve('@opentelemetry/api');

// Child process preloaded with Telemetry.js, like `npm start`: writes one log
// line inside a span and one outside, then shuts the SDK down.
const SCRIPT = `
const { trace } = require(${JSON.stringify(OTEL_API)});
const Logger = require(${JSON.stringify(LOGGER)});
const Telemetry = require(${JSON.stringify(TELEMETRY)});
const log = Logger.create({});
trace.getTracer('test').startActiveSpan('work', (span) => { log.info('inside'); span.end(); });
log.info('outside');
log.info({ tracing: Telemetry.provider !== null, metrics: Telemetry.meterProvider !== null }, 'providers');
Telemetry.shutdown().then(() => log.info({ started: Telemetry.provider !== null }, 'done'));
`;

async function runPreloaded(env) {
  const { stdout, stderr } = await run(process.execPath, ['--require', TELEMETRY, '-e', SCRIPT], {
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...env },
    // Outside the project, so a developer's .env (dotenv) cannot add OTEL_*.
    cwd: os.tmpdir(),
    timeout: 20000,
  });
  const lines = stdout.split('\n').filter(Boolean).map((line) => JSON.parse(line));
  return { lines, stderr, byMsg: (msg) => lines.find((line) => line.msg === msg) };
}

describe('Telemetry (issue #23)', () => {
  test('solo arranca con un endpoint OTLP y sin OTEL_SDK_DISABLED', () => {
    assert.equal(Telemetry.isEnabled({}), false);
    assert.equal(Telemetry.isEnabled({ OTEL_EXPORTER_OTLP_ENDPOINT: 'http://alloy:4318' }), true);
    assert.equal(Telemetry.isEnabled({ OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: 'http://alloy:4318/v1/traces' }), true);
    assert.equal(
      Telemetry.isEnabled({ OTEL_EXPORTER_OTLP_ENDPOINT: 'http://alloy:4318', OTEL_SDK_DISABLED: 'true' }),
      false,
    );
  });

  test('las metricas se exportan cada 15 s salvo que OTEL_METRIC_EXPORT_INTERVAL diga otra cosa (issue #24)', () => {
    assert.equal(Telemetry.metricExportIntervalMs({}), 15000);
    assert.equal(Telemetry.metricExportIntervalMs({ OTEL_METRIC_EXPORT_INTERVAL: '5000' }), 5000);
    assert.equal(Telemetry.metricExportIntervalMs({ OTEL_METRIC_EXPORT_INTERVAL: 'abc' }), 15000);
    assert.equal(Telemetry.metricExportIntervalMs({ OTEL_METRIC_EXPORT_INTERVAL: '-1' }), 15000);
  });

  test('las metricas de host se limitan al proceso (issue #24)', () => {
    assert.deepEqual(Telemetry.HOST_METRIC_GROUPS, ['process.cpu', 'process.memory']);
  });

  test('las instrumentaciones incluyen las metricas de runtime de Node (issue #24)', () => {
    const names = Telemetry.instrumentations().map((i) => i.instrumentationName);
    assert.ok(names.some((name) => name.endsWith('instrumentation-runtime-node')), names.join());
  });

  test('los spans de Redis guardan solo el comando, nunca la clave con el codigo de invitacion', () => {
    assert.equal(Telemetry.redisStatement('EXISTS', ['invitation:SECRETCODE']), 'EXISTS');
  });

  test('/health no genera trazas', () => {
    const http = Telemetry.instrumentations().find((i) => i.instrumentationName.endsWith('instrumentation-http'));
    const ignore = http.getConfig().ignoreIncomingRequestHook;

    assert.equal(ignore({ url: '/health' }), true);
    assert.equal(ignore({ url: '/auth/login' }), false);
  });

  test('con endpoint, cada linea de log dentro de un span lleva trace_id y span_id (issue #22)', async () => {
    // Nothing listens on port 1: export fails, and that must not break anything.
    const { byMsg, stderr } = await runPreloaded({ OTEL_EXPORTER_OTLP_ENDPOINT: 'http://127.0.0.1:1' });

    assert.match(byMsg('inside').trace_id, /^[0-9a-f]{32}$/);
    assert.match(byMsg('inside').span_id, /^[0-9a-f]{16}$/);
    assert.equal(byMsg('outside').trace_id, undefined);
    assert.deepEqual([byMsg('providers').tracing, byMsg('providers').metrics], [true, true]);
    assert.equal(byMsg('done').started, false);
    assert.equal(stderr, '');
  });

  test('sin endpoint no hay trace_id ni salida del SDK', async () => {
    const { byMsg, stderr } = await runPreloaded({});

    assert.equal(byMsg('inside').trace_id, undefined);
    assert.deepEqual([byMsg('providers').tracing, byMsg('providers').metrics], [false, false]);
    assert.equal(stderr, '');
  });
});
