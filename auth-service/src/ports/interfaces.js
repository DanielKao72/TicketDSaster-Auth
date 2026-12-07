/* eslint-disable no-unused-vars */
// Ports of the hexagon: the contracts the core depends on. Each one is an
// abstract class; adapters extend it and override every method. Calling a
// method an adapter did not override fails loudly instead of returning
// undefined. Parameters are unused here on purpose: they document the contract.

function notImplemented(port, method) {
  return new Error(`Not implemented: ${port}.${method}`);
}

/** Persistence port for User entities. Usernames are unique (PA-05). */
class UserRepository {
  /** @param {{ username: string, role: string }} data */
  async create(data) {
    throw notImplemented('UserRepository', 'create');
  }

  /** @param {string} id @returns {Promise<object | null>} */
  async findById(id) {
    throw notImplemented('UserRepository', 'findById');
  }

  /** @param {string} username @returns {Promise<object | null>} */
  async findByUsername(username) {
    throw notImplemented('UserRepository', 'findByUsername');
  }
}

/** Persistence port for Credential entities: one hashed credential per user (PA-06). */
class CredentialRepository {
  /** @param {{ userId: string, passwordHash: string }} data */
  async create(data) {
    throw notImplemented('CredentialRepository', 'create');
  }

  /** @param {string} userId @returns {Promise<object | null>} */
  async findByUserId(userId) {
    throw notImplemented('CredentialRepository', 'findByUserId');
  }
}

/** Persistence port for Invitation entities, keyed by their unique code (PA-01, PA-03). */
class InvitationRepository {
  /** Stores a new invitation or an existing one that changed (idempotent by code). */
  async save(invitation) {
    throw notImplemented('InvitationRepository', 'save');
  }

  /** @param {string} code @returns {Promise<boolean>} */
  async existsByCode(code) {
    throw notImplemented('InvitationRepository', 'existsByCode');
  }

  /** @param {string} code @returns {Promise<object | null>} */
  async findByCode(code) {
    throw notImplemented('InvitationRepository', 'findByCode');
  }
}

/** One-way password hashing (PA-06): the plaintext never leaves this port. */
class PasswordHasher {
  /** @param {string} plainPassword @returns {Promise<string>} */
  async hash(plainPassword) {
    throw notImplemented('PasswordHasher', 'hash');
  }

  /** @param {string} plainPassword @param {string} passwordHash @returns {Promise<boolean>} */
  async compare(plainPassword, passwordHash) {
    throw notImplemented('PasswordHasher', 'compare');
  }
}

/** Issues and verifies the JWT that downstream services validate (PA-08). */
class TokenService {
  /** @param {{ userId: string, role: string }} claims @returns {string} */
  generate(claims) {
    throw notImplemented('TokenService', 'generate');
  }

  /** @param {string} token @returns {{ sub: string, role: string, iat: number, exp: number }} */
  verify(token) {
    throw notImplemented('TokenService', 'verify');
  }
}

/** Source of candidate invitation codes; the store decides uniqueness (PA-01.2). */
class CodeGenerator {
  /** @returns {string} */
  generate() {
    throw notImplemented('CodeGenerator', 'generate');
  }
}

/** Time-bound validity of invitation codes: a code is only usable while active (PA-03). */
class InvitationExpirationStore {
  /** @param {string} code @param {number} ttlSeconds */
  async markActive(code, ttlSeconds) {
    throw notImplemented('InvitationExpirationStore', 'markActive');
  }

  /** @param {string} code @returns {Promise<boolean>} */
  async isActive(code) {
    throw notImplemented('InvitationExpirationStore', 'isActive');
  }

  /** @param {string} code */
  async revoke(code) {
    throw notImplemented('InvitationExpirationStore', 'revoke');
  }
}

/**
 * Runs several writes atomically. `work` receives repositories bound to the
 * same transaction and its result is returned once everything is committed.
 */
class UnitOfWork {
  /**
   * @template T
   * @param {(repositories: {
   *   userRepository: UserRepository,
   *   credentialRepository: CredentialRepository,
   *   invitationRepository: InvitationRepository,
   * }) => Promise<T>} work
   * @returns {Promise<T>}
   */
  async run(work) {
    throw notImplemented('UnitOfWork', 'run');
  }
}

/**
 * Business and resilience metrics (issue #25). Each method names an outcome
 * the service decides; adapters turn it into counters and histograms. Every
 * argument takes one of a fixed set of values (see AuthMetrics.VALUES): never
 * a username, user id, IP, token or invitation code.
 */
class AuthMetrics {
  static VALUES = Object.freeze({
    loginOutcome: ['success', 'invalid_credentials', 'unavailable', 'rate_limited'],
    registrationOutcome: [
      'success',
      'invitation_not_found',
      'invitation_used',
      'invitation_expired',
      'user_exists',
      'invalid_input',
      'unavailable',
    ],
    role: ['VENUE_OWNER', 'ORGANIZER', 'unknown'],
    tokenValidationOutcome: ['valid', 'invalid', 'expired'],
    rateLimitedRoute: ['/auth/login', '/invitations'],
    hashOperation: ['hash', 'compare'],
    dependency: ['postgres', 'redis'],
    circuitState: ['closed', 'half-open', 'open'],
  });

  /** @param {'success' | 'invalid_credentials' | 'unavailable' | 'rate_limited'} outcome */
  loginAttempted(outcome) {
    throw notImplemented('AuthMetrics', 'loginAttempted');
  }

  /**
   * @param {string} outcome one of AuthMetrics.VALUES.registrationOutcome
   * @param {'VENUE_OWNER' | 'ORGANIZER' | 'unknown'} role unknown until the invitation is read
   */
  registrationAttempted(outcome, role) {
    throw notImplemented('AuthMetrics', 'registrationAttempted');
  }

  /** @param {'VENUE_OWNER' | 'ORGANIZER'} role */
  invitationGenerated(role) {
    throw notImplemented('AuthMetrics', 'invitationGenerated');
  }

  /** @param {number} ageSeconds time between generating and consuming the code */
  invitationRedeemed(ageSeconds) {
    throw notImplemented('AuthMetrics', 'invitationRedeemed');
  }

  /** @param {'VENUE_OWNER' | 'ORGANIZER'} role */
  tokenIssued(role) {
    throw notImplemented('AuthMetrics', 'tokenIssued');
  }

  /** @param {'valid' | 'invalid' | 'expired'} outcome */
  tokenValidated(outcome) {
    throw notImplemented('AuthMetrics', 'tokenValidated');
  }

  /** @param {'/auth/login' | '/invitations'} route */
  rateLimited(route) {
    throw notImplemented('AuthMetrics', 'rateLimited');
  }

  staffGuardRejected() {
    throw notImplemented('AuthMetrics', 'staffGuardRejected');
  }

  /** @param {'hash' | 'compare'} operation @param {number} seconds */
  passwordHashed(operation, seconds) {
    throw notImplemented('AuthMetrics', 'passwordHashed');
  }

  /** @param {'postgres' | 'redis'} dependency */
  dependencyRetried(dependency) {
    throw notImplemented('AuthMetrics', 'dependencyRetried');
  }

  /** @param {'postgres' | 'redis'} dependency the fallback answered instead of the store */
  dependencyFellBack(dependency) {
    throw notImplemented('AuthMetrics', 'dependencyFellBack');
  }

  /**
   * Registers how to read a dependency's circuit state; the gauge calls it on
   * every collection.
   * @param {'postgres' | 'redis'} dependency
   * @param {() => 'closed' | 'half-open' | 'open'} readState
   */
  observeCircuitState(dependency, readState) {
    throw notImplemented('AuthMetrics', 'observeCircuitState');
  }
}

module.exports = {
  UserRepository,
  CredentialRepository,
  InvitationRepository,
  PasswordHasher,
  TokenService,
  CodeGenerator,
  InvitationExpirationStore,
  UnitOfWork,
  AuthMetrics,
};
