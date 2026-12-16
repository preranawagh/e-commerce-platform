'use strict';

// Scenario registry. All 6 failure scenarios from the blueprint (§23).
// Scenarios 1–3 use the Kubernetes adapter; scenarios 4–5 use Cloud SQL;
// scenario 6 uses Terraform. Each exports { name, failure, defaultTarget,
// signals, inject }.

const podFailure = require('./pod_failure');
const nodeFailure = require('./node_failure');
const badDeployment = require('./bad_deployment');
const dbFailure = require('./db_failure');
const dataCorruption = require('./data_corruption');
const infrastructureFailure = require('./infrastructure_failure');

const REGISTRY = {
  [podFailure.name]: podFailure,
  [nodeFailure.name]: nodeFailure,
  [badDeployment.name]: badDeployment,
  [dbFailure.name]: dbFailure,
  [dataCorruption.name]: dataCorruption,
  [infrastructureFailure.name]: infrastructureFailure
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
