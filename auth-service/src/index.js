// First require, so express, pg, redis and pino load after OpenTelemetry has
// patched them (issue #23). The start scripts and the Docker image also preload
// it with --require; loading it twice is harmless.
const Telemetry = require('./infrastructure/observability/Telemetry');
const App = require('./infrastructure/express/App');
const Persistence = require('./infrastructure/Persistence');
const Logger = require('./infrastructure/logging/Logger');
const OpenTelemetryAuthMetrics = require('./adapters/services/OpenTelemetryAuthMetrics');
const config = require('./infrastructure/config/Env');

// Issue #22: one logger for the whole process, JSON lines on stdout, passed
// down through constructors.
const logger = Logger.create({ level: config.logLevel, version: config.version, env: config.nodeEnv });

// Issue #25: business and resilience metrics on the global MeterProvider that
// Telemetry registered (a no-op when telemetry is off).
const metrics = new OpenTelemetryAuthMetrics();

async function start() {
  const persistence = await Persistence.connect(config, { logger, metrics });
  const app = new App({ ...persistence.dependencies, logger, metrics }).build();

  const server = app.listen(config.port, () => {
    logger.info({ port: config.port }, 'service started');
  });

  const shutdown = (signal) => {
    logger.info({ signal }, 'shutting down');
    // Telemetry last, so the spans of the final requests are flushed too.
    server.close(() => persistence.close().finally(() => Telemetry.shutdown()));
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

start().catch((error) => {
  logger.fatal({ err: error }, 'failed to start');
  process.exit(1);
});
