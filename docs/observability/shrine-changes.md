# Pending changes in malevolent-shrine (issues #22, #23, #24)

The auth-service side of logging (#22), tracing (#23) and metrics (#24) is done in this repo. The platform side lives in [`CarlosHPlata/malevolent-shrine`](https://github.com/CarlosHPlata/malevolent-shrine) and **has not been applied yet**. This file collects every change it needs, checked against that repo's `main` (its README "Observability" section, `appDefinitions/ninjava/auth-service.yml`, `observability/alloy/config.alloy` and `observability/grafana/provisioning/datasources/datasources.yml`).

Order: release a new image first (step 0), then one PR to malevolent-shrine with steps 1–3, then the manual steps 4–5.

## 0. Release an image that includes the changes (this repo)

`auth-service.yml` uses `imagePullPolicy: Pinned`: Shrine keeps running the version it recorded, and the current one predates #22–#24.

1. Release `develop` to `main` (PR, squash) and tag it, e.g. `v0.3.0`. The tag triggers `publish-image.yml`, which pushes `ninjava-auth-service:v0.3.0` (the `runner` stage, Node 22, preloading `Telemetry.js`).
2. After the malevolent-shrine PR is merged: `shrine bump application auth-service -v v0.3.0`, then deploy.

## 1. `appDefinitions/ninjava/auth-service.yml`: environment (required)

Add to `spec.env`:

```yaml
    # Structured JSON logs on stdout (#22). Alloy already ships them to Loki.
    - name: LOG_LEVEL
      value: info
    # OpenTelemetry traces and metrics (#23, #24). Without the endpoint the
    # service starts no SDK and exports nothing.
    - name: OTEL_EXPORTER_OTLP_ENDPOINT
      value: http://observability.alloy:4318
    # The service uses the OTLP/HTTP JSON exporters (@opentelemetry/exporter-*-otlp-http),
    # which Alloy's 4318 receiver accepts. The variable documents it; the exporters
    # do not read it.
    - name: OTEL_EXPORTER_OTLP_PROTOCOL
      value: http/json
    - name: OTEL_SERVICE_NAME
      value: auth-service
    # Alloy turns namespace/name into the Prometheus job: job="ninjava/auth-service",
    # which the dashboard expects.
    - name: OTEL_RESOURCE_ATTRIBUTES
      value: service.namespace=ninjava,deployment.environment=production
    # Optional: 15000 is already the default in the code (Alloy's scrape interval).
    - name: OTEL_METRIC_EXPORT_INTERVAL
      value: "15000"
```

Already in place, no change: `networking.exposeToPlatform: true` (needed to reach `observability.alloy`), `NODE_ENV=production`.

Not needed, despite what the issues say:
- `OTEL_SEMCONV_STABILITY_OPT_IN=http` (#24): the installed `@opentelemetry/instrumentation-http` already emits only the stable `http.server.request.duration`.
- `OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf` (the platform README's example): it would describe a protocol the service does not use.

## 2. `observability/grafana/provisioning/datasources/datasources.yml`: log → trace link (recommended)

The Loki datasource's only derived field matches Traefik's `"TraceId":"…"`. auth-service logs `"trace_id":"…"` (lowercase, from `@opentelemetry/instrumentation-pino`), so add a second derived field under `Loki.jsonData.derivedFields`:

```yaml
        # From an app log line (pino and other OpenTelemetry log correlations
        # write "trace_id"), open its trace.
        - name: trace_id
          matcherType: regex
          matcherRegex: '"trace_id":"(\w+)"'
          datasourceUid: tempo
          url: "$${__value.raw}"
          urlDisplayLabel: View trace
```

The other direction already works: Tempo's `tracesToLogsV2` searches `{container=~".+"} |= "<traceId>"`, and our log lines contain the trace id. This is a platform-wide file: coordinate it with the platform owner.

## 3. `observability/alloy/config.alloy`: trace id as structured metadata (optional)

Same treatment Traefik's access log gets: keep `trace_id` as Loki structured metadata, so it can be filtered without a line search. Add inside `loki.process "containers"`, next to the Traefik `stage.match`:

```alloy
  // auth-service's JSON logs (pino): keep the trace id as structured metadata.
  stage.match {
    selector = "{container=\"ninjava.auth-service\"}"

    stage.json {
      expressions = {
        trace_id = "trace_id",
      }
    }

    stage.structured_metadata {
      values = {
        trace_id = "",
      }
    }
  }
```

Do not turn `trace_id` into a label (unbounded cardinality). The issue calls this optional; step 2 is enough for the link to work.

## 4. Grafana: import the dashboard (manual, after deploy)

The platform provisions datasources only. In Grafana (`https://apps.tail9a6ddb.ts.net/grafana`): **Dashboards → New → Import**, upload [`auth-service-dashboard.json`](auth-service-dashboard.json), pick the `Prometheus` datasource. Defaults: `job=ninjava/auth-service`, `traefik_service=ninjava-auth-service@file`. Check that the Traefik `service` label really is `ninjava-auth-service@file` in Explore (`traefik_service_requests_total`) and change the variable if not.

## 5. Verification after deploy (acceptance criteria still open)

Send requests through the gateway (the Postman collection in `docs/postman/` is enough), then in Grafana:

**Logs (#22)**
- [ ] `{container="ninjava.auth-service"} | json` parses every line, and `| json | res_statusCode >= 500` filters failing requests.
- [ ] A request log line carries `trace_id`, and "View trace" (step 2) opens it in Tempo.

**Traces (#23)**
- [ ] Tempo → Search `service.name = auth-service`: a `POST /auth/login` trace whose root is Traefik's span, with HTTP server → Express → pg → `bcrypt.compare` below it. One trace id end to end.
- [ ] `POST /auth/register` shows the UnitOfWork transaction and the Redis `EXISTS` / `DEL` calls.
- [ ] `auth-service` appears in Tempo's service graph next to `traefik`.
- [ ] One trace of each endpoint has no password, hash, token, invitation code, username or `Authorization` value in any attribute.
- [ ] "Logs for this span" finds the request's log lines.

**Metrics (#24)**
- [ ] `http_server_request_duration_seconds_count{job="ninjava/auth-service"}` exists with `http_route` = `/auth/login`, `/auth/register`, `/invitations`, `/auth/validate`.
- [ ] The metric names match the ones in [README.md](README.md). They were checked against a local `grafana/otel-lgtm`; Alloy's `otelcol.exporter.prometheus` should translate them the same way, but `process_memory_usage` (no `_bytes` locally) is the one to look at. The dashboard's memory panel accepts both.
- [ ] Our RPS for `/auth/login` matches `traefik_service_requests_total` for the service within a few percent (`/health` excluded).
- [ ] Runtime, process and pg pool metrics are visible, and the dashboard imports cleanly.
- [ ] Hitting 50 random unknown paths adds no `http_route` series (one `404` series without a route).
