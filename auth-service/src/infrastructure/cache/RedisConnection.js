const { createClient } = require('redis');

const Logger = require('../logging/Logger');

// Owns the Redis client used by RedisInvitationExpirationStore.
class RedisConnection {
  /**
   * @param {{ url: string, timeoutMs?: number }} redisConfig
   * @param {{ logger?: { error: Function } }} [options]
   */
  constructor({ url, timeoutMs }, { logger = Logger.silent() } = {}) {
    // Without the offline queue a command fails at once while Redis is down,
    // instead of waiting for a reconnection, so the circuit breaker sees it.
    this.client = createClient({
      url,
      disableOfflineQueue: true,
      ...(timeoutMs && { socket: { connectTimeout: timeoutMs } }),
    });
    // node-redis reconnects on its own; without a listener a dropped
    // connection would crash the process instead.
    this.client.on('error', (error) => {
      logger.error({ err: error, dependency: 'redis' }, 'redis error');
    });
  }

  async connect() {
    await this.client.connect();
  }

  async close() {
    await this.client.close();
  }
}

module.exports = RedisConnection;
