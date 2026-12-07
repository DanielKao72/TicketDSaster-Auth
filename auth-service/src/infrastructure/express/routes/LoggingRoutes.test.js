const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { Writable } = require('node:stream');

const App = require('../App');
const Logger = require('../../logging/Logger');
const { staff } = require('../../config/Env');
const InMemoryUserRepository = require('../../../adapters/repositories/InMemoryUserRepository');
const InMemoryInvitationExpirationStore = require('../../../adapters/repositories/InMemoryInvitationExpirationStore');

// Issue #22: the request log is structured (one JSON line per request) and
// never contains a credential, a token, an invitation code or the username,
// whatever endpoint is called. The logger writes to an in-memory stream.
class MemoryStream extends Writable {
  constructor() {
    super();
    this.chunks = [];
  }

  _write(chunk, encoding, callback) {
    this.chunks.push(chunk.toString());
    callback();
  }

  get text() {
    return this.chunks.join('');
  }

  get lines() {
    return this.text.split('\n').filter(Boolean).map((line) => JSON.parse(line));
  }
}

async function startApp(dependencies) {
  const server = http.createServer(new App(dependencies).build());
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, baseUrl: `http://127.0.0.1:${server.address().port}` };
}

// pino-http writes the line on the response's 'finish' event, which can land
// just after the client got the body.
function flush() {
  return new Promise((resolve) => setImmediate(resolve));
}

describe('Issue #22: request log', () => {
  const output = new MemoryStream();
  const username = `logcheck${Date.now()}`;
  const password = 'logSecret123';
  const staffAuthorization = `Basic ${Buffer.from(`${staff.username}:${staff.password}`).toString('base64')}`;
  let server;
  let baseUrl;
  let invitationCode;
  let accessToken;

  async function post(path, body, headers = {}) {
    const response = await fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json(), headers: response.headers };
  }

  before(async () => {
    ({ server, baseUrl } = await startApp({ logger: Logger.create({ level: 'debug' }, output) }));

    const invitation = await post('/invitations', { role: 'ORGANIZER' }, { Authorization: staffAuthorization });
    assert.equal(invitation.status, 201);
    invitationCode = invitation.body.code;

    assert.equal((await post('/auth/register', { username, password, invitationCode })).status, 201);

    const login = await post('/auth/login', { username, password });
    assert.equal(login.status, 200);
    accessToken = login.body.accessToken;

    assert.equal((await post('/auth/validate', { token: accessToken })).status, 200);
    assert.equal((await post('/auth/login', { username, password: 'wrongPass999' })).status, 401);
    assert.equal((await fetch(`${baseUrl}/health`)).status, 200);
    assert.equal((await fetch(`${baseUrl}/no-existe-${Date.now()}`)).status, 404);
    await flush();
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  test('cada linea es JSON con los campos base del servicio', () => {
    for (const line of output.lines) {
      assert.equal(line.service, 'auth-service');
      assert.equal(typeof line.time, 'string');
      assert.equal(typeof line.msg, 'string');
    }
  });

  test('no aparecen la contrasena, el token, el codigo, la credencial de staff ni el username', () => {
    const text = output.text;
    for (const secret of [
      password,
      'wrongPass999',
      accessToken,
      invitationCode,
      staffAuthorization,
      staff.password,
      username,
    ]) {
      assert.equal(text.includes(secret), false, `the log contains a secret: ${secret.slice(0, 6)}...`);
    }
  });

  test('una linea por peticion con metodo, ruta plantilla, estado y duracion; nada de /health', () => {
    const requests = output.lines.filter((line) => line.res);
    const summary = requests.map((line) => `${line.req.method} ${line.route} ${line.res.statusCode}`);

    assert.deepEqual(summary, [
      'POST /invitations 201',
      'POST /auth/register 201',
      'POST /auth/login 200',
      'POST /auth/validate 200',
      'POST /auth/login 401',
      'GET unmatched 404',
    ]);
    for (const line of requests) {
      assert.equal(typeof line.responseTime, 'number');
      assert.equal(typeof line.req.id, 'string');
      // Only the id and the method: no headers, URL, body or client IP.
      assert.deepEqual(Object.keys(line.req).sort(), ['id', 'method']);
    }
  });

  test('el nivel depende del estado: 2xx info, 4xx warn', () => {
    const levels = output.lines.filter((line) => line.res).map((line) => line.level);
    // pino levels: 30 info, 40 warn.
    assert.deepEqual(levels, [30, 30, 30, 30, 40, 40]);
  });

  test('reutiliza un X-Request-Id valido y reemplaza uno con caracteres extranos', async () => {
    const valid = await fetch(`${baseUrl}/no-existe`, { headers: { 'X-Request-Id': 'abc-123' } });
    const forged = await fetch(`${baseUrl}/no-existe`, { headers: { 'X-Request-Id': 'a b {"level":60}' } });

    assert.equal(valid.headers.get('x-request-id'), 'abc-123');
    assert.notEqual(forged.headers.get('x-request-id'), 'a b {"level":60}');
  });
});

describe('Issue #22: errores inesperados', () => {
  test('un 500 se registra a nivel error con la traza, sin datos de la peticion', async () => {
    const output = new MemoryStream();
    const userRepository = new InMemoryUserRepository();
    userRepository.findByUsername = async () => {
      throw new Error('boom');
    };
    const { server, baseUrl } = await startApp({
      userRepository,
      logger: Logger.create({ level: 'debug' }, output),
    });

    try {
      const response = await fetch(`${baseUrl}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'someone500', password: 'secretPass500' }),
      });
      assert.equal(response.status, 500);
      await flush();
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }

    const unexpected = output.lines.find((line) => line.msg === 'unexpected error');
    assert.equal(unexpected.level, 50);
    assert.equal(unexpected.err.message, 'boom');
    assert.match(unexpected.err.stack, /boom/);
    // Logged through req.log, so it carries the request id of its request line.
    assert.equal(typeof unexpected.req.id, 'string');

    const request = output.lines.find((line) => line.res);
    assert.equal(request.level, 50);
    assert.equal(request.route, '/auth/login');
    assert.equal(request.res.statusCode, 500);
    assert.equal(request.req.id, unexpected.req.id);
    assert.equal(request.err, undefined);

    assert.equal(output.text.includes('secretPass500'), false);
    assert.equal(output.text.includes('someone500'), false);
  });
});

describe('Issue #22: rate limit', () => {
  test('un 429 deja un aviso con la ruta plantilla y sin la IP del cliente', async () => {
    const output = new MemoryStream();
    const { server, baseUrl } = await startApp({
      rateLimit: { windowMs: 60_000, maxFailedAttempts: 1 },
      logger: Logger.create({ level: 'debug' }, output),
    });

    try {
      const login = () =>
        fetch(`${baseUrl}/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: 'nobody429', password: 'wrongPass429' }),
        });
      assert.equal((await login()).status, 401);
      assert.equal((await login()).status, 429);
      await flush();
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }

    const warning = output.lines.find((line) => line.msg === 'rate limit reached');
    assert.equal(warning.level, 40);
    assert.equal(warning.route, '/auth/login');
    assert.equal(output.text.includes('127.0.0.1'), false);
  });
});

describe('Issue #22: dependencia caida', () => {
  test('un 503 de POST /invitations conserva la ruta plantilla y avisa de la dependencia', async () => {
    const ServiceUnavailableError = require('../../../core/use-cases/errors/ServiceUnavailableError');
    const output = new MemoryStream();
    const invitationExpirationStore = new InMemoryInvitationExpirationStore();
    invitationExpirationStore.markActive = async () => {
      throw new ServiceUnavailableError({ dependency: 'redis', retryAfterSeconds: 10 });
    };
    const { server, baseUrl } = await startApp({
      invitationExpirationStore,
      logger: Logger.create({ level: 'debug' }, output),
    });
    const authorization = `Basic ${Buffer.from(`${staff.username}:${staff.password}`).toString('base64')}`;

    try {
      const response = await fetch(`${baseUrl}/invitations`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: authorization },
        body: JSON.stringify({ role: 'ORGANIZER' }),
      });
      assert.equal(response.status, 503);
      await flush();
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }

    const warning = output.lines.find((line) => line.msg === 'dependency unavailable, fallback served');
    assert.equal(warning.level, 40);
    assert.equal(warning.dependency, 'redis');

    const request = output.lines.find((line) => line.res);
    assert.equal(request.level, 50);
    assert.equal(request.route, '/invitations');
    assert.equal(request.err, undefined);
  });
});
