const { test, describe } = require('node:test');
const assert = require('node:assert/strict');

const {
  MeterProvider,
  MetricReader,
  AggregationTemporality,
} = require('@opentelemetry/sdk-metrics');

const OpenTelemetryAuthMetrics = require('./OpenTelemetryAuthMetrics');

// Collects on demand, without an exporter or a timer.
class TestReader extends MetricReader {
  constructor() {
    super({ aggregationTemporalitySelector: () => AggregationTemporality.CUMULATIVE });
  }

  async onForceFlush() {}

  async onShutdown() {}
}

function setup() {
  const reader = new TestReader();
  const meterProvider = new MeterProvider({ readers: [reader] });
  const metrics = new OpenTelemetryAuthMetrics({ meterProvider });

  async function collect() {
    const { resourceMetrics } = await reader.collect();
    const all = resourceMetrics.scopeMetrics.flatMap((scope) => scope.metrics);
    return Object.fromEntries(all.map((metric) => [metric.descriptor.name, metric]));
  }

  return { metrics, collect };
}

function points(metric) {
  return metric.dataPoints.map(({ attributes, value }) => ({ attributes, value }));
}

describe('OpenTelemetryAuthMetrics', () => {
  test('cuenta los resultados con sus etiquetas', async () => {
    const { metrics, collect } = setup();

    metrics.loginAttempted('success');
    metrics.loginAttempted('success');
    metrics.loginAttempted('invalid_credentials');
    metrics.registrationAttempted('invitation_expired', 'ORGANIZER');
    metrics.invitationGenerated('VENUE_OWNER');
    metrics.tokenIssued('ORGANIZER');
    metrics.tokenValidated('expired');
    metrics.rateLimited('/auth/login');
    metrics.staffGuardRejected();
    metrics.dependencyRetried('redis');
    metrics.dependencyFellBack('postgres');

    const collected = await collect();

    assert.deepEqual(points(collected['auth.login.attempts']), [
      { attributes: { outcome: 'success' }, value: 2 },
      { attributes: { outcome: 'invalid_credentials' }, value: 1 },
    ]);
    assert.deepEqual(points(collected['auth.registrations']), [
      { attributes: { outcome: 'invitation_expired', role: 'ORGANIZER' }, value: 1 },
    ]);
    assert.deepEqual(points(collected['auth.invitations.generated']), [{ attributes: { role: 'VENUE_OWNER' }, value: 1 }]);
    assert.deepEqual(points(collected['auth.tokens.issued']), [{ attributes: { role: 'ORGANIZER' }, value: 1 }]);
    assert.deepEqual(points(collected['auth.token.validations']), [{ attributes: { outcome: 'expired' }, value: 1 }]);
    assert.deepEqual(points(collected['auth.rate_limited']), [{ attributes: { route: '/auth/login' }, value: 1 }]);
    assert.deepEqual(points(collected['auth.staff_guard.rejections']), [{ attributes: {}, value: 1 }]);
    assert.deepEqual(points(collected['auth.dependency.retries']), [{ attributes: { dependency: 'redis' }, value: 1 }]);
    assert.deepEqual(points(collected['auth.dependency.fallbacks']), [{ attributes: { dependency: 'postgres' }, value: 1 }]);
  });

  test('un valor fuera de la lista se registra como other (cardinalidad acotada)', async () => {
    const { metrics, collect } = setup();

    metrics.loginAttempted('alice@example.com');
    metrics.registrationAttempted('success', 'ADMIN');
    metrics.rateLimited('/auth/login?user=alice');

    const collected = await collect();

    assert.deepEqual(points(collected['auth.login.attempts']), [{ attributes: { outcome: 'other' }, value: 1 }]);
    assert.deepEqual(points(collected['auth.registrations']), [{ attributes: { outcome: 'success', role: 'other' }, value: 1 }]);
    assert.deepEqual(points(collected['auth.rate_limited']), [{ attributes: { route: 'other' }, value: 1 }]);
  });

  test('histogramas en segundos con los buckets acordados', async () => {
    const { metrics, collect } = setup();

    metrics.invitationRedeemed(42);
    metrics.invitationRedeemed(Number.NaN);
    metrics.passwordHashed('compare', 0.06);

    const collected = await collect();
    const age = collected['auth.invitation.redemption.age'];
    const hash = collected['auth.password_hash.duration'];

    assert.equal(age.descriptor.unit, 's');
    assert.deepEqual(age.dataPoints[0].value.buckets.boundaries, OpenTelemetryAuthMetrics.REDEMPTION_AGE_BUCKETS);
    assert.equal(age.dataPoints[0].value.count, 1, 'un valor no finito se descarta');
    assert.equal(age.dataPoints[0].value.sum, 42);
    assert.equal(hash.descriptor.unit, 's');
    assert.deepEqual(hash.dataPoints[0].attributes, { operation: 'compare' });
  });

  test('el gauge del circuito lee el estado en cada recolección', async () => {
    const { metrics, collect } = setup();
    let redisState = 'closed';
    metrics.observeCircuitState('redis', () => redisState);
    metrics.observeCircuitState('postgres', () => 'half-open');

    assert.deepEqual(points((await collect())['auth.dependency.circuit_state']), [
      { attributes: { dependency: 'redis' }, value: 0 },
      { attributes: { dependency: 'postgres' }, value: 1 },
    ]);

    redisState = 'open';
    const [redis] = points((await collect())['auth.dependency.circuit_state']);
    assert.deepEqual(redis, { attributes: { dependency: 'redis' }, value: 2 });
  });

  test('sin SDK registrado no falla (API no-op)', () => {
    const metrics = new OpenTelemetryAuthMetrics();
    metrics.loginAttempted('success');
    metrics.passwordHashed('hash', 0.05);
  });
});
