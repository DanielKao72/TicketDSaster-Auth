const { trace, SpanStatusCode, isSpanContextValid } = require('@opentelemetry/api');

// Manual spans for adapters and infrastructure (issue #23). Uses only the
// OpenTelemetry API: without the SDK (tests, CI, no OTLP endpoint) every call
// is a no-op. core/ never uses it.
// Never put a username, password, hash, token, invitation code or the
// Authorization header in a span name, attribute or event.
class Tracing {
  static TRACER_NAME = 'auth-service';

  static tracer() {
    return trace.getTracer(Tracing.TRACER_NAME);
  }

  /**
   * Runs `operation` inside a new active span and ends it when it settles.
   * @template T
   * @param {string} name
   * @param {import('@opentelemetry/api').Attributes} attributes
   * @param {(span: import('@opentelemetry/api').Span) => Promise<T>} operation
   * @param {{ isError?: (error: unknown) => boolean }} [options] decides
   *   whether a thrown error marks the span as failed (default: always).
   *   Business outcomes (401, 409, 400) are answers, not span errors.
   * @returns {Promise<T>}
   */
  static inSpan(name, attributes, operation, { isError = () => true } = {}) {
    return Tracing.tracer().startActiveSpan(name, { attributes }, async (span) => {
      try {
        return await operation(span);
      } catch (error) {
        if (isError(error)) {
          Tracing.markError(span, error);
        }
        throw error;
      } finally {
        span.end();
      }
    });
  }

  // Records the exception type only: some messages carry user data (e.g.
  // UserAlreadyExistsError names the username), so neither the message nor
  // the stack goes into the span. The stack is in the log line, which carries
  // the same trace_id.
  static markError(span, error) {
    const type = error?.name ?? 'Error';
    span.addEvent('exception', { 'exception.type': type });
    span.setStatus({ code: SpanStatusCode.ERROR, message: type });
  }

  // Marks a span as failed without an exception (e.g. a fallback was served).
  static markFailed(span, message) {
    span.setStatus({ code: SpanStatusCode.ERROR, message });
  }

  /** Adds an event to the span currently active, if any. */
  static addEvent(name, attributes) {
    trace.getActiveSpan()?.addEvent(name, attributes);
  }

  /**
   * Trace id of the request being handled, or undefined when no span is
   * recording (SDK off, as in the tests).
   * @returns {string | undefined}
   */
  static currentTraceId() {
    const spanContext = trace.getActiveSpan()?.spanContext();
    return spanContext && isSpanContextValid(spanContext) ? spanContext.traceId : undefined;
  }
}

module.exports = Tracing;
