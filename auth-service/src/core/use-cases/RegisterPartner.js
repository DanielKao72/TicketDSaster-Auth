const PasswordPolicy = require('../domain/PasswordPolicy');
const UsernamePolicy = require('../domain/UsernamePolicy');
const UserAlreadyExistsError = require('./errors/UserAlreadyExistsError');
const InvalidInvitationError = require('./errors/InvalidInvitationError');
const ExpiredInvitationError = require('./errors/ExpiredInvitationError');
const ServiceUnavailableError = require('./errors/ServiceUnavailableError');
const DomainError = require('../domain/errors/DomainError');

// Issue #25: registration outcome per error, for the PA-03 funnel. The checks
// run in order: the first match wins (ExpiredInvitationError is also an
// InvalidInvitationError).
const OUTCOMES = [
  [DomainError, () => 'invalid_input'],
  [UserAlreadyExistsError, () => 'user_exists'],
  [ExpiredInvitationError, () => 'invitation_expired'],
  [
    InvalidInvitationError,
    (error) => (error.reason === InvalidInvitationError.REASONS.USED ? 'invitation_used' : 'invitation_not_found'),
  ],
  [ServiceUnavailableError, () => 'unavailable'],
];

class RegisterPartner {
  /**
   * @param {object} deps
   * @param {import('../../ports/interfaces').UserRepository} deps.userRepository
   * @param {import('../../ports/interfaces').CredentialRepository} deps.credentialRepository
   * @param {import('../../ports/interfaces').InvitationRepository} deps.invitationRepository
   * @param {import('../../ports/interfaces').PasswordHasher} deps.passwordHasher
   * @param {import('../../ports/interfaces').InvitationExpirationStore} deps.invitationExpirationStore
   * @param {import('../../ports/interfaces').UnitOfWork} deps.unitOfWork
   * @param {import('../../ports/interfaces').AuthMetrics} deps.metrics
   */
  constructor({
    userRepository,
    credentialRepository,
    invitationRepository,
    passwordHasher,
    invitationExpirationStore,
    unitOfWork,
    metrics,
  }) {
    this.userRepository = userRepository;
    this.credentialRepository = credentialRepository;
    this.invitationRepository = invitationRepository;
    this.passwordHasher = passwordHasher;
    this.invitationExpirationStore = invitationExpirationStore;
    this.unitOfWork = unitOfWork;
    this.metrics = metrics;
  }

  // Issue #25: every attempt is counted once, by outcome and by the role of
  // its invitation (`unknown` when it fails before the invitation is read).
  // Errors raised by the stores themselves count too: the unique index
  // (user_exists) and a code consumed by a concurrent registration (invitation_used).
  async execute(input) {
    const attempt = { role: 'unknown' };
    try {
      const user = await this.#register(input, attempt);
      this.metrics.registrationAttempted('success', attempt.role);
      return user;
    } catch (error) {
      const outcome = OUTCOMES.find(([ErrorClass]) => error instanceof ErrorClass);
      if (outcome) {
        this.metrics.registrationAttempted(outcome[1](error), attempt.role);
      }
      throw error;
    }
  }

  async #register({ username: rawUsername, password, invitationCode }, attempt) {
    // PA-02 / PA-06: rejected before touching any store
    const username = UsernamePolicy.normalize(rawUsername);
    UsernamePolicy.validate(username);
    PasswordPolicy.validate(password);

    // PA-05-T1: the lookup is case-insensitive, so 'Venue1' blocks 'venue1'.
    const existingUser = await this.userRepository.findByUsername(username);
    if (existingUser) {
      throw new UserAlreadyExistsError(username);
    }

    // PA-03-T1: a consumed code is rejected before its time window is checked.
    const invitation = await this.invitationRepository.findByCode(invitationCode);
    if (!invitation) {
      throw new InvalidInvitationError('Invitation code not found', { reason: InvalidInvitationError.REASONS.NOT_FOUND });
    }
    attempt.role = invitation.role;
    if (invitation.used) {
      throw new InvalidInvitationError('Invitation code has already been used', {
        reason: InvalidInvitationError.REASONS.USED,
      });
    }
    if (!(await this.invitationExpirationStore.isActive(invitationCode))) {
      throw new ExpiredInvitationError();
    }

    // PA-04-T1
    const assignedRole = invitation.role;

    // Hash before opening the transaction: hashing is slow and needs no store.
    const passwordHash = await this.passwordHasher.hash(password);

    // PA-02-T1 + PA-03-T1: the user, its credential and the consumed code are
    // committed together, so the code is only marked used if registration
    // fully succeeds and no user is left without a credential.
    const user = await this.unitOfWork.run(async ({ userRepository, credentialRepository, invitationRepository }) => {
      const createdUser = await userRepository.create({ username, role: assignedRole });
      await credentialRepository.create({ userId: createdUser.id, passwordHash });

      invitation.markUsed();
      await invitationRepository.save(invitation);

      return createdUser;
    });

    // The used flag already blocks reuse; this only frees the expiration entry,
    // so a failure here must not turn a committed registration into an error.
    await this.invitationExpirationStore.revoke(invitationCode).catch(() => {});

    // Issue #25: how long partners take to use their code (TTL tuning).
    this.metrics.invitationRedeemed((invitation.usedAt - invitation.createdAt) / 1000);

    return user;
  }
}

module.exports = RegisterPartner;
