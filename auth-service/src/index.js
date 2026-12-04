const App = require('./infrastructure/express/App');
const Persistence = require('./infrastructure/Persistence');
const Logger = require('./infrastructure/logging/Logger');
const config = require('./infrastructure/config/Env');

// Issue #22: one logger for the whole process, JSON lines on stdout, passed
// down through constructors.
const logger = Logger.create({ level: config.logLevel, version: config.version, env: config.nodeEnv });

async function start() {
  const persistence = await Persistence.connect(config, { logger });
  const app = new App({ ...persistence.dependencies, logger }).build();

  const server = app.listen(config.port, () => {
    logger.info({ port: config.port }, 'service started');
  });

  const shutdown = (signal) => {
    logger.info({ signal }, 'shutting down');
    server.close(() => persistence.close());
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

start().catch((error) => {
  logger.fatal({ err: error }, 'failed to start');
  process.exit(1);
});
