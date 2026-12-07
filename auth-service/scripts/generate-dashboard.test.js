const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const YAML = require('yaml');

const {
  buildDashboard,
  buildAlertRules,
  renderDashboard,
  renderAlertRules,
  DASHBOARD_FILE,
  ALERTS_FILE,
} = require('./generate-dashboard');

// Issues #24 and #25: the dashboard and the alert rules are generated. Editing
// the committed files by hand, or the script without regenerating, fails here.
// core.autocrlf may check the files out with CRLF on Windows.
const read = (file) => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');

describe('generate-dashboard', () => {
  test('el dashboard commiteado coincide con el generado (npm run dashboard)', () => {
    assert.equal(read(DASHBOARD_FILE), renderDashboard());
  });

  test('las reglas de alerta commiteadas coinciden con las generadas (npm run dashboard)', () => {
    assert.equal(read(ALERTS_FILE), renderAlertRules());
  });

  test('cada panel tiene un id único y todas las consultas filtran por job', () => {
    const { panels } = buildDashboard();
    const ids = panels.map((panel) => panel.id);
    assert.equal(new Set(ids).size, ids.length);

    const exprs = panels.flatMap((panel) => panel.targets ?? []).map((target) => target.expr);
    for (const expr of exprs.filter((e) => e.includes('auth_'))) {
      assert.match(expr, /job="\$job"/, expr);
    }
  });

  test('la fila Business cubre cada métrica de negocio', () => {
    const exprs = JSON.stringify(buildDashboard().panels);
    for (const metric of [
      'auth_login_attempts_total',
      'auth_registrations_total',
      'auth_invitations_generated_total',
      'auth_invitation_redemption_age_seconds',
      'auth_tokens_issued_total',
      'auth_token_validations_total',
      'auth_rate_limited_total',
      'auth_staff_guard_rejections_total',
      'auth_password_hash_duration_seconds',
      'auth_dependency_circuit_state',
      'auth_dependency_retries_total',
      'auth_dependency_fallbacks_total',
    ]) {
      assert.ok(exprs.includes(metric), metric);
    }
  });

  test('tres alertas provisionables, sin notificación y en OK sin datos', () => {
    const rules = YAML.parse(renderAlertRules()).groups[0].rules;
    assert.deepEqual(buildAlertRules().groups[0].rules, rules);
    assert.deepEqual(rules.map((rule) => rule.uid), [
      'ninjava-auth-circuit-open',
      'ninjava-auth-credential-stuffing',
      'ninjava-auth-logins-unavailable',
    ]);
    for (const rule of rules) {
      assert.equal(rule.noDataState, 'OK');
      assert.equal(rule.data[0].datasourceUid, 'prometheus');
      assert.match(rule.data[0].model.expr, /job="ninjava\/auth-service"/);
      assert.equal(rule.notification_settings, undefined);
    }
  });
});
