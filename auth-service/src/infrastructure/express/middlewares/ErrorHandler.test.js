const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { trace } = require('@opentelemetry/api');

const ErrorHandler = require('./ErrorHandler');
const InMemoryTracing = require('../../observability/InMemoryTracing');

InMemoryTracing.install();

function fakeResponse() {
  return {
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
    set() {
      return this;
    },
  };
}

describe('ErrorHandler: traceId en el 500 (issue #23)', () => {
  const errorHandler = new ErrorHandler();

  test('dentro de una traza, el 500 incluye el traceId', () => {
    const res = fakeResponse();
    let traceId;

    trace.getTracer('test').startActiveSpan('request', (span) => {
      traceId = span.spanContext().traceId;
      errorHandler.handle(new Error('boom'), {}, res, () => {});
      span.end();
    });

    assert.equal(res.statusCode, 500);
    assert.deepEqual(res.body, { error: 'Internal server error', traceId });
  });

  test('sin traza, el 500 queda como siempre', () => {
    const res = fakeResponse();

    errorHandler.handle(new Error('boom'), {}, res, () => {});

    assert.deepEqual(res.body, { error: 'Internal server error' });
  });
});
