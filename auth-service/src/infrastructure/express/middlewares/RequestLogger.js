const { randomUUID } = require('node:crypto');
const pinoHttp = require('pino-http');

// One log line per request, written when the response finishes (issue #22).
// Only the request id, method, route template, status and duration are
// logged: headers, bodies, query strings and the client IP never are, so no
// credential, token or invitation code can leak through this line. Traefik's
// access log already records the client IP.
class RequestLogger {
  static HEALTH_PATH = '/health';
  static REQUEST_ID = /^[\w.-]{1,128}$/;

  /** @param {{ logger: import('pino').Logger }} deps */
  constructor({ logger }) {
    this.handle = pinoHttp({
      logger,
      // Reuses a well-formed X-Request-Id from the caller; anything else is
      // replaced, so a client cannot write arbitrary text into the logs.
      genReqId: (req, res) => {
        const incoming = req.headers['x-request-id'];
        const id = typeof incoming === 'string' && RequestLogger.REQUEST_ID.test(incoming) ? incoming : randomUUID();
        res.setHeader('X-Request-Id', id);
        return id;
      },
      // The Docker healthcheck calls it every 30 s.
      autoLogging: { ignore: (req) => req.url === RequestLogger.HEALTH_PATH },
      serializers: {
        req: (req) => ({ id: req.id, method: req.method }),
        res: (res) => ({ statusCode: res.statusCode }),
      },
      customLogLevel: (req, res, error) => {
        if (error || res.statusCode >= 500) {
          return 'error';
        }
        return res.statusCode >= 400 ? 'warn' : 'info';
      },
      customSuccessObject: (req, res, value) => ({ ...value, route: RequestLogger.routeOf(req) }),
      // pino-http attaches a synthetic "failed with status code 5xx" error to
      // every 5xx line. It is dropped: ErrorHandler already logs the real error
      // (with its stack) on its own line, under the same request id.
      // eslint-disable-next-line no-unused-vars
      customErrorObject: (req, res, error, { err, ...value }) => ({ ...value, route: RequestLogger.routeOf(req) }),
      customSuccessMessage: (req, res) => `${req.method} ${RequestLogger.routeOf(req)} ${res.statusCode}`,
      customErrorMessage: (req, res) => `${req.method} ${RequestLogger.routeOf(req)} ${res.statusCode}`,
    });
  }

  // The Express route template (`/auth/login`), never the raw URL, so unknown
  // paths (404) do not turn every URL into a distinct value.
  static routeOf(req) {
    if (!req.route) {
      return 'unmatched';
    }
    const route = `${req.baseUrl || ''}${req.route.path}`.replace(/\/+$/, '');
    return route || '/';
  }
}

module.exports = RequestLogger;
