# Pending changes in malevolent-shrine (issues #22, #23, #24, #25)

The auth-service side of logging (#22), tracing (#23), metrics (#24) and business metrics and alerts (#25) is done in this repo. The platform side lives in [`CarlosHPlata/malevolent-shrine`](https://github.com/CarlosHPlata/malevolent-shrine) and **has not been applied yet**. This file collects every change it needs, checked against that repo's `main` (its README "Observability" section, `appDefinitions/ninjava/auth-service.yml`, `observability/alloy/config.alloy` and `observability/grafana/provisioning/datasources/datasources.yml`).

Order:
1. Release a new image (step 0).
2. One PR to malevolent-shrine with steps 1–3 and 4b.
3. The manual steps 4 and 5.

## 0. Release an image that includes the changes (this repo)

`auth-service.yml` uses `imagePullPolicy: Pinned`: Shrine keeps running the version it recorded, and the current one predates #22–#25.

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

The dashboard includes the "Business" row (#25). If an earlier version was already imported, import it again and choose **Overwrite**: the uid is the same, `ninjava-auth-service`.

The platform provisions datasources only. In Grafana (`https://apps.tail9a6ddb.ts.net/grafana`): **Dashboards → New → Import**, upload [`auth-service-dashboard.json`](auth-service-dashboard.json), pick the `Prometheus` datasource. Defaults: `job=ninjava/auth-service`, `traefik_service=ninjava-auth-service@file`. Check that the Traefik `service` label really is `ninjava-auth-service@file` in Explore (`traefik_service_requests_total`) and change the variable if not.

## 4b. `observability/grafana/provisioning/alerting/`: alert rules (#25)

Copy [`auth-service-alerts.yml`](auth-service-alerts.yml) to `observability/grafana/provisioning/alerting/auth-service-alerts.yml`. Grafana 12.2 mounts the whole `./grafana/provisioning` directory, so `docker-compose.yml` needs no change. Restart Grafana (`docker restart observability.grafana`) so it loads the rules.

What it creates:
- three rules in the folder `ninjava`, group `auth-service`, on the datasource uid `prometheus` (the one `datasources.yml` already defines)
- labels `team=ninjava`, `service=auth-service` and `severity` (`critical` or `warning`)

Provisioned rules cannot be edited from the UI. To change them, edit `auth-service/scripts/generate-dashboard.js` in this repo, run `npm run dashboard` and copy the file again.

**Notifications are pending.** The platform has no contact point, so the rules show in **Alerting → Alert rules** and fire there, but notify nobody. Agree with the platform owner on a channel (Discord, Slack, email...). Then add a contact point and a notification policy that routes `team=ninjava` to it, in the same `alerting/` directory or in the UI. This is a platform-wide decision, so it is not part of this file.

The rules depend on the metric names, which were checked against a local `grafana/otel-lgtm`. If Alloy translates them differently (step 5), regenerate them with the right names.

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

**Business metrics and alerts (#25)**
- [ ] Explore → `{job="ninjava/auth-service", __name__=~"auth_.*"}` lists the metrics in [README.md](README.md#business-and-resilience-metrics-issue-25) with the same names (`auth_login_attempts_total`, `auth_invitation_redemption_age_seconds_bucket`, ...). After the Postman flow, `auth_login_attempts_total` has `outcome` = `success` and `invalid_credentials`.
- [ ] `auth_dependency_circuit_state` is 0 for `postgres` and `redis`.
- [ ] The "Business" row of the dashboard shows data.
- [ ] **Alerting → Alert rules → ninjava → auth-service** lists the three rules as Normal (no errors in their health).
- [ ] Resilience drill, at a quiet time: `docker stop` the Redis container that auth-service uses, then send a few `POST /invitations` (they answer 503). `auth_dependency_circuit_state{dependency="redis"}` reaches 2, and after about 2 minutes "auth-service: store circuit open" is Firing for `redis`. Start Redis again and send one more request: the gauge goes back to 0 and the alert resolves. Skip it if the Redis instance is shared and cannot be stopped.
