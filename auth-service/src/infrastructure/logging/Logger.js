const pino = require('pino');

// Structured logging (issue #22): one JSON object per line on stdout, which is
// all the platform needs (Alloy ships every container's stdout to Loki).
// The logger is built once in the composition root (src/index.js) and passed
// through constructors like any other collaborator; core/ never sees it.
class Logger {
  // Second line of defence: the request log never serializes headers or
  // bodies, but if one of these ever reaches a log call it is censored.
  static REDACT_PATHS = [
    'req.headers.authorization',
    'req.headers.cookie',
    'password',
    '*.password',
    'passwordHash',
    '*.passwordHash',
    'accessToken',
    '*.accessToken',
    'token',
    '*.token',
    'invitationCode',
    '*.invitationCode',
  ];

  /**
   * @param {object} options
   * @param {string} [options.level='info'] fatal, error, warn, info, debug, trace or silent
   * @param {string} [options.service='auth-service']
   * @param {string} [options.version]
   * @param {string} [options.env]
   * @param {import('pino').DestinationStream} [destination] stdout when omitted;
   *   tests pass an in-memory stream
   * @returns {import('pino').Logger}
   */
  static create({ level = 'info', service = 'auth-service', version, env } = {}, destination) {
    return pino(
      {
        level,
        base: { service, version, env },
        timestamp: pino.stdTimeFunctions.isoTime,
        redact: { paths: Logger.REDACT_PATHS, censor: '[REDACTED]' },
      },
      destination,
    );
  }

  // Default for App and the infrastructure classes, so tests stay quiet.
  static silent() {
    return pino({ level: 'silent' });
  }
}

module.exports = Logger;
