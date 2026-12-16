#!/usr/bin/env node
'use strict';

// bcdr CLI — the operator entry point to the controller.
//
//   bcdr simulate pod-failure [--target order-service] [--dry-run] [--json]
//   bcdr report <incident-id> [--json]
//   bcdr validate [--dry-run]
//   bcdr list
//
// --dry-run uses the in-memory mock cluster adapter, so the full chain runs to
// RECOVERED without a real cluster (same as BCDR_MOCK_K8S=1). Drop it (and point
// kubectl at kind or GKE) to drive a real cluster.

const { program } = require('commander');
const { runScenario, consoleLogger } = require('./controller');
const reporter = require('./controller/reporter');
const { createValidator } = require('./controller/validator');
const scenarios = require('./scenarios');

program
  .name('bcdr')
  .description('CloudResilience BCDR controller — coordinate, validate and measure recovery')
  .version('0.1.0');

program
  .command('simulate')
  .argument('<scenario>', `scenario to run (${scenarios.list().join(', ')})`)
  .option('-t, --target <service>', 'target service/deployment')
  .option('--dry-run', 'use the mock cluster adapter (no real cluster)', false)
  .option('--json', 'print the incident as JSON', false)
  .description('inject a fault and run the recovery chain end-to-end')
  .action(async (scenario, opts) => {
    const incident = await runScenario(scenario, {
      target: opts.target,
      mock: opts.dryRun,
      logger: consoleLogger()
    });
    if (opts.json) {
      console.log(JSON.stringify(reporter.toReport(incident), null, 2));
    } else {
      printSummary(incident);
    }
    process.exitCode = incident.state === 'RECOVERED' ? 0 : 1;
  });

program
  .command('report')
  .argument('<incident-id>', 'incident id, e.g. INC-001')
  .option('--json', 'print raw JSON', false)
  .description('print a previously generated incident report')
  .action((incidentId, opts) => {
    const report = reporter.read(incidentId);
    if (opts.json) console.log(JSON.stringify(report, null, 2));
    else printReport(report);
  });

program
  .command('validate')
  .option('--dry-run', 'use the validator stub instead of probing a live stack', false)
  .description('run the 5-level application validator against a running stack')
  .action(async (opts) => {
    const validator = createValidator({ stub: opts.dryRun, logger: consoleLogger() });
    const app = await validator.validateApplication();
    const biz = await validator.validateBusinessTransaction();
    const ok = app.status === 'PASS' && biz.status === 'PASS';
    console.log(JSON.stringify({ application: app, business: biz, status: ok ? 'PASS' : 'FAIL' }, null, 2));
    process.exitCode = ok ? 0 : 1;
  });

program
  .command('list')
  .description('list available scenarios')
  .action(() => {
    console.log(scenarios.list().join('\n'));
  });

function printSummary(incident) {
  const m = incident.metrics || {};
  console.log('');
  console.log(`  incident : ${incident.incident_id}`);
  console.log(`  scenario : ${incident.scenario}  →  class ${incident.classification?.class}`);
  console.log(`  policy   : ${incident.policy} (${incident.runbook})`);
  console.log(`  state    : ${incident.state}${incident.failure_reason ? '  — ' + incident.failure_reason : ''}`);
  console.log(`  detection: ${fmt(m.detection_seconds)} s   infra: ${fmt(m.infra_ready_seconds)} s   RTO: ${fmt(m.rto_seconds)} s`);
  console.log(`  downtime : ${fmt(m.downtime_seconds)} s   RPO: ${fmt(m.rpo_seconds)} s   data-loss: ${m.data_loss?.count ?? 'n/a'} (${m.data_loss?.classification || 'n/a'})`);
  console.log('  steps    :');
  for (const s of incident.steps || []) {
    console.log(`    ${s.status === 'PASS' ? 'PASS' : 'FAIL'}  ${s.name.padEnd(28)} ${String(s.duration_ms ?? '').padStart(6)} ms${s.error ? '  ' + s.error : ''}`);
  }
  console.log(`  report   : ${incident.report_path}`);
}

program
  .command('summary')
  .description('print a comparison table of all incident reports')
  .option('--csv', 'output as CSV instead of a table', false)
  .action((opts) => {
    const fs = require('fs');
    const path = require('path');
    const dir = reporter.REPORTS_DIR;
    const files = fs.readdirSync(dir).filter((f) => /^INC-\d+\.json$/.test(f)).sort();
    if (files.length === 0) { console.log('No reports found.'); return; }

    const reports = files.map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')));
    if (opts.csv) {
      console.log(reporter.CSV_HEADER);
      for (const r of reports) console.log(reporter.toCsvRow({ ...r, metrics: r, classification: { class: r.failure_class } }));
      return;
    }

    const pad = (s, n) => String(s).padEnd(n);
    const rpad = (s, n) => String(s).padStart(n);
    console.log('');
    console.log(`  ${pad('ID', 10)} ${pad('Scenario', 18)} ${pad('Class', 20)} ${pad('State', 18)} ${rpad('Detect', 8)} ${rpad('Infra', 8)} ${rpad('RTO', 8)} ${rpad('Down', 8)} ${rpad('RPO', 8)} ${pad('DataLoss', 16)}`);
    console.log(`  ${'-'.repeat(10)} ${'-'.repeat(18)} ${'-'.repeat(20)} ${'-'.repeat(18)} ${'-'.repeat(8)} ${'-'.repeat(8)} ${'-'.repeat(8)} ${'-'.repeat(8)} ${'-'.repeat(8)} ${'-'.repeat(16)}`);
    for (const r of reports) {
      console.log(`  ${pad(r.incident_id, 10)} ${pad(r.scenario, 18)} ${pad(r.failure_class, 20)} ${pad(r.state, 18)} ${rpad(fmt(r.detection_seconds), 8)} ${rpad(fmt(r.infra_ready_seconds), 8)} ${rpad(fmt(r.rto_seconds), 8)} ${rpad(fmt(r.downtime_seconds), 8)} ${rpad(fmt(r.rpo_seconds), 8)} ${pad(r.data_loss?.classification || 'n/a', 16)}`);
    }
    console.log('');
  });

function printReport(r) {
  console.log(`${r.incident_id}  ${r.scenario} → ${r.failure_class}  [${r.state}]`);
  console.log(`  policy ${r.policy} (${r.runbook})`);
  console.log(`  detection ${fmt(r.detection_seconds)} s · RTO ${fmt(r.rto_seconds)} s · downtime ${fmt(r.downtime_seconds)} s`);
  if (r.rpo_seconds !== null) console.log(`  RPO ${fmt(r.rpo_seconds)} s · data loss: ${r.data_loss?.count ?? 'n/a'} (${r.data_loss?.classification || 'n/a'})`);
  for (const s of r.steps || []) {
    console.log(`  ${s.status === 'PASS' ? 'PASS' : 'FAIL'}  ${s.name}`);
  }
}

const fmt = (v) => (v === null || v === undefined ? 'n/a' : v);

program.parseAsync(process.argv).catch((err) => {
  console.error(`bcdr: ${err.message}`);
  process.exitCode = 1;
});
