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
  // Issue #25: the core reports outcomes through the AuthMetrics port and never
  // depends on OpenTelemetry (hexagonal rule: core/ depends only on ports/).
  {
    files: ['src/core/**/*.js'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: "CallExpression[callee.name='require'][arguments.0.value=/^@opentelemetry\\//]",
          message: 'core/ must not depend on OpenTelemetry: record outcomes through the AuthMetrics port.',
        },
      ],
    },
  },
];