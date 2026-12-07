// OpenTelemetry bootstrap (issue #23). Loaded as a preload, before anything
// else: `node --require ./src/infrastructure/observability/Telemetry.js src/index.js`.
// Auto-instrumentation patches modules when they are first required, so if
// express, pg, redis or pino were loaded earlier their spans would silently
// be missing. Keep this file's own imports limited to OpenTelemetry and dotenv
// (in particular, never require Logger, RequestLogger or anything that loads
// pino or express).
//
// The SDK reads the standard OTEL_* variables itself (endpoint, service name,
// resource attributes): the one documented exception to the rule that the
// environment is read only through config/Env.js (see AGENTS.md).
require('dotenv').config({ quiet: true });

const { trace, context, propagation } = require('@opentelemetry/api');
const { OTLPTraceExporter } = require('@opentelemetry/exporter-trace-otlp-http');
const {
  TracerProvider,
  BatchSpanProcessor,
  ParentBasedSampler,
  AlwaysOnSampler,
} = require('@opentelemetry/sdk-trace');
const { W3CTraceContextPropagator } = require('@opentelemetry/core');
const { AsyncLocalStorageContextManager } = require('@opentelemetry/context-async-hooks');
const { defaultResource, resourceFromAttributes, detectResources, envDetector } = require('@opentelemetry/resources');
const { registerInstrumentations } = require('@opentelemetry/instrumentation');
const { HttpInstrumentation } = require('@opentelemetry/instrumentation-http');
const { ExpressInstrumentation } = require('@opentelemetry/instrumentation-express');
const { PgInstrumentation } = require('@opentelemetry/instrumentation-pg');
const { RedisInstrumentation } = require('@opentelemetry/instrumentation-redis');
const { PinoInstrumentation } = require('@opentelemetry/instrumentation-pino');

class Telemetry {
  static SERVICE_NAME = 'auth-service';
  // Same path RequestLogger skips (not imported: it would load pino too early).
  // The Docker healthcheck calls it every 30 s.
  static HEALTH_PATH = '/health';

  static provider = null;

  /**
   * Off unless an OTLP endpoint is configured, so `npm test`, CI and plain
   * local runs neither export spans nor log connection errors.
   * @param {NodeJS.ProcessEnv} [env]
   */
  static isEnabled(env = process.env) {
    return Boolean(env.OTEL_EXPORTER_OTLP_ENDPOINT || env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT) && env.OTEL_SDK_DISABLED !== 'true';
  }

  // Redis spans record the command name only: the arguments include the key
  // `invitation:<code>`, and an invitation code must never reach a span.
  static redisStatement(cmdName) {
    return cmdName;
  }

  static instrumentations() {
    return [
      new HttpInstrumentation({
        ignoreIncomingRequestHook: (req) => req.url === Telemetry.HEALTH_PATH,
      }),
      // Names the server span after the route template (`POST /auth/login`).
      // Plain middleware (query, expressInit, jsonParser, ...) gets no span:
      // a few microseconds each, and noise in every trace.
      new ExpressInstrumentation({ ignoreLayersType: ['middleware'] }),
      // false: query parameters (usernames, password hashes) are never
      // recorded. Statements are parameterized, so db.query.text is safe.
      new PgInstrumentation({ enhancedDatabaseReporting: false }),
      new RedisInstrumentation({ dbStatementSerializer: Telemetry.redisStatement }),
      // Adds trace_id / span_id / trace_flags to every log line written inside
      // a span (closes the trace part of #22). Log sending stays off: Alloy
      // already ships stdout to Loki, so OTLP logs would be duplicates.
      new PinoInstrumentation({ disableLogSending: true }),
    ];
  }

  // service.name defaults to auth-service; OTEL_SERVICE_NAME and
  // OTEL_RESOURCE_ATTRIBUTES (read by envDetector) take precedence.
  static resource() {
    return defaultResource()
      .merge(resourceFromAttributes({ 'service.name': Telemetry.SERVICE_NAME }))
      .merge(detectResources({ detectors: [envDetector] }));
  }

  // Built from the individual SDK packages rather than @opentelemetry/sdk-node,
  // which loads every exporter (gRPC, Prometheus, Zipkin, logs, metrics) on
  // startup whether or not it is used.
  /** @returns {TracerProvider | null} the running provider, or null when disabled */
  static start(env = process.env) {
    if (Telemetry.provider || !Telemetry.isEnabled(env)) {
      return Telemetry.provider;
    }
    const provider = new TracerProvider({
      resource: Telemetry.resource(),
      // Traefik already samples every request (sampleRate 1.0): follow its
      // decision, and record root spans that start here.
      sampler: new ParentBasedSampler({ root: new AlwaysOnSampler() }),
      // Exports in the background; a failed export drops the batch and never
      // affects the request.
      spanProcessors: [new BatchSpanProcessor({ exporter: new OTLPTraceExporter() })],
    });
    context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
    propagation.setGlobalPropagator(new W3CTraceContextPropagator());
    trace.setGlobalTracerProvider(provider);
    registerInstrumentations({ tracerProvider: provider, instrumentations: Telemetry.instrumentations() });
    // Traces only for now; #24 adds the MeterProvider here.
    Telemetry.provider = provider;
    return provider;
  }

  // Flushes the last spans on SIGTERM/SIGINT. Never throws: an unreachable
  // collector must not break the shutdown.
  static async shutdown() {
    const { provider } = Telemetry;
    Telemetry.provider = null;
    try {
      await provider?.shutdown();
    } catch {
      // Spans that could not be exported are dropped.
    }
  }
}

Telemetry.start();

module.exports = Telemetry;
