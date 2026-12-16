'use strict';

// Terraform adapter. Wraps the `terraform` CLI for infrastructure
// destruction and reconstruction (Scenario 6). Real mode runs terraform
// against the dev environment; mock mode simulates the cycle in memory.

const { execFile } = require('child_process');
const path = require('path');

const TF_DIR = process.env.BCDR_TF_DIR
  || path.join(__dirname, '..', '..', 'terraform', 'environments', 'dev');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function terraform(args, { cwd = TF_DIR, timeoutMs = 600000 } = {}) {
  return new Promise((resolve, reject) => {
    execFile('terraform', args, { cwd, timeout: timeoutMs, encoding: 'utf8' }, (err, stdout, stderr) => {
      if (err) {
        err.message = `terraform ${args.join(' ')} failed: ${stderr || err.message}`;
        return reject(err);
      }
      resolve(stdout.trim());
    });
  });
}

// ---- real adapter -----------------------------------------------------------

function createRealAdapter({ logger } = {}) {
  const log = logger || { info() {}, warn() {} };

  async function destroy() {
    log.info('[terraform] running terraform destroy (auto-approve)');
    const out = await terraform(['destroy', '-auto-approve'], { timeoutMs: 900000 });
    return { action: 'destroy', output: out.slice(-500) };
  }

  async function apply() {
    log.info('[terraform] running terraform apply (auto-approve)');
    const out = await terraform(['apply', '-auto-approve'], { timeoutMs: 900000 });
    return { action: 'apply', output: out.slice(-500) };
  }

  async function plan() {
    const out = await terraform(['plan', '-no-color']);
    return { action: 'plan', output: out };
  }

  async function output(name) {
    const out = await terraform(['output', '-raw', name]);
    return out;
  }

  return { mode: 'real', tfDir: TF_DIR, destroy, apply, plan, output };
}

// ---- mock adapter -----------------------------------------------------------

function createMockAdapter({ rebuildMs = 300 } = {}) {
  let destroyed = false;
  let resourceCount = 83;

  async function destroy() {
    destroyed = true;
    resourceCount = 0;
    return { action: 'destroy', output: 'Destroy complete! Resources: 0 remaining.' };
  }

  async function apply() {
    await sleep(rebuildMs);
    destroyed = false;
    resourceCount = 83;
    return { action: 'apply', output: `Apply complete! Resources: ${resourceCount} added, 0 changed, 0 destroyed.` };
  }

  async function plan() {
    return { action: 'plan', output: destroyed ? 'Plan: 83 to add, 0 to change, 0 to destroy.' : 'No changes.' };
  }

  async function output(name) {
    if (name === 'cloudsql_private_ip') return '10.0.0.99';
    if (name === 'gke_endpoint') return '10.100.0.1';
    return '';
  }

  return {
    mode: 'mock', tfDir: TF_DIR, destroy, apply, plan, output,
    _isDestroyed: () => destroyed, _resourceCount: () => resourceCount
  };
}

function createTerraformAdapter({ mock = false, logger, mockOptions } = {}) {
  const useMock = mock || process.env.BCDR_MOCK_TF === '1';
  return useMock ? createMockAdapter(mockOptions) : createRealAdapter({ logger });
}

module.exports = { createTerraformAdapter, createRealAdapter, createMockAdapter };
