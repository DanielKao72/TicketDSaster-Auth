const bcrypt = require('bcrypt');

const { PasswordHasher } = require('../../ports/interfaces');
const Tracing = require('../../infrastructure/observability/Tracing');

// Wraps bcrypt so the rest of the app never touches the library directly.
// PA-06: passwords are never stored in readable form — only this hash leaves this class.
// Issue #23: each call gets its own span, since bcrypt is the most expensive
// step of login and register. Only the cost factor is recorded, never the
// password or the hash.
class BcryptPasswordHasher extends PasswordHasher {
  static SALT_ROUNDS = 10;

  async hash(plainPassword) {
    return Tracing.inSpan('bcrypt.hash', { 'bcrypt.rounds': BcryptPasswordHasher.SALT_ROUNDS }, () =>
      bcrypt.hash(plainPassword, BcryptPasswordHasher.SALT_ROUNDS),
    );
  }

  async compare(plainPassword, passwordHash) {
    return Tracing.inSpan('bcrypt.compare', {}, () => bcrypt.compare(plainPassword, passwordHash));
  }
}

module.exports = BcryptPasswordHasher;
