const { AuthMetrics } = require('../../ports/interfaces');

// Default AuthMetrics (issue #25): records nothing. App, the use cases and the
// infrastructure classes use it unless they are given another adapter, so the
// tests stay isolated and the core never needs a metrics backend.
class NoopAuthMetrics extends AuthMetrics {
  loginAttempted() {}

  registrationAttempted() {}

  invitationGenerated() {}

  invitationRedeemed() {}

  tokenIssued() {}

  tokenValidated() {}

  rateLimited() {}

  staffGuardRejected() {}

  passwordHashed() {}

  dependencyRetried() {}

  dependencyFellBack() {}

  observeCircuitState() {}
}

module.exports = NoopAuthMetrics;
