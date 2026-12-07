'use strict';

// Policy layer: failure class → runbook. Loads policy.yaml (the policy table)
// and the referenced runbook YAML from disk. Pure apart from reading those two
// config files, so the loaded objects can be asserted in tests.

const fs = require('fs');
const path = require('path');
const yaml = require('js-yaml');

const POLICY_DIR = path.join(__dirname, '..', 'policy');
const RUNBOOK_DIR = path.join(__dirname, '..', 'runbooks');

function loadPolicyTable(file = path.join(POLICY_DIR, 'policy.yaml')) {
  const doc = yaml.load(fs.readFileSync(file, 'utf8'));
  if (!doc || !doc.policies) {
    throw new Error(`policy table ${file} has no "policies" map`);
  }
  return doc;
}

function loadRunbook(name, dir = RUNBOOK_DIR) {
  const file = path.join(dir, name);
  if (!fs.existsSync(file)) {
    throw new Error(`runbook not found: ${name} (expected at ${file})`);
  }
  const runbook = yaml.load(fs.readFileSync(file, 'utf8'));
  runbook.name = name;
  // Normalise steps to objects: { name, params, timeout_seconds, retries, on_failure }.
  runbook.steps = (runbook.steps || []).map((step) =>
    typeof step === 'string' ? { name: step } : step
  );
  return runbook;
}

// failureClass -> { mechanism, runbook (parsed) }. Throws if the class is not in
// the policy table, or its runbook does not exist on disk yet.
function resolve(failureClass, { policyTable = loadPolicyTable() } = {}) {
  const entry = policyTable.policies[failureClass];
  if (!entry) {
    throw new Error(`no policy for failure class ${failureClass}`);
  }
  return {
    mechanism: entry.mechanism,
    runbookName: entry.runbook,
    runbook: loadRunbook(entry.runbook)
  };
}

module.exports = { resolve, loadPolicyTable, loadRunbook, POLICY_DIR, RUNBOOK_DIR };
