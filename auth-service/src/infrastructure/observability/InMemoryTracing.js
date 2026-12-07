const { trace, context } = require('@opentelemetry/api');
const { TracerProvider, InMemorySpanExporter, SimpleSpanProcessor } = require('@opentelemetry/sdk-trace');
const { AsyncLocalStorageContextManager } = require('@opentelemetry/context-async-hooks');

// For tests only (issue #23): registers a global tracer provider that keeps
// finished spans in memory, so a test can assert on names, attributes, events
// and status. node --test runs each file in its own process, so registering
// it globally affects only the test file that calls install().
class InMemoryTracing {
  static install() {
    const exporter = new InMemorySpanExporter();
    const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });
    context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
    trace.setGlobalTracerProvider(provider);
    return new InMemoryTracing(exporter);
  }

  constructor(exporter) {
    this.exporter = exporter;
  }

  /** @returns {import('@opentelemetry/sdk-trace').ReadableSpan[]} */
  spans() {
    return this.exporter.getFinishedSpans();
  }

  reset() {
    this.exporter.reset();
  }
}

module.exports = InMemoryTracing;
