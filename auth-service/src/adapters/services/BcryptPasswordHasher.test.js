const { test, describe } = require('node:test');
const assert = require('node:assert/strict');

const BcryptPasswordHasher = require('./BcryptPasswordHasher');
const InMemoryTracing = require('../../infrastructure/observability/InMemoryTracing');

const tracing = InMemoryTracing.install();

const passwordHasher = new BcryptPasswordHasher();

describe('BcryptPasswordHasher', () => {
  test('genera un hash distinto al password original', async () => {
    const hash = await passwordHasher.hash('mySecret123');
    assert.notEqual(hash, 'mySecret123');
    assert.equal(hash.startsWith('$2b$'), true);
  });

  test('compare() retorna true con el password correcto', async () => {
    const hash = await passwordHasher.hash('mySecret123');
    const result = await passwordHasher.compare('mySecret123', hash);
    assert.equal(result, true);
  });

  test('compare() retorna false con el password incorrecto', async () => {
    const hash = await passwordHasher.hash('mySecret123');
    const result = await passwordHasher.compare('wrongPassword', hash);
    assert.equal(result, false);
  });
});
describe('BcryptPasswordHasher: trazas (issue #23)', () => {
  test('hash y compare abren su propio span sin la contrasena ni el hash', async () => {
    tracing.reset();

    const hash = await passwordHasher.hash('tracedSecret123');
    await passwordHasher.compare('tracedSecret123', hash);

    const spans = tracing.spans();
    assert.deepEqual(
      spans.map((span) => span.name),
      ['bcrypt.hash', 'bcrypt.compare'],
    );
    const recorded = JSON.stringify(spans.map((span) => [span.name, span.attributes, span.events]));
    assert.equal(recorded.includes('tracedSecret123'), false);
    assert.equal(recorded.includes(hash), false);
  });
});
