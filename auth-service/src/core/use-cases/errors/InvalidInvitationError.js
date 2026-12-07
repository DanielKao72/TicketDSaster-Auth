// PA-03: the invitation code does not exist or was already consumed.
// `reason` says which, for the registration metrics (issue #25).
class InvalidInvitationError extends Error {
  static REASONS = Object.freeze({ NOT_FOUND: 'not_found', USED: 'used', EXPIRED: 'expired' });

  /**
   * @param {string} [message]
   * @param {{ reason?: 'not_found' | 'used' | 'expired' }} [details]
   */
  constructor(message = 'Invalid or already consumed invitation code', { reason } = {}) {
    super(message);
    this.name = 'InvalidInvitationError';
    this.reason = reason;
  }
}

module.exports = InvalidInvitationError;
