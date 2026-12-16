'use strict';

// Cloud SQL adapter. Wraps the `gcloud` CLI the same way the Kubernetes adapter
// wraps `kubectl`. Real mode talks to GCP; mock mode simulates Cloud SQL HA
// failover and PITR in memory for --dry-run / CI.

const { execFile } = require('child_process');

const PROJECT = process.env.BCDR_GCP_PROJECT || 'cloudresilience-dev';
const INSTANCE = process.env.BCDR_CLOUDSQL_INSTANCE || 'cloudresilience-pg';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function gcloud(args, { timeoutMs = 120000 } = {}) {
  const env = { ...process.env };
  if (!env.CLOUDSDK_PYTHON) {
    env.CLOUDSDK_PYTHON = 'C:/Users/waghp/AppData/Local/Google/Cloud SDK/google-cloud-sdk/platform/bundledpython/python.exe';
  }
  return new Promise((resolve, reject) => {
    execFile('gcloud', [...args, '--project', PROJECT, '--format=json'], { timeout: timeoutMs, encoding: 'utf8', env }, (err, stdout, stderr) => {
      if (err) {
        err.message = `gcloud ${args.join(' ')} failed: ${stderr || err.message}`;
        return reject(err);
      }
      try { resolve(JSON.parse(stdout)); } catch { resolve(stdout.trim()); }
    });
  });
}

// ---- real adapter -----------------------------------------------------------

function createRealAdapter({ logger } = {}) {
  const log = logger || { info() {}, warn() {} };

  async function getInstance() {
    const result = await gcloud(['sql', 'instances', 'describe', INSTANCE]);
    return {
      name: result.name,
      state: result.state,
      region: result.region,
      availabilityType: result.settings?.availabilityType,
      activationPolicy: result.settings?.activationPolicy
    };
  }

  async function triggerFailover() {
    log.info(`[cloudsql] triggering HA failover on ${INSTANCE}`);
    await gcloud(['sql', 'instances', 'failover', INSTANCE, '--quiet'], { timeoutMs: 300000 });
    return { instance: INSTANCE, action: 'failover' };
  }

  async function waitForRunning(timeoutSeconds = 600) {
    const deadline = Date.now() + timeoutSeconds * 1000;
    while (Date.now() < deadline) {
      const inst = await getInstance();
      if (inst.state === 'RUNNABLE') return { ready: true, instance: inst };
      await sleep(5000);
    }
    return { ready: false, timedOut: true };
  }

  async function clonePitr(targetInstance, pointInTime) {
    log.info(`[cloudsql] cloning ${INSTANCE} to ${targetInstance} at ${pointInTime}`);
    await gcloud([
      'sql', 'instances', 'clone', INSTANCE, targetInstance,
      '--point-in-time', pointInTime, '--quiet'
    ], { timeoutMs: 600000 });
    return { source: INSTANCE, clone: targetInstance, pointInTime };
  }

  async function getConnectionIp(instanceName = INSTANCE) {
    const result = await gcloud(['sql', 'instances', 'describe', instanceName || INSTANCE]);
    const ip = (result.ipAddresses || []).find((a) => a.type === 'PRIVATE');
    return ip ? ip.ipAddress : null;
  }

  async function deleteInstance(instanceName) {
    log.info(`[cloudsql] deleting instance ${instanceName}`);
    await gcloud(['sql', 'instances', 'delete', instanceName, '--quiet'], { timeoutMs: 300000 });
    return { deleted: instanceName };
  }

  return {
    mode: 'real', project: PROJECT, instance: INSTANCE,
    getInstance, triggerFailover, waitForRunning, clonePitr, getConnectionIp, deleteInstance
  };
}

// ---- mock adapter -----------------------------------------------------------

function createMockAdapter({ recoverMs = 200 } = {}) {
  let state = 'RUNNABLE';
  let failoverCount = 0;
  const clones = [];

  async function getInstance() {
    return {
      name: INSTANCE, state, region: 'asia-south1',
      availabilityType: 'REGIONAL', activationPolicy: state === 'RUNNABLE' ? 'ALWAYS' : 'NEVER'
    };
  }

  async function triggerFailover() {
    failoverCount++;
    state = 'MAINTENANCE';
    setTimeout(() => { state = 'RUNNABLE'; }, recoverMs);
    return { instance: INSTANCE, action: 'failover' };
  }

  async function waitForRunning() {
    await sleep(recoverMs + 50);
    state = 'RUNNABLE';
    return { ready: true, instance: await getInstance() };
  }

  async function clonePitr(targetInstance, pointInTime) {
    clones.push({ target: targetInstance, pointInTime });
    return { source: INSTANCE, clone: targetInstance, pointInTime };
  }

  async function getConnectionIp() {
    return '10.0.0.99';
  }

  async function deleteInstance(instanceName) {
    return { deleted: instanceName };
  }

  return {
    mode: 'mock', project: PROJECT, instance: INSTANCE,
    getInstance, triggerFailover, waitForRunning, clonePitr, getConnectionIp, deleteInstance,
    _clones: () => clones, _failoverCount: () => failoverCount
  };
}

function createCloudSqlAdapter({ mock = false, logger, mockOptions } = {}) {
  const useMock = mock || process.env.BCDR_MOCK_CLOUDSQL === '1';
  return useMock ? createMockAdapter(mockOptions) : createRealAdapter({ logger });
}

module.exports = { createCloudSqlAdapter, createRealAdapter, createMockAdapter };
