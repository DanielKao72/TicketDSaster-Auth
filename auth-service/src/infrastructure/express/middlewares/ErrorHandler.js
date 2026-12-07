const DomainError = require('../../../core/domain/errors/DomainError');
const ServiceUnavailableError = require('../../../core/use-cases/errors/ServiceUnavailableError');
const Logger = require('../../logging/Logger');
const Tracing = require('../../observability/Tracing');

// Centralized error handling (docs/contributing/code-standards.md): controllers
// forward with next(error) instead of mapping every failure inline.
class ErrorHandler {
  /** @param {{ logger?: import('pino').Logger }} [deps] */
  constructor({ logger = Logger.silent() } = {}) {
    this.logger = logger;
  }

  // Express recognizes an error handler by its four parameters, so `next`
  // stays in the signature even though it is not called.
  // eslint-disable-next-line no-unused-vars
  handle = (error, req, res, next) => {
    // Raised by express.json() when the body is not valid JSON: a client error.
    if (error.type === 'entity.parse.failed') {
      return res.status(400).json({ error: 'Malformed JSON body' });
    }

    // A store is down or its circuit is open (infrastructure/resilience).
    if (error instanceof ServiceUnavailableError) {
      (req.log ?? this.logger).warn({ dependency: error.dependency }, 'dependency unavailable, fallback served');
      res.set('Retry-After', String(error.retryAfterSeconds));
      return res.status(503).json({ error: 'Service temporarily unavailable' });
    }

    if (error instanceof DomainError) {
      return res.status(400).json({ error: error.message });
    }

    (req.log ?? this.logger).error({ err: error }, 'unexpected error');
    // Issue #23: the trace id lets a bug report point straight to the trace
    // in Tempo. Omitted when tracing is off.
    const traceId = Tracing.currentTraceId();
    return res.status(500).json({ error: 'Internal server error', ...(traceId && { traceId }) });
  };
}

module.exports = ErrorHandler;
