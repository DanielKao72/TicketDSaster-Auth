const { AuthMetrics } = require('../../ports/interfaces');

// AuthMetrics for tests (issue #25): keeps every call so a test can assert the
// outcome a branch recorded, e.g. count('registrationAttempted', 'invitation_expired', 'ORGANIZER').
class InMemoryAuthMetrics extends AuthMetrics {
  constructor() {
    super();
    /** @type {Array<[string, ...unknown[]]>} */
    this.calls = [];
    /** @type {Map<string, () => string>} */
    this.circuitReaders = new Map();
  }

  #record(method, ...args) {
    this.calls.push([method, ...args]);
  }

  /** Number of calls to `method` whose first arguments equal `args`. */
  count(method, ...args) {
    return this.calls.filter(([name, ...rest]) => name === method && args.every((arg, i) => rest[i] === arg)).length;
  }

  /** Arguments of every call to `method`, in order. */
  argsOf(method) {
    return this.calls.filter(([name]) => name === method).map(([, ...rest]) => rest);
  }

  loginAttempted(outcome) {
    this.#record('loginAttempted', outcome);
  }

  registrationAttempted(outcome, role) {
    this.#record('registrationAttempted', outcome, role);
  }

  invitationGenerated(role) {
    this.#record('invitationGenerated', role);
  }

  invitationRedeemed(ageSeconds) {
    this.#record('invitationRedeemed', ageSeconds);
  }

  tokenIssued(role) {
    this.#record('tokenIssued', role);
  }

  tokenValidated(outcome) {
    this.#record('tokenValidated', outcome);
  }

  rateLimited(route) {
    this.#record('rateLimited', route);
  }

  staffGuardRejected() {
    this.#record('staffGuardRejected');
  }

  passwordHashed(operation, seconds) {
    this.#record('passwordHashed', operation, seconds);
  }

  dependencyRetried(dependency) {
    this.#record('dependencyRetried', dependency);
  }

  dependencyFellBack(dependency) {
    this.#record('dependencyFellBack', dependency);
  }

  observeCircuitState(dependency, readState) {
    this.circuitReaders.set(dependency, readState);
  }
}

module.exports = InMemoryAuthMetrics;
