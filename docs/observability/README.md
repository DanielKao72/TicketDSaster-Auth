# Observability: auth-service metrics

auth-service pushes its metrics over OTLP to Alloy, which writes them to Prometheus (issue #24). Nothing scrapes the service, and there is no `/metrics` route: Traefik would publish it on the tailnet. Traces follow the same path to Tempo (#23), and logs reach Loki from stdout (#22).

The platform-side configuration (manifest variables, Grafana and Alloy changes, post-deploy checks) is collected in [shrine-changes.md](shrine-changes.md), pending in malevolent-shrine.

Metrics are exported only when `OTEL_EXPORTER_OTLP_ENDPOINT` is set, every `OTEL_METRIC_EXPORT_INTERVAL` ms (15000 by default, the same as Alloy's scrape interval), with cumulative temporality. Alloy turns `service.namespace/service.name` into the `job` label, so every query uses `job="ninjava/auth-service"`.

## Dashboard

`auth-service-dashboard.json` is a Grafana dashboard, generated together with the alert rules by `auth-service/scripts/generate-dashboard.js`. Edit the script and run `npm run dashboard` (from `auth-service/`). Never edit the JSON or YAML by hand: `generate-dashboard.test.js` fails when they differ from the generated output. The platform provisions only datasources, so import the dashboard by hand: **Dashboards → New → Import → Upload JSON file**, then pick the Prometheus datasource. It has three variables:

| Variable | Default | Use |
|---|---|---|
| `datasource` | — | Prometheus datasource |
| `job` | `ninjava/auth-service` | Our metrics. Locally it is whatever `OTEL_RESOURCE_ATTRIBUTES` sets (`service.namespace=ninjava` gives the same value). |
| `traefik_service` | `ninjava-auth-service@file` | Traefik's `service` label, for the comparison row |

Rows:
- traffic and errors (RPS by route, 5xx ratio, 4xx by status)
- latency (p50/p95/p99 by route)
- runtime (event loop, heap, CPU, memory, GC)
- Postgres pool
- Traefik comparison
- **Business** (#25):
  - login success ratio and logins by outcome
  - registration funnel
  - invitations generated vs redeemed, and redemption age against the TTL
  - token validations, tokens issued
  - rate limiting and staff guard rejections
  - bcrypt p95
  - circuit state timeline, retries and fallbacks

To try it locally: `docker compose --profile observability up`, set `OTEL_EXPORTER_OTLP_ENDPOINT` (see `auth-service/.env.example`), send a few requests and import the JSON in Grafana at http://localhost:3000. The Traefik row stays empty without Traefik.

## Metrics

Prometheus names as they appear after the OTLP translation (units and `_total` suffixes added). Check them in Explore if the translation changes.

| Metric | Type | Labels | Source |
|---|---|---|---|
| `http_server_request_duration_seconds` | histogram | `http_request_method`, `http_route`, `http_response_status_code` | `instrumentation-http` (stable semconv, the default in this version: no `OTEL_SEMCONV_STABILITY_OPT_IN` needed) |
| `nodejs_eventloop_delay_{p50,p90,p99,max,...}_seconds`, `nodejs_eventloop_utilization_ratio` | gauge | — | `instrumentation-runtime-node` |
| `v8js_memory_heap_used_bytes` and other `v8js_memory_heap_*` | gauge | `v8js_heap_space_name` | `instrumentation-runtime-node` |
| `v8js_gc_duration_seconds` | histogram | `v8js_gc_type` | `instrumentation-runtime-node` |
| `process_cpu_time_seconds_total`, `process_cpu_utilization` | counter / gauge | `process_cpu_state` | `host-metrics`, process groups only |
| `process_memory_usage` | gauge | — | `host-metrics` (RSS in bytes) |
| `db_client_connection_count` | gauge | `db_client_connection_state` (`idle`, `used`) | `instrumentation-pg` |
| `db_client_connection_pending_requests`, `db_client_connection_max` | gauge | — | `instrumentation-pg` |
| `db_client_operation_duration_seconds` | histogram | `db_operation_name`, ... | `instrumentation-pg` |

Cardinality rules:

- `http_route` is always the Express route template. Unmatched paths (404) have no `http_route`, so random URLs add no series: 50 unknown paths produce a single `404` series.
- `/health` is not measured (the Docker healthcheck calls it every 30 s), and outgoing HTTP is not instrumented (the only outgoing calls are the OTLP exports themselves).
- No label ever carries a username, user id, IP, token or invitation code.

The pool metrics are the OpenTelemetry semantic conventions that `instrumentation-pg` already emits, rather than custom gauges. Their `db_client_connection_pool_name` is `unknown_host:unknown_port/unknown_database` because the pool is built from a connection string. There is a single pool, so the label carries no information.

## Business and resilience metrics (issue #25)

The service records them through the `AuthMetrics` port (`src/ports/interfaces.js`). `core/` never imports OpenTelemetry (an ESLint rule enforces it): use cases call methods such as `loginAttempted('invalid_credentials')`, and `OpenTelemetryAuthMetrics` turns them into instruments on the meter `auth-service`.

Every label takes one value from a fixed list (`AuthMetrics.VALUES`). Any other value is recorded as `other`, so a caller's mistake cannot create new series.

The names below were checked in a local `grafana/otel-lgtm`.

| Metric | Type | Labels (values) | Answers |
|---|---|---|---|
| `auth_login_attempts_total` | counter | `outcome` (`success`, `invalid_credentials`, `unavailable`, `rate_limited`) | Login success ratio; credential stuffing; logins lost to a store outage |
| `auth_registrations_total` | counter | `outcome` (`success`, `invitation_not_found`, `invitation_used`, `invitation_expired`, `user_exists`, `invalid_input`, `unavailable`), `role` (`VENUE_OWNER`, `ORGANIZER`, `unknown`) | Why partner registrations fail (PA-03 funnel) |
| `auth_invitations_generated_total` | counter | `role` | Invitation codes created by staff |
| `auth_invitation_redemption_age_seconds` | histogram, buckets 15/30/60/120/180/240/300 | — | How long partners take to use their code: is the 5 min TTL enough? `_count` is the number of codes redeemed |
| `auth_tokens_issued_total` | counter | `role` | JWTs issued on login |
| `auth_token_validations_total` | counter | `outcome` (`valid`, `invalid`, `expired`) | How much downstream services rely on `POST /auth/validate`, and why tokens are rejected |
| `auth_rate_limited_total` | counter | `route` (`/auth/login`, `/invitations`) | Requests answered 429 |
| `auth_staff_guard_rejections_total` | counter | — | Requests to `POST /invitations` without a valid staff credential |
| `auth_password_hash_duration_seconds` | histogram | `operation` (`hash`, `compare`) | bcrypt cost against login latency |
| `auth_dependency_circuit_state` | gauge | `dependency` (`postgres`, `redis`) | 0 closed, 1 half-open, 2 open (the state `/health` reports) |
| `auth_dependency_retries_total` | counter | `dependency` | Retried store calls |
| `auth_dependency_fallbacks_total` | counter | `dependency` | Calls answered by the fallback (503, or a logged warning for best-effort revokes) |

Where each outcome is recorded:
- **Use cases (`LoginPartner`, `RegisterPartner`, `GenerateInvitation`):** the login, registration and invitation outcomes. That includes the races the Postgres adapters detect: a duplicate username from the unique index, and a code consumed by a concurrent registration.
- **Controllers:**
  - `RegisterController`: missing or non-string fields, as `invalid_input` with role `unknown`.
  - `LoginController`: tokens issued.
  - `TokenController`: token validations. A missing token counts as `invalid`.
- **Middleware:**
  - `FailedAttemptLimiter`: the 429s. On `/auth/login` a 429 is also a `rate_limited` login attempt.
  - `StaffCredentialGuard`: every 401.
- **Adapters and infrastructure:**
  - `BcryptPasswordHasher`: bcrypt durations.
  - `ResiliencePolicy`: retries, fallbacks and the circuit state gauge.

Only the series that have happened at least once exist. For example, `auth_dependency_retries_total` appears after the first retry.

## Alerts

`auth-service-alerts.yml` holds three Grafana-managed rules in the provisioning format: folder `ninjava`, group `auth-service`, Prometheus datasource uid `prometheus`, labels `team=ninjava`, `service=auth-service` and `severity`. They have no contact point yet: they show in **Alerting → Alert rules** but notify nobody until the platform defines one (see [shrine-changes.md](shrine-changes.md)). With no data (an idle service) they stay OK.

| Rule | Condition | For | Severity |
|---|---|---|---|
| Store circuit open | `auth_dependency_circuit_state` above 0 (half-open or open) for a dependency | 1 min | critical |
| Possible credential stuffing | `invalid_credentials` rate over 5 min above 5× its rate in the previous hour, and above 0.1/s. Without an hour of history the baseline counts as 0 | — | warning |
| Logins unavailable | `unavailable` logins above 5% of all logins over 5 min | 5 min | critical |

Half-open counts towards the first rule: while a store stays down, the circuit alternates between open and half-open (one trial call every `CIRCUIT_BREAKER_HALF_OPEN_AFTER_MS`). The per-IP rate limit caps a single client at `RATE_LIMIT_MAX_FAILED` rejections per window, so the second rule catches attempts spread over many IPs.

All three rules load and evaluate in a local `grafana/otel-lgtm` (loaded through Grafana's provisioning API). Two were also seen firing:
- stopping Redis fired the circuit rule for `redis` only, and starting Redis again resolved it
- about 30 rejected logins per minute fired the credential stuffing rule

## Known gaps

- **Exemplars:** the latency panel asks for exemplars, and the Prometheus datasource links them to Tempo, but the OpenTelemetry JS metrics SDK does not record exemplars yet. The panel will show them once it does. Meanwhile Tempo's span metrics (from #23 traces) carry exemplars.
- **Traefik comparison:** only meaningful on the platform. Traefik also counts `/health`, so compare per route or expect a constant offset of one request every 30 s.
