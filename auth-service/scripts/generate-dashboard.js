const fs = require('node:fs');
const path = require('node:path');
const YAML = require('yaml');

// Generates the Grafana dashboard (issues #24 and #25) and the alert rules
// (#25) in docs/observability/. Edit the panels and queries here and run
// `npm run dashboard`: generate-dashboard.test.js fails when the committed
// files differ from what this script produces.
//
// Prometheus names are the ones Alloy writes after the OTLP translation
// (dots to underscores, `_total` on counters, `_seconds` on second-based
// histograms). See docs/observability/README.md.

const OUTPUT_DIR = path.join(__dirname, '..', '..', 'docs', 'observability');
const DASHBOARD_FILE = path.join(OUTPUT_DIR, 'auth-service-dashboard.json');
const ALERTS_FILE = path.join(OUTPUT_DIR, 'auth-service-alerts.yml');

const JOB = 'ninjava/auth-service';
const DS = { type: 'prometheus', uid: '${datasource}' };
const J = 'job="$job"';
const H = 'http_server_request_duration_seconds';
const LOGINS = 'auth_login_attempts_total';
const CIRCUIT_STATE = 'auth_dependency_circuit_state';
// INVITATION_TTL_SECONDS default: the redemption age panel marks it.
const INVITATION_TTL_SECONDS = 300;

function buildPanels() {
  let id = 0;
  let y = 0;
  const panels = [];

  function row(title) {
    panels.push({ type: 'row', id: ++id, title, collapsed: false, gridPos: { h: 1, w: 24, x: 0, y }, panels: [] });
    y += 1;
  }

  function ts(title, description, targets, { x = 0, w = 12, h = 8, unit = 'short', min = 0, max, stack = false, thresholdLine } = {}) {
    panels.push({
      type: 'timeseries',
      id: ++id,
      title,
      description,
      datasource: DS,
      gridPos: { h, w, x, y },
      fieldConfig: {
        defaults: {
          unit,
          min,
          ...(max !== undefined && { max }),
          ...(thresholdLine !== undefined && {
            thresholds: {
              mode: 'absolute',
              steps: [
                { color: 'transparent', value: null },
                { color: 'red', value: thresholdLine },
              ],
            },
          }),
          custom: {
            drawStyle: 'line',
            lineWidth: 1,
            fillOpacity: stack ? 30 : 10,
            showPoints: 'never',
            stacking: { mode: stack ? 'normal' : 'none' },
            ...(thresholdLine !== undefined && { thresholdsStyle: { mode: 'dashed' } }),
          },
        },
        overrides: [],
      },
      options: { legend: { displayMode: 'list', placement: 'bottom' }, tooltip: { mode: 'multi', sort: 'desc' } },
      targets: targets.map((t, i) => ({ refId: String.fromCharCode(65 + i), datasource: DS, range: true, ...t })),
    });
  }

  // 0/1/2 from auth_dependency_circuit_state as coloured bands.
  function circuitTimeline(title, description, expr, { x = 0, w = 12, h = 8 } = {}) {
    panels.push({
      type: 'state-timeline',
      id: ++id,
      title,
      description,
      datasource: DS,
      gridPos: { h, w, x, y },
      fieldConfig: {
        defaults: {
          mappings: [
            {
              type: 'value',
              options: {
                0: { text: 'closed', color: 'green', index: 0 },
                1: { text: 'half-open', color: 'orange', index: 1 },
                2: { text: 'open', color: 'red', index: 2 },
              },
            },
          ],
          thresholds: { mode: 'absolute', steps: [{ color: 'green', value: null }] },
          custom: { fillOpacity: 80, lineWidth: 0 },
        },
        overrides: [],
      },
      options: { showValue: 'never', mergeValues: true, rowHeight: 0.8, legend: { showLegend: false } },
      targets: [{ refId: 'A', datasource: DS, range: true, expr, legendFormat: '{{dependency}}' }],
    });
  }

  const next = (h = 8) => {
    y += h;
  };

  row('Traffic and errors');
  ts('Requests per second by route', 'Every request except /health. Unmatched paths (404) have no route and are shown together as `unmatched`.',
    [{ expr: `sum by (http_route) (label_replace(rate(${H}_count{${J}}[$__rate_interval]), "http_route", "unmatched", "http_route", ""))`, legendFormat: '{{http_route}}' }],
    { unit: 'reqps' });
  ts('5xx error ratio', 'Share of requests answered with a 5xx (503 = a store is down or its circuit is open).',
    [{ expr: `(sum(rate(${H}_count{${J}, http_response_status_code=~"5.."}[$__rate_interval])) or vector(0)) / sum(rate(${H}_count{${J}}[$__rate_interval]))`, legendFormat: '5xx ratio' }],
    { x: 12, unit: 'percentunit', max: 1 });
  next();
  ts('4xx by status', '401 rejected credentials, 409 duplicate username, 429 rate limited, 400 invalid input or invitation, 404 unknown path.',
    [{ expr: `sum by (http_response_status_code) (rate(${H}_count{${J}, http_response_status_code=~"4.."}[$__rate_interval]))`, legendFormat: '{{http_response_status_code}}' }],
    { unit: 'reqps', stack: true });
  ts('Requests by status class', 'All responses grouped by status class.',
    [{ expr: `sum by (status_class) (label_replace(rate(${H}_count{${J}}[$__rate_interval]), "status_class", "\${1}xx", "http_response_status_code", "(.).."))`, legendFormat: '{{status_class}}' }],
    { x: 12, unit: 'reqps', stack: true });
  next();

  row('Latency');
  const latency = [0.5, 0.95, 0.99].map((q) => ({
    expr: `histogram_quantile(${q}, sum by (le, http_route) (label_replace(rate(${H}_bucket{${J}}[$__rate_interval]), "http_route", "unmatched", "http_route", "")))`,
    legendFormat: `p${q * 100} {{http_route}}`,
    exemplar: true,
  }));
  ts('Latency p50 / p95 / p99 by route', 'Time spent inside the service (Traefik adds the network hop). Login and register are dominated by bcrypt. Exemplars link to Tempo once the OpenTelemetry JS SDK emits them.',
    latency, { w: 24, h: 9, unit: 's' });
  next(9);

  row('Runtime');
  ts('Event loop delay', 'p99 and max delay of the event loop. A rise here shows up as latency on every route.',
    [
      { expr: `max(nodejs_eventloop_delay_p99_seconds{${J}})`, legendFormat: 'p99' },
      { expr: `max(nodejs_eventloop_delay_max_seconds{${J}})`, legendFormat: 'max' },
    ], { w: 8, unit: 's' });
  ts('Event loop utilization', 'Share of time the event loop was busy.',
    [{ expr: `avg(nodejs_eventloop_utilization_ratio{${J}})`, legendFormat: 'utilization' }],
    { x: 8, w: 8, unit: 'percentunit', max: 1 });
  ts('Heap used', 'V8 heap in use, summed over heap spaces.',
    [{ expr: `sum(v8js_memory_heap_used_bytes{${J}})`, legendFormat: 'heap used' }],
    { x: 16, w: 8, unit: 'bytes' });
  next();
  ts('Process CPU', 'CPU seconds per second used by the process (1 = one full core).',
    [{ expr: `sum(rate(process_cpu_time_seconds_total{${J}}[$__rate_interval]))`, legendFormat: 'cpu' }],
    { w: 8, unit: 'short' });
  ts('Process memory (RSS)', 'Physical memory used by the process.',
    [{ expr: `sum({__name__=~"process_memory_usage(_bytes)?", ${J}})`, legendFormat: 'rss' }],
    { x: 8, w: 8, unit: 'bytes' });
  ts('GC time', 'Seconds per second spent in garbage collection, by kind.',
    [{ expr: `sum by (v8js_gc_type) (rate(v8js_gc_duration_seconds_sum{${J}}[$__rate_interval]))`, legendFormat: '{{v8js_gc_type}}' }],
    { x: 16, w: 8, unit: 's', stack: true });
  next();

  row('Postgres pool');
  ts('Pool connections', 'Connections in the pg pool by state, and the pool maximum.',
    [
      { expr: `sum by (db_client_connection_state) (db_client_connection_count{${J}})`, legendFormat: '{{db_client_connection_state}}' },
      { expr: `sum(db_client_connection_max{${J}})`, legendFormat: 'max' },
    ], { unit: 'short' });
  ts('Requests waiting for a connection', 'Queries queued because every pool connection is busy. Anything above 0 for long means the pool is saturated.',
    [{ expr: `sum(db_client_connection_pending_requests{${J}})`, legendFormat: 'waiting' }],
    { x: 12, unit: 'short' });
  next();

  row('Gateway comparison');
  ts('Requests per second: Traefik vs auth-service', 'Traefik counts every request for the service (including /health); the app excludes /health. Outside /health the two lines should match within a few percent.',
    [
      { expr: `sum(rate(traefik_service_requests_total{service="$traefik_service"}[$__rate_interval]))`, legendFormat: 'traefik (all)' },
      { expr: `sum(rate(${H}_count{${J}}[$__rate_interval]))`, legendFormat: 'auth-service (without /health)' },
    ], { unit: 'reqps' });
  ts('p95 latency: Traefik vs auth-service', 'The gap is the time spent between Traefik and the app.',
    [
      { expr: `histogram_quantile(0.95, sum by (le) (rate(traefik_service_request_duration_seconds_bucket{service="$traefik_service"}[$__rate_interval])))`, legendFormat: 'traefik p95' },
      { expr: `histogram_quantile(0.95, sum by (le) (rate(${H}_bucket{${J}}[$__rate_interval])))`, legendFormat: 'auth-service p95' },
    ], { x: 12, unit: 's' });
  next();

  // Issue #25: what the service does for the platform, from the AuthMetrics port.
  row('Business');
  const perMinute = (metric, by) => `60 * sum by (${by}) (rate(${metric}{${J}}[$__rate_interval]))`;
  ts('Login success ratio', 'Share of login attempts that issued a token. Rate-limited attempts count as failures.',
    [{ expr: `sum(rate(${LOGINS}{${J}, outcome="success"}[$__rate_interval])) / sum(rate(${LOGINS}{${J}}[$__rate_interval]))`, legendFormat: 'success ratio' }],
    { w: 8, unit: 'percentunit', max: 1 });
  ts('Logins per minute by outcome', 'success, invalid_credentials (wrong username or password), unavailable (503: a store is down) and rate_limited (429).',
    [{ expr: perMinute(LOGINS, 'outcome'), legendFormat: '{{outcome}}' }],
    { x: 8, w: 16, stack: true });
  next();
  ts('Registrations per minute by outcome', 'The PA-03 funnel: why partner registrations fail. invalid_input covers the username and password rules and missing fields.',
    [{ expr: perMinute('auth_registrations_total', 'outcome'), legendFormat: '{{outcome}}' }],
    { stack: true });
  ts('Invitations: generated vs redeemed', 'Codes generated by staff (by role) and codes used to register. Generated codes that are never redeemed expire after the TTL.',
    [
      { expr: perMinute('auth_invitations_generated_total', 'role'), legendFormat: 'generated {{role}}' },
      { expr: `60 * sum(rate(auth_invitation_redemption_age_seconds_count{${J}}[$__rate_interval]))`, legendFormat: 'redeemed' },
    ],
    { x: 12 });
  next();
  ts('Invitation redemption age', `Time between generating a code and registering with it. The dashed line is the ${INVITATION_TTL_SECONDS} s TTL: a p95 close to it means partners run out of time.`,
    [0.5, 0.95].map((q) => ({
      expr: `histogram_quantile(${q}, sum by (le) (rate(auth_invitation_redemption_age_seconds_bucket{${J}}[$__rate_interval])))`,
      legendFormat: `p${q * 100}`,
    })),
    { w: 8, unit: 's', thresholdLine: INVITATION_TTL_SECONDS });
  ts('Token validations per minute by outcome', 'POST /auth/validate calls from downstream services: valid, invalid (bad signature, malformed or missing) and expired.',
    [{ expr: perMinute('auth_token_validations_total', 'outcome'), legendFormat: '{{outcome}}' }],
    { x: 8, w: 8, stack: true });
  ts('Tokens issued per minute by role', 'JWTs issued on successful logins.',
    [{ expr: perMinute('auth_tokens_issued_total', 'role'), legendFormat: '{{role}}' }],
    { x: 16, w: 8, stack: true });
  next();
  ts('Rate limiting and staff guard', 'Requests answered 429 after too many rejected credentials (by route), and requests to POST /invitations rejected for a missing or wrong staff credential.',
    [
      { expr: perMinute('auth_rate_limited_total', 'route'), legendFormat: '429 {{route}}' },
      { expr: `60 * sum(rate(auth_staff_guard_rejections_total{${J}}[$__rate_interval]))`, legendFormat: 'staff guard rejections' },
    ],
    { w: 12 });
  ts('bcrypt p95 by operation', 'hash on registration, compare on login. Use it to tune the cost factor against login latency.',
    [{ expr: `histogram_quantile(0.95, sum by (le, operation) (rate(auth_password_hash_duration_seconds_bucket{${J}}[$__rate_interval])))`, legendFormat: '{{operation}}' }],
    { x: 12, w: 12, unit: 's' });
  next();
  circuitTimeline('Circuit breaker state', 'Per store: closed, half-open (a trial call is let through) or open (calls answer 503 without touching the store). Same value as GET /health.',
    `max by (dependency) (${CIRCUIT_STATE}{${J}})`);
  ts('Retries and fallbacks per minute', 'Retried calls and calls answered by the fallback (503, or a logged warning for best-effort revokes), by store.',
    [
      { expr: perMinute('auth_dependency_retries_total', 'dependency'), legendFormat: 'retries {{dependency}}' },
      { expr: perMinute('auth_dependency_fallbacks_total', 'dependency'), legendFormat: 'fallbacks {{dependency}}' },
    ],
    { x: 12 });
  next();

  return panels;
}

function buildDashboard() {
  return {
    __inputs: [],
    title: 'Auth Service',
    uid: 'ninjava-auth-service',
    description:
      'auth-service from the OTLP metrics it pushes to Alloy: golden signals (issue #24) and business and resilience outcomes (issue #25).',
    tags: ['ninjava', 'auth-service'],
    timezone: 'browser',
    editable: true,
    graphTooltip: 1,
    refresh: '30s',
    schemaVersion: 39,
    version: 1,
    time: { from: 'now-1h', to: 'now' },
    templating: {
      list: [
        { name: 'datasource', label: 'Prometheus', type: 'datasource', query: 'prometheus', current: {}, hide: 0 },
        { name: 'job', label: 'Job', type: 'textbox', query: JOB, current: { text: JOB, value: JOB }, hide: 0 },
        {
          name: 'traefik_service',
          label: 'Traefik service',
          type: 'textbox',
          query: 'ninjava-auth-service@file',
          current: { text: 'ninjava-auth-service@file', value: 'ninjava-auth-service@file' },
          hide: 0,
        },
      ],
    },
    annotations: { list: [] },
    links: [],
    panels: buildPanels(),
  };
}

// One Grafana-managed rule: query A (PromQL, instant) and threshold C on it.
// The PromQL returns nothing while the service is idle, so no data means OK.
function alertRule({ uid, title, expr, above, forDuration, severity, summary, description }) {
  return {
    uid,
    title,
    condition: 'C',
    data: [
      {
        refId: 'A',
        relativeTimeRange: { from: 3900, to: 0 },
        datasourceUid: 'prometheus',
        model: { refId: 'A', expr, instant: true, range: false, intervalMs: 60000, maxDataPoints: 43200 },
      },
      {
        refId: 'C',
        relativeTimeRange: { from: 0, to: 0 },
        datasourceUid: '__expr__',
        model: {
          refId: 'C',
          type: 'threshold',
          expression: 'A',
          conditions: [{ evaluator: { type: 'gt', params: [above] } }],
        },
      },
    ],
    noDataState: 'OK',
    execErrState: 'Error',
    for: forDuration,
    labels: { team: 'ninjava', service: 'auth-service', severity },
    annotations: { summary, description },
    isPaused: false,
  };
}

function buildAlertRules() {
  const j = `job="${JOB}"`;
  const invalid = `${LOGINS}{${j}, outcome="invalid_credentials"}`;
  return {
    apiVersion: 1,
    groups: [
      {
        orgId: 1,
        name: 'auth-service',
        folder: 'ninjava',
        interval: '1m',
        rules: [
          alertRule({
            uid: 'ninjava-auth-circuit-open',
            title: 'auth-service: store circuit open',
            // 1 half-open, 2 open: a store that keeps failing alternates between
            // both (a trial call every CIRCUIT_BREAKER_HALF_OPEN_AFTER_MS), so
            // anything but closed counts.
            expr: `max by (dependency) (${CIRCUIT_STATE}{${j}})`,
            above: 0,
            forDuration: '1m',
            severity: 'critical',
            summary: 'The {{ $labels.dependency }} circuit of auth-service has not been closed for over 1 minute.',
            description:
              'Calls to {{ $labels.dependency }} answer 503 without reaching the store: logins and registrations fail. ' +
              'Check the store and the auth-service logs ("circuit open"); GET /health shows the same state.',
          }),
          alertRule({
            uid: 'ninjava-auth-credential-stuffing',
            title: 'auth-service: possible credential stuffing',
            // Rejected logins over the last 5 min above 5x the rate of the hour
            // before, and above 0.1/s (6 per minute) so a near-zero baseline
            // does not fire on a handful of typos. Without an hour of history
            // (a fresh deploy) the baseline counts as 0 and the minimum decides.
            // The per-IP rate limit caps one client at RATE_LIMIT_MAX_FAILED
            // rejections per window, so this catches distributed attempts.
            expr:
              `(sum(rate(${invalid}[5m])) > 5 * (sum(rate(${invalid}[1h] offset 5m)) or vector(0)))` +
              ` and (sum(rate(${invalid}[5m])) > 0.1)`,
            above: 0,
            forDuration: '0s',
            severity: 'warning',
            summary: 'Rejected logins on auth-service are over 5x their usual rate.',
            description:
              'invalid_credentials rose sharply: a password-guessing or credential-stuffing attempt is likely. ' +
              'Check the 429s (auth_rate_limited_total) and the Traefik access log for the source IPs.',
          }),
          alertRule({
            uid: 'ninjava-auth-logins-unavailable',
            title: 'auth-service: logins unavailable',
            expr: `sum(rate(${LOGINS}{${j}, outcome="unavailable"}[5m])) / sum(rate(${LOGINS}{${j}}[5m]))`,
            above: 0.05,
            forDuration: '5m',
            severity: 'critical',
            summary: 'Over 5% of logins on auth-service answer 503.',
            description:
              'A store (Postgres or Redis) is failing or its circuit is open. See the circuit state and the ' +
              'retries/fallbacks panels of the Auth Service dashboard.',
          }),
        ],
      },
    ],
  };
}

function renderDashboard() {
  return `${JSON.stringify(buildDashboard(), null, 2)}\n`;
}

function renderAlertRules() {
  return [
    '# Grafana alert rules for auth-service (issue #25). Generated by',
    '# auth-service/scripts/generate-dashboard.js: edit that script and run',
    '# `npm run dashboard`, never this file. Provisioning format: copy it to',
    '# observability/grafana/provisioning/alerting/ in malevolent-shrine.',
    YAML.stringify(buildAlertRules(), { lineWidth: 0 }),
  ].join('\n');
}

module.exports = { buildDashboard, buildAlertRules, renderDashboard, renderAlertRules, DASHBOARD_FILE, ALERTS_FILE };

if (require.main === module) {
  fs.writeFileSync(DASHBOARD_FILE, renderDashboard());
  fs.writeFileSync(ALERTS_FILE, renderAlertRules());
  process.stdout.write(`wrote ${path.relative(process.cwd(), DASHBOARD_FILE)} and ${path.relative(process.cwd(), ALERTS_FILE)}\n`);
}
