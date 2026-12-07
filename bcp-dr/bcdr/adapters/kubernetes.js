'use strict';

// Thin wrapper around the real recovery mechanism (Kubernetes). It OBSERVES and
// NUDGES — it never reimplements self-healing (ground rule 2). All cluster access
// goes through the `kubectl` CLI (same approach as scripts/k8s-baseline.js), so
// it works against whatever context kubectl is pointed at (kind or GKE) with no
// extra client library.
//
// A mock adapter with the identical interface lets the whole controller chain
// run to RECOVERED without a cluster (BCDR_MOCK_K8S=1 or `--dry-run`), which is
// what unit tests and CI use.

const { execFile } = require('child_process');

const NS = process.env.BCDR_NAMESPACE || 'cloudresilience';
const NAME_LABEL = 'app.kubernetes.io/name';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function kubectl(args, { timeoutMs = 20000 } = {}) {
  return new Promise((resolve, reject) => {
    execFile('kubectl', ['-n', NS, ...args], { timeout: timeoutMs, encoding: 'utf8' }, (err, stdout, stderr) => {
      if (err) {
        err.message = `kubectl ${args.join(' ')} failed: ${stderr || err.message}`;
        return reject(err);
      }
      resolve(stdout.trim());
    });
  });
}

// ---- real adapter ---------------------------------------------------------

function createRealAdapter({ logger } = {}) {
  const log = logger || { info() {}, warn() {} };

  async function listPods(app) {
    const out = await kubectl(['get', 'pods', '-l', `${NAME_LABEL}=${app}`, '-o', 'json']);
    return JSON.parse(out).items.map((p) => ({
      name: p.metadata.name,
      node: p.spec.nodeName,
      deleting: Boolean(p.metadata.deletionTimestamp),
      phase: p.status.phase,
      ready: (p.status.conditions || []).some((c) => c.type === 'Ready' && c.status === 'True')
    }));
  }

  async function getDeployment(name) {
    const out = await kubectl(['get', 'deployment', name, '-o', 'json']);
    const d = JSON.parse(out);
    return {
      name,
      desiredReplicas: d.spec.replicas ?? 0,
      readyReplicas: d.status.readyReplicas ?? 0,
      availableReplicas: d.status.availableReplicas ?? 0
    };
  }

  async function deletePod(name) {
    await kubectl(['delete', 'pod', name, '--wait=false']);
    log.info({ pod: name }, 'deleted pod (simulated fault)');
    return { deleted: name };
  }

  async function waitForDeploymentReady(name, timeoutSeconds = 180) {
    const deadline = Date.now() + timeoutSeconds * 1000;
    while (Date.now() < deadline) {
      const d = await getDeployment(name);
      if (d.availableReplicas >= d.desiredReplicas && d.desiredReplicas > 0) {
        return { ready: true, deployment: d };
      }
      await sleep(1000);
    }
    return { ready: false, timedOut: true };
  }

  async function rolloutUndo(name) {
    await kubectl(['rollout', 'undo', `deployment/${name}`]);
    return { rolledBack: name };
  }

  return {
    mode: 'real',
    namespace: NS,
    listPods,
    getDeployment,
    deletePod,
    waitForDeploymentReady,
    rolloutUndo
  };
}

// ---- mock adapter ---------------------------------------------------------
// Models one Deployment with `replicas` pods. deletePod drops a pod (available
// < desired); waitForDeploymentReady simulates the ReplicaSet recreating it and
// becoming ready after `recoverMs`.

function createMockAdapter({ app = 'order-service', replicas = 2, recoverMs = 300 } = {}) {
  let available = replicas;
  let counter = replicas;
  const pods = Array.from({ length: replicas }, (_, i) => ({
    name: `${app}-mock-${i + 1}`,
    node: `zone-${'abc'[i % 3]}`,
    deleting: false,
    phase: 'Running',
    ready: true
  }));

  async function listPods() {
    return pods.filter((p) => !p.deleting);
  }
  async function getDeployment(name) {
    return { name, desiredReplicas: replicas, readyReplicas: available, availableReplicas: available };
  }
  async function deletePod(name) {
    const p = pods.find((x) => x.name === name) || pods[0];
    p.deleting = true;
    available = Math.max(0, available - 1);
    return { deleted: p.name };
  }
  async function waitForDeploymentReady(name) {
    await sleep(recoverMs);
    counter += 1;
    pods.push({ name: `${app}-mock-${counter}`, node: 'zone-a', phase: 'Running', ready: true, deleting: false });
    available = replicas;
    return { ready: true, deployment: await getDeployment(name) };
  }
  async function rolloutUndo(name) {
    available = replicas;
    return { rolledBack: name };
  }

  return {
    mode: 'mock',
    namespace: NS,
    listPods,
    getDeployment,
    deletePod,
    waitForDeploymentReady,
    rolloutUndo
  };
}

function createKubernetesAdapter({ mock = false, logger, mockOptions } = {}) {
  const useMock = mock || process.env.BCDR_MOCK_K8S === '1';
  return useMock ? createMockAdapter(mockOptions) : createRealAdapter({ logger });
}

module.exports = { createKubernetesAdapter, createRealAdapter, createMockAdapter, NS };
