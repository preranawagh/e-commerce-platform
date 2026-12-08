'use strict';

// Scenario registry. Scenario 1 (pod failure), Scenario 2 (node failure) and
// Scenario 3 (bad deployment) are implemented and run on the Kubernetes-mechanism
// path (mock/dry-run or a real cluster). Scenarios 4–6 (DB failover, data
// corruption/PITR, infra loss) need the cloud and register here later.
// Each scenario exports { name, failure, defaultTarget, signals, inject }.

const podFailure = require('./pod_failure');
const nodeFailure = require('./node_failure');
const badDeployment = require('./bad_deployment');

const REGISTRY = {
  [podFailure.name]: podFailure,
  [nodeFailure.name]: nodeFailure,
  [badDeployment.name]: badDeployment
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
