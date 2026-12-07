const {
  timeout,
  TimeoutStrategy,
  retry,
  ExponentialBackoff,
  circuitBreaker,
  ConsecutiveBreaker,
  CircuitState,
  fallback,
  handleWhen,
  wrap,
} = require('cockatiel');

const DomainError = require('../../core/domain/errors/DomainError');
const InvalidCredentialsError = require('../../core/use-cases/errors/InvalidCredentialsError');
const InvalidInvitationError = require('../../core/use-cases/errors/InvalidInvitationError');
const UserAlreadyExistsError = require('../../core/use-cases/errors/UserAlreadyExistsError');
const ServiceUnavailableError = require('../../core/use-cases/errors/ServiceUnavailableError');
const Logger = require('../logging/Logger');
const Tracing = require('../observability/Tracing');
const NoopAuthMetrics = require('../../adapters/services/NoopAuthMetrics');

// Business outcomes are answers, not failures of the store: they are never
// retried, never count towards opening the circuit and reach the caller as is.
const BUSINESS_ERRORS = [
  DomainError,
  InvalidCredentialsError,
  InvalidInvitationError,
  UserAlreadyExistsError,
  ServiceUnavailableError,
];

function isBusinessError(error) {
  return BUSINESS_ERRORS.some((ErrorClass) => error instanceof ErrorClass);
}

const STATE_NAMES = {
  [CircuitState.Closed]: 'closed',
  [CircuitState.Open]: 'open',
  [CircuitState.HalfOpen]: 'half-open',
  [CircuitState.Isolated]: 'open',
};

// Resilience for one store (Postgres or Redis), built on cockatiel. Every call
// runs as Fallback(CircuitBreaker(Budget(Retry(Timeout(call))))):
// - Timeout: each attempt is abandoned after `timeoutMs`.
// - Budget: the whole call, retries included, is abandoned after `budgetMs`
//   (when set). Skipped together with Timeout for `{ timeout: false }`.
// - Retry: failed attempts are retried `retry.maxAttempts` times with
//   exponential backoff and jitter. Only for idempotent operations.
// - CircuitBreaker: after `breaker.consecutiveFailures` failed calls the
//   circuit opens and calls fail at once, without touching the store, until
//   `breaker.halfOpenAfterMs` passes and a trial call is let through. One
//   breaker per store, shared by all of its operations.
// - Fallback: what the caller gets once the call failed. By default a
//   ServiceUnavailableError (503, fail closed); operations can override it.
// Issue #23: each call runs in a `<store> call` span (attributes `dependency`,
// `circuit.state`) that records retries, timeouts, the circuit opening and the
// fallback as events, so a slow 503 explains itself in the trace. The span is
// marked as failed only when the store failed, never for business errors.
// Issue #25: retries and fallbacks are also counted per store, and the circuit
// state is exposed as a gauge (the same value /health reports).
class ResiliencePolicy {
  /**
   * @param {object} options
   * @param {string} options.name store name, used in logs, errors and /health
   * @param {number} options.timeoutMs
   * @param {{ maxAttempts: number, initialDelayMs: number, maxDelayMs: number }} options.retry
   * @param {{ consecutiveFailures: number, halfOpenAfterMs: number }} options.breaker
   * @param {{ warn: Function }} [options.logger]
   * @param {import('../../ports/interfaces').AuthMetrics} [options.metrics]
   */
  constructor({
    name,
    timeoutMs,
    budgetMs,
    retry: retryOptions,
    breaker: breakerOptions,
    logger = Logger.silent(),
    metrics = new NoopAuthMetrics(),
  }) {
    this.name = name;
    this.metrics = metrics;
    this.retryAfterSeconds = Math.ceil(breakerOptions.halfOpenAfterMs / 1000);
    this.handler = handleWhen((error) => !isBusinessError(error));

    this.timeoutPolicy = timeout(timeoutMs, TimeoutStrategy.Aggressive);
    // Optional: caps the whole call, retries and backoff included, so a store
    // that hangs answers 503 within budgetMs instead of after every attempt.
    this.budgetPolicy = budgetMs ? timeout(budgetMs, TimeoutStrategy.Aggressive) : null;
    this.retryPolicy = retry(this.handler, {
      maxAttempts: retryOptions.maxAttempts,
      backoff: new ExponentialBackoff({
        initialDelay: retryOptions.initialDelayMs,
        maxDelay: retryOptions.maxDelayMs,
      }),
    });
    this.circuitBreakerPolicy = circuitBreaker(this.handler, {
      halfOpenAfter: breakerOptions.halfOpenAfterMs,
      breaker: new ConsecutiveBreaker(breakerOptions.consecutiveFailures),
    });

    this.circuitBreakerPolicy.onBreak(() => logger.warn({ dependency: name, circuit: 'open' }, `${name} circuit open`));
    this.circuitBreakerPolicy.onHalfOpen(() =>
      logger.warn({ dependency: name, circuit: 'half-open' }, `${name} circuit half-open`),
    );
    this.circuitBreakerPolicy.onReset(() => logger.warn({ dependency: name, circuit: 'closed' }, `${name} circuit closed`));

    // cockatiel emits these synchronously inside the call, so the active span
    // is the one execute() opened for that call.
    this.retryPolicy.onRetry((reason) => {
      metrics.dependencyRetried(name);
      Tracing.addEvent('retry', {
        'retry.attempt': reason.attempt,
        'retry.delay_ms': reason.delay,
        ...('error' in reason && { 'error.type': reason.error?.name }),
      });
    });
    this.timeoutPolicy.onTimeout(() => Tracing.addEvent('timeout', { 'timeout.ms': timeoutMs }));
    this.budgetPolicy?.onTimeout(() => Tracing.addEvent('budget_exceeded', { 'budget.ms': budgetMs }));
    this.circuitBreakerPolicy.onBreak(() => Tracing.addEvent('circuit_open'));

    metrics.observeCircuitState(name, () => this.state);
  }

  /**
   * @template T
   * @param {() => Promise<T>} operation
   * @param {object} [options]
   * @param {boolean} [options.idempotent=true] false skips the retry, for writes
   *   that must not run twice
   * @param {boolean} [options.timeout=true] false skips the cockatiel timeout,
   *   for work that must not be abandoned halfway (a transaction relies on the
   *   driver's own query timeout instead)
   * @param {() => T} [options.fallback] result once the call failed; throws a
   *   ServiceUnavailableError when omitted
   * @returns {Promise<T>}
   */
  execute(operation, { idempotent = true, timeout: withTimeout = true, fallback: onFailure } = {}) {
    const attributes = { dependency: this.name, 'resilience.idempotent': idempotent, 'circuit.state': this.state };

    return Tracing.inSpan(
      `${this.name} call`,
      attributes,
      (span) => {
        const serveFallback = () => {
          span.addEvent('fallback', { 'circuit.state': this.state });
          this.metrics.dependencyFellBack(this.name);
          Tracing.markFailed(span, `${this.name} unavailable`);
          return onFailure ? onFailure() : this.unavailable();
        };

        const policies = [fallback(this.handler, serveFallback), this.circuitBreakerPolicy];
        if (withTimeout && this.budgetPolicy) {
          policies.push(this.budgetPolicy);
        }
        if (idempotent) {
          policies.push(this.retryPolicy);
        }
        if (withTimeout) {
          policies.push(this.timeoutPolicy);
        }

        return wrap(...policies).execute(() => operation());
      },
      { isError: (error) => !isBusinessError(error) },
    );
  }

  unavailable() {
    throw new ServiceUnavailableError({ dependency: this.name, retryAfterSeconds: this.retryAfterSeconds });
  }

  /** @returns {'closed' | 'open' | 'half-open'} */
  get state() {
    return STATE_NAMES[this.circuitBreakerPolicy.state];
  }
}

module.exports = ResiliencePolicy;
