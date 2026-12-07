const UserAlreadyExistsError = require('../../core/use-cases/errors/UserAlreadyExistsError');
const InvalidInvitationError = require('../../core/use-cases/errors/InvalidInvitationError');
const NoopAuthMetrics = require('../services/NoopAuthMetrics');

// POST /auth/register (PA-02..PA-06): translates HTTP in and out of RegisterPartner.
class RegisterController {
  /**
   * @param {object} deps
   * @param {import('../../core/use-cases/RegisterPartner')} deps.registerPartner
   * @param {import('../../ports/interfaces').AuthMetrics} [deps.metrics]
   */
  constructor({ registerPartner, metrics = new NoopAuthMetrics() }) {
    this.registerPartner = registerPartner;
    this.metrics = metrics;
  }

  handle = async (req, res, next) => {
    const { username, password, invitationCode } = req.body;

    // Issue #25: rejected before the use case runs, but still part of the
    // registration funnel.
    if (!username || !password || !invitationCode) {
      this.metrics.registrationAttempted('invalid_input', 'unknown');
      return res.status(400).json({ error: 'username, password and invitationCode are required' });
    }
    if ([username, password, invitationCode].some((field) => typeof field !== 'string')) {
      this.metrics.registrationAttempted('invalid_input', 'unknown');
      return res.status(400).json({ error: 'username, password and invitationCode must be strings' });
    }

    try {
      const user = await this.registerPartner.execute({ username, password, invitationCode });
      return res.status(201).json({ id: user.id, username: user.username, role: user.role });
    } catch (err) {
      if (err instanceof UserAlreadyExistsError) {
        return res.status(409).json({ error: err.message });
      }
      if (err instanceof InvalidInvitationError) {
        return res.status(400).json({ error: err.message });
      }
      return next(err);
    }
  };
}

module.exports = RegisterController;
