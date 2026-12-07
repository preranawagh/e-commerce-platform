'use strict';

// Scenario registry. Phase 6 ships Scenario 1 (pod failure). Scenarios 2–6
// (node failure, bad deployment, DB failover, data corruption/PITR, infra loss)
// register here in Phase 9 — each exporting { name, failure, defaultTarget, inject }.

const podFailure = require('./pod_failure');

const REGISTRY = {
  [podFailure.name]: podFailure
};

// Accept both 'pod_failure' and the CLI-friendly 'pod-failure'.
function get(name) {
  const key = String(name || '').replace(/-/g, '_');
  const scenario = REGISTRY[key];
  if (!scenario) {
    throw new Error(`unknown scenario "${name}". Available: ${list().join(', ')}`);
  }
  return scenario;
}

function list() {
  return Object.keys(REGISTRY).map((k) => k.replace(/_/g, '-'));
}

module.exports = { get, list, REGISTRY };
