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
  console.log(`  detection: ${fmt(m.detection_seconds)} s   RTO: ${fmt(m.rto_seconds)} s`);
  console.log('  steps    :');
  for (const s of incident.steps || []) {
    console.log(`    ${s.status === 'PASS' ? 'PASS' : 'FAIL'}  ${s.name.padEnd(28)} ${String(s.duration_ms ?? '').padStart(6)} ms${s.error ? '  ' + s.error : ''}`);
  }
  console.log(`  report   : ${incident.report_path}`);
}

function printReport(r) {
  console.log(`${r.incident_id}  ${r.scenario} → ${r.failure_class}  [${r.state}]`);
  console.log(`  policy ${r.policy} (${r.runbook})`);
  console.log(`  detection ${fmt(r.detection_seconds)} s · RTO ${fmt(r.rto_seconds)} s`);
  for (const s of r.steps || []) {
    console.log(`  ${s.status === 'PASS' ? 'PASS' : 'FAIL'}  ${s.name}`);
  }
}

const fmt = (v) => (v === null || v === undefined ? 'n/a' : v);

program.parseAsync(process.argv).catch((err) => {
  console.error(`bcdr: ${err.message}`);
  process.exitCode = 1;
});
