# Observability: auth-service metrics

auth-service pushes its metrics over OTLP to Alloy, which writes them to Prometheus (issue #24). Nothing scrapes the service, and there is no `/metrics` route: Traefik would publish it on the tailnet. Traces follow the same path to Tempo (#23), and logs reach Loki from stdout (#22).

The platform-side configuration (manifest variables, Grafana and Alloy changes, post-deploy checks) is collected in [shrine-changes.md](shrine-changes.md), pending in malevolent-shrine.

Metrics are exported only when `OTEL_EXPORTER_OTLP_ENDPOINT` is set, every `OTEL_METRIC_EXPORT_INTERVAL` ms (15000 by default, the same as Alloy's scrape interval), with cumulative temporality. Alloy turns `service.namespace/service.name` into the `job` label, so every query uses `job="ninjava/auth-service"`.

## Dashboard

`auth-service-dashboard.json` is a Grafana dashboard. The platform provisions only datasources, so import it by hand: **Dashboards → New → Import → Upload JSON file**, then pick the Prometheus datasource. It has three variables:

| Variable | Default | Use |
|---|---|---|
| `datasource` | — | Prometheus datasource |
| `job` | `ninjava/auth-service` | Our metrics. Locally it is whatever `OTEL_RESOURCE_ATTRIBUTES` sets (`service.namespace=ninjava` gives the same value). |
| `traefik_service` | `ninjava-auth-service@file` | Traefik's `service` label, for the comparison row |

Rows: traffic and errors (RPS by route, 5xx ratio, 4xx by status), latency (p50/p95/p99 by route), runtime (event loop, heap, CPU, memory, GC), Postgres pool, and a Traefik comparison.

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

## Known gaps

- **Exemplars:** the latency panel asks for exemplars, and the Prometheus datasource links them to Tempo, but the OpenTelemetry JS metrics SDK does not record exemplars yet. The panel will show them once it does. Meanwhile Tempo's span metrics (from #23 traces) carry exemplars.
- **Traefik comparison:** only meaningful on the platform. Traefik also counts `/health`, so compare per route or expect a constant offset of one request every 30 s.
