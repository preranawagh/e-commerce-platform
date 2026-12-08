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

  async function listNodes() {
    const out = await kubectl(['get', 'nodes', '-o', 'json']);
    return JSON.parse(out).items.map((n) => ({
      name: n.metadata.name,
      ready: (n.status.conditions || []).some((c) => c.type === 'Ready' && c.status === 'True')
    }));
  }

  // Scenario 2: fail a node by cordoning it and evicting the namespace's pods on
  // it, so Kubernetes reschedules them onto the surviving nodes.
  async function failNode(node) {
    await kubectl(['cordon', node]);
    let names = [];
    try {
      const out = await kubectl(['get', 'pods', '--field-selector', `spec.nodeName=${node}`,
        '-o', 'jsonpath={.items[*].metadata.name}']);
      names = out ? out.split(/\s+/).filter(Boolean) : [];
    } catch { names = []; }
    for (const n of names) {
      await kubectl(['delete', 'pod', n, '--wait=false']).catch(() => {});
    }
    log.info({ node, evicted: names.length }, 'failed node (simulated): cordoned + evicted pods');
    return { node, evicted: names };
  }

  // Scenario 3: roll out a broken revision (an unpullable image) so the new pods
  // never become ready. rolloutUndo (above) is the recovery.
  async function applyBadRevision(name) {
    await kubectl(['set', 'image', `deployment/${name}`, '*=registry.invalid/bcdr-bad:nonexistent']);
    log.info({ deployment: name }, 'applied bad revision (simulated fault)');
    return { deployment: name, revision: null, healthy: false };
  }

  return {
    mode: 'real',
    namespace: NS,
    listPods,
    getDeployment,
    deletePod,
    waitForDeploymentReady,
    rolloutUndo,
    listNodes,
    failNode,
    applyBadRevision
  };
}

// ---- mock adapter ---------------------------------------------------------
// Models one Deployment with `replicas` pods. deletePod drops a pod (available
// < desired); waitForDeploymentReady simulates the ReplicaSet recreating it and
// becoming ready after `recoverMs`.

function createMockAdapter({ app = 'order-service', replicas = 2, recoverMs = 300 } = {}) {
  let available = replicas;
  let counter = replicas;
  let revision = 1;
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
    // Model the ReplicaSet/scheduler bringing the Deployment back to full strength
    // (recreated pod, rescheduled pod, or rolled-back revision now ready).
    while (available < replicas) {
      counter += 1;
      pods.push({ name: `${app}-mock-${counter}`, node: 'zone-a', phase: 'Running', ready: true, deleting: false });
      available += 1;
    }
    return { ready: true, deployment: await getDeployment(name) };
  }
  async function rolloutUndo(name) {
    if (revision > 1) revision -= 1;
    available = replicas; // previous good revision is back and ready
    return { rolledBack: name, revision };
  }
  async function listNodes() {
    const names = [...new Set(pods.filter((p) => !p.deleting).map((p) => p.node))];
    return names.map((n) => ({ name: n, ready: true }));
  }
  // Scenario 2: a node goes down — its pods are evicted and availability drops.
  async function failNode(node) {
    const victims = pods.filter((p) => p.node === node && !p.deleting);
    victims.forEach((p) => { p.deleting = true; });
    available = Math.max(0, available - victims.length);
    return { node, evicted: victims.map((p) => p.name) };
  }
  // Scenario 3: a bad revision — new pods never become ready, so availability drops.
  async function applyBadRevision(name) {
    revision += 1;
    available = 0;
    return { deployment: name, revision, healthy: false };
  }

  return {
    mode: 'mock',
    namespace: NS,
    listPods,
    getDeployment,
    deletePod,
    waitForDeploymentReady,
    rolloutUndo,
    listNodes,
    failNode,
    applyBadRevision
  };
}

function createKubernetesAdapter({ mock = false, logger, mockOptions } = {}) {
  const useMock = mock || process.env.BCDR_MOCK_K8S === '1';
  return useMock ? createMockAdapter(mockOptions) : createRealAdapter({ logger });
}

module.exports = { createKubernetesAdapter, createRealAdapter, createMockAdapter, NS };
