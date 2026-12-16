'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { runScenario } = require('../controller');
const scenarios = require('../scenarios');

const silent = { info() {}, warn() {}, error() {} };

describe('scenario registry (all 6)', () => {
  test('lists all six scenarios', () => {
    const list = scenarios.list();
    expect(list).toEqual(expect.arrayContaining([
      'pod-failure', 'node-failure', 'bad-deployment',
      'db-failure', 'data-corruption', 'infrastructure-failure'
    ]));
    expect(list.length).toBe(6);
  });

  test('get() accepts dash and underscore forms for new scenarios', () => {
    expect(scenarios.get('db-failure').failure).toBe('db_failure');
    expect(scenarios.get('data_corruption').failure).toBe('data_corruption');
    expect(scenarios.get('infrastructure-failure').failure).toBe('infrastructure_failure');
  });
});

describe('Scenario 4 — DB availability failure (mock)', () => {
  let reportsDir;
  beforeEach(() => { reportsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bcdr-db-')); });
  afterEach(() => { fs.rmSync(reportsDir, { recursive: true, force: true }); });

  test('walks to RECOVERED via Cloud SQL HA failover', async () => {
    const incident = await runScenario('db-failure', { mock: true, logger: silent, reportsDir });

    expect(incident.state).toBe('RECOVERED');
    expect(incident.classification.class).toBe('DB_AVAILABILITY_FAILURE');
    expect(incident.policy).toBe('cloudsql_ha_failover');
    expect(incident.runbook).toBe('db_failure.yaml');
    expect(incident.steps.every((s) => s.status === 'PASS')).toBe(true);
    expect(incident.steps.map((s) => s.name)).toEqual([
      'trigger_cloudsql_failover', 'wait_for_db_ready', 'wait_for_pod_ready',
      'validate_application', 'validate_business_transaction', 'record_metrics'
    ]);
    expect(typeof incident.metrics.rto_seconds).toBe('number');
  });

  test('report JSON file is written', async () => {
    const incident = await runScenario('db-failure', { mock: true, logger: silent, reportsDir });
    expect(fs.existsSync(incident.report_path)).toBe(true);
    const report = JSON.parse(fs.readFileSync(incident.report_path, 'utf8'));
    expect(report.failure_class).toBe('DB_AVAILABILITY_FAILURE');
  });
});

describe('Scenario 5 — Data corruption / PITR (mock)', () => {
  let reportsDir;
  beforeEach(() => { reportsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bcdr-pitr-')); });
  afterEach(() => { fs.rmSync(reportsDir, { recursive: true, force: true }); });

  test('walks to RECOVERED via PITR clone + repoint', async () => {
    const incident = await runScenario('data-corruption', { mock: true, logger: silent, reportsDir });

    expect(incident.state).toBe('RECOVERED');
    expect(incident.classification.class).toBe('DATA_CORRUPTION');
    expect(incident.policy).toBe('cloudsql_pitr_restore');
    expect(incident.runbook).toBe('data_restore.yaml');
    expect(incident.steps.every((s) => s.status === 'PASS')).toBe(true);
    expect(incident.steps.map((s) => s.name)).toEqual([
      'pitr_restore', 'repoint_db_connection', 'wait_for_pod_ready',
      'validate_application', 'validate_business_transaction', 'record_metrics'
    ]);

    const pitrStep = incident.steps.find((s) => s.name === 'pitr_restore');
    expect(pitrStep.result.clone).toContain('pitr-restore');
  });
});

describe('Scenario 6 — Infrastructure loss (mock)', () => {
  let reportsDir;
  beforeEach(() => { reportsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bcdr-infra-')); });
  afterEach(() => { fs.rmSync(reportsDir, { recursive: true, force: true }); });

  test('walks to RECOVERED via terraform reconstruction', async () => {
    const incident = await runScenario('infrastructure-failure', { mock: true, logger: silent, reportsDir });

    expect(incident.state).toBe('RECOVERED');
    expect(incident.classification.class).toBe('INFRASTRUCTURE_FAILURE');
    expect(incident.policy).toBe('terraform_reconstruction');
    expect(incident.runbook).toBe('infrastructure_failure.yaml');
    expect(incident.steps.every((s) => s.status === 'PASS')).toBe(true);
    expect(incident.steps.map((s) => s.name)).toEqual([
      'terraform_apply', 'deploy_application', 'wait_for_pod_ready',
      'validate_application', 'validate_business_transaction', 'record_metrics'
    ]);

    const tfStep = incident.steps.find((s) => s.name === 'terraform_apply');
    expect(tfStep.result.action).toBe('apply');
  });

  test('Markdown report is generated', async () => {
    const incident = await runScenario('infrastructure-failure', { mock: true, logger: silent, reportsDir });
    const mdFile = incident.report_path.replace('.json', '.md');
    expect(fs.existsSync(mdFile)).toBe(true);
    const md = fs.readFileSync(mdFile, 'utf8');
    expect(md).toContain('INFRASTRUCTURE_FAILURE');
    expect(md).toContain('terraform_reconstruction');
  });
});
