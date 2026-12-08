'use strict';

// Controller orchestrator: ties detector → classifier → policy → executor
// together around one incident, with the Tracker recording every transition and
// the reporter writing the result. This is what `bcdr simulate` calls.
//
//   inject fault → detect → classify → resolve policy/runbook → execute runbook
//   → compute metrics → write report

const detector = require('./detector');
const classifier = require('./classifier');
const policy = require('./policy');
const metrics = require('./metrics');
const reporter = require('./reporter');
const { Tracker, STATES } = require('./tracker');
const { createExecutor } = require('./executor');
const { createValidator } = require('./validator');
const { createKubernetesAdapter } = require('../adapters/kubernetes');
const scenarios = require('../scenarios');

// opts: { target, mock, logger, reportsDir, adapter, validator }
async function runScenario(scenarioName, opts = {}) {
  const log = opts.logger || consoleLogger();
  const scenario = scenarios.get(scenarioName);
  const target = opts.target || scenario.defaultTarget;

  const adapter = opts.adapter || createKubernetesAdapter({ mock: opts.mock, logger: log });
  // Real runs get the real 5-level validator; mock/dry-run keeps the PASS stub
  // (there is no live stack to probe). The adapter feeds level-1 infrastructure.
  const validator = opts.validator
    || createValidator({ stub: opts.mock, logger: log, adapter, baseUrls: opts.baseUrls });
  const executor = createExecutor({ logger: log });

  log.info(`[${scenarioName}] adapter=${adapter.mode} target=${target} ns=${adapter.namespace}`);

  // 1. Inject the fault. The injector records the failure moment (t_failure).
  const injection = await scenario.inject({ adapter, target, logger: log });
  log.info(`[${scenarioName}] fault injected: ${JSON.stringify(injection.detail)}`);

  // 2. Detector creates the incident.
  const incident = detector.detect({
    scenario: scenarioName,
    resource: target,
    failure: scenario.failure,
    failureAt: injection.failureAt,
    reportsDir: opts.reportsDir,
    // Each scenario contributes its own distinguishing signal (pod_not_ready /
    // node_not_ready / bad_revision) so the classifier routes it correctly.
    signals: { failure: scenario.failure, resource: target, ...(scenario.signals || { pod_not_ready: true }) }
  });
  const tracker = new Tracker(incident);
  log.info(`[${scenarioName}] ${incident.incident_id} detected`);

  const ctx = { incident, tracker, adapter, validator, target };

  try {
    // 3. Classify.
    const classification = classifier.classify(incident.signals);
    incident.classification = classification;
    tracker.transition(STATES.CLASSIFIED);
    log.info(`[${scenarioName}] classified: ${classification.class} (${classification.why})`);

    // 4. Resolve policy → runbook.
    const resolved = policy.resolve(classification.class);
    incident.policy = resolved.mechanism;
    incident.runbook = resolved.runbookName;
    tracker.transition(STATES.RECOVERY_STARTED);
    log.info(`[${scenarioName}] policy=${resolved.mechanism} runbook=${resolved.runbookName}`);

    // 5. Execute the runbook (drives RECOVERING → VALIDATING → RECOVERED).
    await executor.run(resolved.runbook, ctx);
  } catch (err) {
    log.error(`[${scenarioName}] controller error: ${err.message}`);
    tracker.fail(err.message);
  }

  // 6. Metrics + report (always written, success or failure).
  incident.metrics = metrics.compute(incident, ctx);
  const reportPath = reporter.write(incident, { dir: opts.reportsDir });
  incident.report_path = reportPath;
  log.info(`[${scenarioName}] ${incident.incident_id} → ${incident.state} | report ${reportPath}`);

  return incident;
}

function consoleLogger() {
  const stamp = () => new Date().toISOString().slice(11, 23);
  return {
    info: (m) => console.log(`${stamp()}  INFO  ${m}`),
    warn: (m) => console.log(`${stamp()}  WARN  ${m}`),
    error: (m) => console.error(`${stamp()}  ERROR ${m}`)
  };
}

module.exports = { runScenario, consoleLogger };
