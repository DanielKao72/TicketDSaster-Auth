const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { setTimeout: sleep } = require('node:timers/promises');

const { SpanStatusCode } = require('@opentelemetry/api');

const ResiliencePolicy = require('./ResiliencePolicy');
const InMemoryTracing = require('../observability/InMemoryTracing');
const ServiceUnavailableError = require('../../core/use-cases/errors/ServiceUnavailableError');
const UserAlreadyExistsError = require('../../core/use-cases/errors/UserAlreadyExistsError');
const InMemoryAuthMetrics = require('../../adapters/services/InMemoryAuthMetrics');

const silentLogger = { warn: () => {} };

// Issue #23: spans are kept in memory for this file's tracing tests.
const tracing = InMemoryTracing.install();

function createPolicy({
  timeoutMs = 50,
  budgetMs,
  maxAttempts = 2,
  consecutiveFailures = 3,
  halfOpenAfterMs = 60,
  metrics,
} = {}) {
  return new ResiliencePolicy({
    name: 'redis',
    timeoutMs,
    budgetMs,
    retry: { maxAttempts, initialDelayMs: 1, maxDelayMs: 2 },
    breaker: { consecutiveFailures, halfOpenAfterMs },
    logger: silentLogger,
    metrics,
  });
}

// Counts calls and fails the first `failures` of them.
function flakyOperation(failures, result = 'ok') {
  const operation = async () => {
    operation.calls += 1;
    if (operation.calls <= failures) {
      throw new Error('connection reset');
    }
    return result;
  };
  operation.calls = 0;
  return operation;
}

describe('ResiliencePolicy', () => {
  test('devuelve el resultado de la llamada cuando sale bien', async () => {
    const policy = createPolicy();

    assert.equal(await policy.execute(async () => 'ok'), 'ok');
    assert.equal(policy.state, 'closed');
  });

  test('Timeout: una llamada lenta termina en ServiceUnavailableError', async () => {
    const policy = createPolicy({ timeoutMs: 10, maxAttempts: 0 });

    await assert.rejects(
      () => policy.execute(() => sleep(200, 'tarde')),
      (error) => error instanceof ServiceUnavailableError && error.dependency === 'redis',
    );
  });

  // Without a budget, 3 attempts of 50 ms would take 150 ms or more.
  test('Budget: limita la llamada completa, reintentos incluidos', async () => {
    const policy = createPolicy({ timeoutMs: 50, maxAttempts: 2, budgetMs: 70 });
    let attempts = 0;
    const startedAt = Date.now();

    await assert.rejects(
      () => policy.execute(() => {
        attempts += 1;
        return sleep(200, 'tarde');
      }),
      ServiceUnavailableError,
    );

    assert.ok(Date.now() - startedAt < 140, `tardó ${Date.now() - startedAt} ms`);
    assert.equal(attempts, 2);
  });

  test('Budget: no se aplica a las operaciones con { timeout: false }', async () => {
    const policy = createPolicy({ budgetMs: 10 });

    assert.equal(await policy.execute(() => sleep(40, 'ok'), { idempotent: false, timeout: false }), 'ok');
  });

  test('Retry: un fallo transitorio se reintenta y la llamada acaba bien', async () => {
    const policy = createPolicy({ maxAttempts: 2 });
    const operation = flakyOperation(2);

    assert.equal(await policy.execute(operation), 'ok');
    assert.equal(operation.calls, 3);
  });

  test('Retry: una operacion no idempotente se intenta una sola vez', async () => {
    const policy = createPolicy({ maxAttempts: 2 });
    const operation = flakyOperation(1);

    await assert.rejects(() => policy.execute(operation, { idempotent: false }), ServiceUnavailableError);
    assert.equal(operation.calls, 1);
  });

  test('un error de negocio se propaga sin reintentos ni abrir el circuito', async () => {
    const policy = createPolicy({ consecutiveFailures: 1 });
    let calls = 0;
    const operation = async () => {
      calls += 1;
      throw new UserAlreadyExistsError('ana');
    };

    await assert.rejects(() => policy.execute(operation), UserAlreadyExistsError);
    await assert.rejects(() => policy.execute(operation), UserAlreadyExistsError);
    assert.equal(calls, 2);
    assert.equal(policy.state, 'closed');
  });

  test('CircuitBreaker: tras N fallos se abre y deja de llamar al store', async () => {
    const policy = createPolicy({ maxAttempts: 0, consecutiveFailures: 3 });
    const operation = flakyOperation(Infinity);

    for (let i = 0; i < 3; i += 1) {
      await assert.rejects(() => policy.execute(operation), ServiceUnavailableError);
    }
    assert.equal(policy.state, 'open');

    await assert.rejects(() => policy.execute(operation), ServiceUnavailableError);
    assert.equal(operation.calls, 3);
  });

  test('CircuitBreaker: pasa a semiabierto y se cierra si la llamada de prueba sale bien', async () => {
    const policy = createPolicy({ maxAttempts: 0, consecutiveFailures: 1, halfOpenAfterMs: 30 });

    await assert.rejects(() => policy.execute(flakyOperation(1)), ServiceUnavailableError);
    assert.equal(policy.state, 'open');

    await sleep(50);
    assert.equal(await policy.execute(async () => 'ok'), 'ok');
    assert.equal(policy.state, 'closed');
  });

  test('Fallback: una operacion puede devolver un valor en lugar del 503', async () => {
    const policy = createPolicy({ maxAttempts: 0 });

    const result = await policy.execute(flakyOperation(1), { fallback: () => 'por defecto' });

    assert.equal(result, 'por defecto');
  });

  test('el 503 indica cuando reintentar segun el tiempo de semiapertura', async () => {
    const policy = createPolicy({ maxAttempts: 0, halfOpenAfterMs: 10000 });

    await assert.rejects(
      () => policy.execute(flakyOperation(1)),
      (error) => error.retryAfterSeconds === 10,
    );
  });
});

describe('ResiliencePolicy: trazas (issue #23)', () => {
  test('cada llamada abre un span "<store> call" con la dependencia y el estado del circuito', async () => {
    tracing.reset();
    const policy = createPolicy();

    await policy.execute(async () => 'ok');

    const [span] = tracing.spans();
    assert.equal(span.name, 'redis call');
    assert.equal(span.attributes.dependency, 'redis');
    assert.equal(span.attributes['circuit.state'], 'closed');
    assert.equal(span.status.code, SpanStatusCode.UNSET);
  });

  test('los reintentos, el timeout y el fallback quedan como eventos y el span falla', async () => {
    tracing.reset();
    const policy = createPolicy({ timeoutMs: 10, maxAttempts: 1 });

    await assert.rejects(() => policy.execute(() => sleep(50)), ServiceUnavailableError);

    const [span] = tracing.spans();
    const events = span.events.map((event) => event.name);
    assert.ok(events.includes('timeout'), events.join());
    assert.ok(events.includes('retry'), events.join());
    assert.equal(events.at(-1), 'fallback');
    assert.equal(span.status.code, SpanStatusCode.ERROR);
  });

  test('el circuito que se abre deja el evento circuit_open', async () => {
    tracing.reset();
    const policy = createPolicy({ maxAttempts: 0, consecutiveFailures: 1 });

    await assert.rejects(() => policy.execute(flakyOperation(1)), ServiceUnavailableError);

    assert.ok(tracing.spans()[0].events.some((event) => event.name === 'circuit_open'));
  });

  test('un error de negocio no marca el span como fallido', async () => {
    tracing.reset();
    const policy = createPolicy();

    await assert.rejects(
      () =>
        policy.execute(async () => {
          throw new UserAlreadyExistsError('ana');
        }),
      UserAlreadyExistsError,
    );

    const [span] = tracing.spans();
    assert.equal(span.status.code, SpanStatusCode.UNSET);
    assert.equal(span.events.length, 0);
  });

  // Issue #25: retries and fallbacks per store, and the circuit state gauge.
  describe('métricas', () => {
    test('cuenta reintentos y el fallback con el nombre del store', async () => {
      const metrics = new InMemoryAuthMetrics();
      const policy = createPolicy({ maxAttempts: 2, metrics });

      await assert.rejects(() => policy.execute(flakyOperation(10)), ServiceUnavailableError);

      assert.equal(metrics.count('dependencyRetried', 'redis'), 2);
      assert.deepEqual(metrics.argsOf('dependencyFellBack'), [['redis']]);
    });

    test('un error de negocio no se reintenta ni cuenta como fallback', async () => {
      const metrics = new InMemoryAuthMetrics();
      const policy = createPolicy({ metrics });

      await assert.rejects(() => policy.execute(async () => {
        throw new UserAlreadyExistsError('ana');
      }), UserAlreadyExistsError);

      assert.equal(metrics.calls.length, 0);
    });

    test('el gauge lee el estado del circuito: closed y luego open', async () => {
      const metrics = new InMemoryAuthMetrics();
      const policy = createPolicy({ maxAttempts: 0, consecutiveFailures: 2, metrics });
      const readState = metrics.circuitReaders.get('redis');

      assert.equal(readState(), 'closed');
      for (let call = 0; call < 2; call += 1) {
        await assert.rejects(() => policy.execute(flakyOperation(1)));
      }
      assert.equal(readState(), 'open');
    });
  });
});
