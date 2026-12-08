'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { runScenario } = require('../controller');
const scenarios = require('../scenarios');

const silent = { info() {}, warn() {}, error() {} };

describe('scenario registry', () => {
  test('lists the three implemented scenarios (dash form)', () => {
    const list = scenarios.list();
    expect(list).toEqual(expect.arrayContaining(['pod-failure', 'node-failure', 'bad-deployment']));
  });

  test('get() accepts both dash and underscore forms', () => {
    expect(scenarios.get('node-failure').failure).toBe('node_failure');
    expect(scenarios.get('bad_deployment').failure).toBe('bad_deployment');
  });
});

describe('Scenario 2 — node failure (mock cluster)', () => {
  let reportsDir;
  beforeEach(() => { reportsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bcdr-node-')); });
  afterEach(() => { fs.rmSync(reportsDir, { recursive: true, force: true }); });

  test('walks to RECOVERED via Kubernetes rescheduling', async () => {
    const incident = await runScenario('node-failure', { mock: true, logger: silent, reportsDir });

    expect(incident.state).toBe('RECOVERED');
    expect(incident.classification.class).toBe('NODE_FAILURE');
    expect(incident.policy).toBe('kubernetes_rescheduling');
    expect(incident.runbook).toBe('node_failure.yaml');
    expect(incident.steps.every((s) => s.status === 'PASS')).toBe(true);
    expect(incident.steps.map((s) => s.name)).toEqual([
      'verify_failure', 'allow_kubernetes_recovery', 'wait_for_pod_ready',
      'validate_application', 'validate_business_transaction', 'record_metrics'
    ]);
    expect(typeof incident.metrics.rto_seconds).toBe('number');
  });
});

describe('Scenario 3 — bad deployment (mock cluster)', () => {
  let reportsDir;
  beforeEach(() => { reportsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bcdr-bad-')); });
  afterEach(() => { fs.rmSync(reportsDir, { recursive: true, force: true }); });

  test('walks to RECOVERED via a Kubernetes rollback', async () => {
    const incident = await runScenario('bad-deployment', { mock: true, logger: silent, reportsDir });

    expect(incident.state).toBe('RECOVERED');
    expect(incident.classification.class).toBe('BAD_DEPLOYMENT');
    expect(incident.policy).toBe('kubernetes_rollback');
    expect(incident.runbook).toBe('bad_deployment.yaml');
    expect(incident.steps.map((s) => s.name)).toContain('rollback_deployment');
    const rollback = incident.steps.find((s) => s.name === 'rollback_deployment');
    expect(rollback.status).toBe('PASS');
    expect(incident.steps.every((s) => s.status === 'PASS')).toBe(true);
    expect(fs.existsSync(incident.report_path)).toBe(true);
  });
});
