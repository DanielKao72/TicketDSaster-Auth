const bcrypt = require('bcrypt');

const { PasswordHasher } = require('../../ports/interfaces');
const Tracing = require('../../infrastructure/observability/Tracing');
const NoopAuthMetrics = require('./NoopAuthMetrics');

// Wraps bcrypt so the rest of the app never touches the library directly.
// PA-06: passwords are never stored in readable form — only this hash leaves this class.
// Issue #23: each call gets its own span, since bcrypt is the most expensive
// step of login and register. Only the cost factor is recorded, never the
// password or the hash.
// Issue #25: the duration of each call is also recorded, to tune the cost
// factor against login latency.
class BcryptPasswordHasher extends PasswordHasher {
  static SALT_ROUNDS = 10;

  /** @param {{ metrics?: import('../../ports/interfaces').AuthMetrics }} [deps] */
  constructor({ metrics = new NoopAuthMetrics() } = {}) {
    super();
    this.metrics = metrics;
  }

  async hash(plainPassword) {
    return Tracing.inSpan('bcrypt.hash', { 'bcrypt.rounds': BcryptPasswordHasher.SALT_ROUNDS }, () =>
      this.#timed('hash', () => bcrypt.hash(plainPassword, BcryptPasswordHasher.SALT_ROUNDS)),
    );
  }

  async compare(plainPassword, passwordHash) {
    return Tracing.inSpan('bcrypt.compare', {}, () => this.#timed('compare', () => bcrypt.compare(plainPassword, passwordHash)));
  }

  async #timed(operation, work) {
    const start = performance.now();
    try {
      return await work();
    } finally {
      this.metrics.passwordHashed(operation, (performance.now() - start) / 1000);
    }
  }
}

module.exports = BcryptPasswordHasher;
