const { test, describe, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const jwt = require('jsonwebtoken');

const App = require('../App');
const InMemoryAuthMetrics = require('../../../adapters/services/InMemoryAuthMetrics');
const config = require('../../config/Env');

const STAFF = { username: 'test-staff', password: 'test-staff-password' };
const RATE_LIMIT = { windowMs: 60_000, maxFailedAttempts: 2 };

function basicAuth(username, password) {
  return `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;
}

// Issue #25: the business outcomes each route records through the AuthMetrics
// port. The adapters are covered by their own tests; this checks the wiring in App.
describe('Métricas de negocio por ruta', () => {
  let server;
  let baseUrl;
  let metrics;

  beforeEach(async () => {
    metrics = new InMemoryAuthMetrics();
    server = http.createServer(new App({ staffCredentials: STAFF, rateLimit: RATE_LIMIT, metrics }).build());
    await new Promise((resolve) => server.listen(0, resolve));
    baseUrl = `http://localhost:${server.address().port}`;
  });

  afterEach(() => new Promise((resolve) => server.close(resolve)));

  function post(path, body, headers = {}) {
    return fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
  }

  async function generateInvitation(role = 'VENUE_OWNER') {
    const res = await post('/invitations', { role }, { Authorization: basicAuth(STAFF.username, STAFF.password) });
    assert.equal(res.status, 201);
    return (await res.json()).code;
  }

  test('invitación → registro → login → validación', async () => {
    const invitationCode = await generateInvitation('VENUE_OWNER');
    assert.equal((await post('/auth/register', { username: 'venue1', password: 'Password123', invitationCode })).status, 201);
    const login = await post('/auth/login', { username: 'venue1', password: 'Password123' });
    const { accessToken } = await login.json();
    assert.equal((await post('/auth/validate', { token: accessToken })).status, 200);

    assert.deepEqual(metrics.argsOf('invitationGenerated'), [['VENUE_OWNER']]);
    assert.deepEqual(metrics.argsOf('registrationAttempted'), [['success', 'VENUE_OWNER']]);
    assert.equal(metrics.count('invitationRedeemed'), 1);
    assert.deepEqual(metrics.argsOf('loginAttempted'), [['success']]);
    assert.deepEqual(metrics.argsOf('tokenIssued'), [['VENUE_OWNER']]);
    assert.deepEqual(metrics.argsOf('tokenValidated'), [['valid']]);
    // bcrypt timing: hash on registration, compare on login.
    assert.ok(metrics.count('passwordHashed', 'hash') >= 1);
    assert.ok(metrics.count('passwordHashed', 'compare') >= 1);
  });

  test('POST /auth/validate: expired, invalid y token ausente', async () => {
    const expired = jwt.sign({ sub: 'u1', role: 'ORGANIZER', exp: Math.floor(Date.now() / 1000) - 60 }, config.jwt.secret);

    await post('/auth/validate', { token: expired });
    await post('/auth/validate', { token: 'no.es.jwt' });
    await post('/auth/validate', {});

    assert.deepEqual(metrics.argsOf('tokenValidated'), [['expired'], ['invalid'], ['invalid']]);
  });

  test('POST /auth/register: campos ausentes cuentan como invalid_input sin rol', async () => {
    assert.equal((await post('/auth/register', { username: 'ana' })).status, 400);
    assert.equal((await post('/auth/register', { username: 'ana', password: 1, invitationCode: 'X' })).status, 400);

    assert.deepEqual(metrics.argsOf('registrationAttempted'), [
      ['invalid_input', 'unknown'],
      ['invalid_input', 'unknown'],
    ]);
  });

  test('POST /invitations: cada rechazo del guard de staff se cuenta', async () => {
    await post('/invitations', { role: 'ORGANIZER' });
    await post('/invitations', { role: 'ORGANIZER' }, { Authorization: basicAuth(STAFF.username, 'wrong') });

    assert.equal(metrics.count('staffGuardRejected'), 2);
    assert.equal(metrics.count('invitationGenerated'), 0);
  });

  test('un 429 cuenta rate_limited por ruta, y en login también como intento', async () => {
    for (let attempt = 0; attempt <= RATE_LIMIT.maxFailedAttempts; attempt += 1) {
      await post('/auth/login', { username: 'nadie', password: 'Wrong1234' });
      await post('/invitations', { role: 'ORGANIZER' }, { Authorization: basicAuth('x', 'y') });
    }

    assert.deepEqual(metrics.argsOf('rateLimited'), [['/auth/login'], ['/invitations']]);
    assert.deepEqual(metrics.argsOf('loginAttempted'), [
      ['invalid_credentials'],
      ['invalid_credentials'],
      ['rate_limited'],
    ]);
  });
});
