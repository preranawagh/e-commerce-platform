'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { runScenario } = require('../controller');

const silent = { info() {}, warn() {}, error() {} };

describe('controller end-to-end (mock cluster)', () => {
  let reportsDir;
  beforeEach(() => {
    reportsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bcdr-reports-'));
  });
  afterEach(() => {
    fs.rmSync(reportsDir, { recursive: true, force: true });
  });

  test('pod-failure walks to RECOVERED and writes a report', async () => {
    const incident = await runScenario('pod-failure', { mock: true, logger: silent, reportsDir });

    expect(incident.state).toBe('RECOVERED');
    expect(incident.classification.class).toBe('POD_FAILURE');
    expect(incident.policy).toBe('kubernetes_self_healing');
    expect(incident.runbook).toBe('pod_failure.yaml');
    expect(incident.steps).toHaveLength(6);
    expect(incident.steps.every((s) => s.status === 'PASS')).toBe(true);

    // metrics: timestamps present, RTO computed, RPO/downtime deferred to P8
    expect(incident.metrics.timestamps.t_failure).toBeDefined();
    expect(incident.metrics.timestamps.t_business_ok).toBeDefined();
    expect(typeof incident.metrics.rto_seconds).toBe('number');
    expect(incident.metrics.rpo_seconds).toBeNull();

    // report file exists and round-trips
    expect(fs.existsSync(incident.report_path)).toBe(true);
    const report = JSON.parse(fs.readFileSync(incident.report_path, 'utf8'));
    expect(report.state).toBe('RECOVERED');
    expect(report.failure_class).toBe('POD_FAILURE');
    expect(report.validation.business).toBe('PASS');
  });

  test('incident ids increment within a reports dir', async () => {
    const a = await runScenario('pod-failure', { mock: true, logger: silent, reportsDir });
    const b = await runScenario('pod-failure', { mock: true, logger: silent, reportsDir });
    expect(a.incident_id).toBe('INC-001');
    expect(b.incident_id).toBe('INC-002');
  });
});
