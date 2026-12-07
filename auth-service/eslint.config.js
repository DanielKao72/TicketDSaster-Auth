const js = require('@eslint/js');
const globals = require('globals');

module.exports = [
  js.configs.recommended,
  {
    files: ['**/*.js'],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'commonjs',
      globals: { ...globals.node },
    },
  },
  // Issue #22: application code logs through the injected pino logger
  // (src/infrastructure/logging/Logger.js), never through console.
  {
    files: ['src/**/*.js'],
    ignores: ['**/*.test.js'],
    rules: { 'no-console': 'error' },
  },
];