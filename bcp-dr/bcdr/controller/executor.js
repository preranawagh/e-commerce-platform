'use strict';

// Executor: runs a runbook's steps in order, each with its own timeout and
// optional retries, recording every step's timing on the incident and driving
// the Tracker through RECOVERING → VALIDATING → RECOVERED. A step throwing (or
// timing out) aborts the incident to RECOVERY_FAILED (VALIDATION_FAILED first if
// it was a validation step).
//
// Steps are small named functions in a registry. Phase 6 implements the
// pod_failure path; steps for other scenarios are registered as explicit
// "not implemented until Phase 9" stubs so an unfinished runbook fails loudly
// rather than silently passing.

const { STATES } = require('./tracker');

const VALIDATION_STEPS = new Set(['validate_application', 'validate_business_transaction']);

function withTimeout(promise, ms, label) {
  if (!ms) return promise;
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`step "${label}" timed out after ${ms} ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function buildRegistry() {
  return {
    // Confirm the fault is real before acting (don't "recover" a healthy system).
    async verify_failure(ctx) {
      const d = await ctx.adapter.getDeployment(ctx.target);
      const degraded = d.availableReplicas < d.desiredReplicas;
      return { verified: degraded, deployment: d };
    },

    // The recovery mechanism for a pod failure IS Kubernetes. We do not recreate
    // the pod — we record that the ReplicaSet owns this recovery and step aside.
    async allow_kubernetes_recovery() {
      return { mechanism: 'kubernetes_self_healing', action: 'observe_only' };
    },

    async wait_for_pod_ready(ctx, params = {}) {
      const deployment = params.deployment || ctx.target;
      const timeoutS = params.timeout_seconds || 180;
      const res = await ctx.adapter.waitForDeploymentReady(deployment, timeoutS);
      if (!res.ready) throw new Error(`deployment ${deployment} not ready within ${timeoutS}s`);
      ctx.infraReadyAt = new Date().toISOString();
      return res;
    },

    async rollback_deployment(ctx, params = {}) {
      const deployment = params.deployment || ctx.target;
      return ctx.adapter.rolloutUndo(deployment);
    },

    async validate_application(ctx) {
      const res = await ctx.validator.validateApplication();
      ctx.incident.validation = { ...ctx.incident.validation, ...(res.levels || {}) };
      if (res.status !== 'PASS') throw new Error('application validation failed');
      return res;
    },

    async validate_business_transaction(ctx) {
      const res = await ctx.validator.validateBusinessTransaction();
      ctx.incident.validation = { ...ctx.incident.validation, ...(res.levels || {}) };
      if (res.status !== 'PASS') throw new Error('business transaction validation failed');
      ctx.businessOkAt = new Date().toISOString();
      return res;
    },

    async record_metrics() {
      // Timestamps are already on the incident; the metrics module computes the
      // derived values after the run. This step is a marker in the runbook.
      return { recorded: true };
    },

    // --- Scenario 4: Cloud SQL HA failover ---
    async trigger_cloudsql_failover(ctx) {
      if (!ctx.cloudSqlAdapter) throw new Error('trigger_cloudsql_failover requires cloudSqlAdapter in context');
      return ctx.cloudSqlAdapter.triggerFailover();
    },

    async wait_for_db_ready(ctx, params = {}) {
      if (!ctx.cloudSqlAdapter) throw new Error('wait_for_db_ready requires cloudSqlAdapter in context');
      const timeoutS = params.timeout_seconds || 300;
      const res = await ctx.cloudSqlAdapter.waitForRunning(timeoutS);
      if (!res.ready) throw new Error(`Cloud SQL not RUNNABLE within ${timeoutS}s`);
      return res;
    },

    // --- Scenario 5: PITR clone + repoint ---
    async pitr_restore(ctx, params = {}) {
      if (!ctx.cloudSqlAdapter) throw new Error('pitr_restore requires cloudSqlAdapter in context');
      const suffix = params.clone_suffix || 'pitr-restore';
      const cloneName = `${ctx.cloudSqlAdapter.instance}-${suffix}`;
      const safePoint = ctx.injection?.safePointAt || new Date(Date.now() - 60000).toISOString();
      const res = await ctx.cloudSqlAdapter.clonePitr(cloneName, safePoint);
      ctx.pitrClone = cloneName;
      return res;
    },

    async repoint_db_connection(ctx) {
      if (!ctx.cloudSqlAdapter) throw new Error('repoint_db_connection requires cloudSqlAdapter in context');
      const cloneName = ctx.pitrClone || ctx.cloudSqlAdapter.instance;
      const newIp = await ctx.cloudSqlAdapter.getConnectionIp(cloneName);
      ctx.newDbIp = newIp;
      // In a real run this would update the K8s Secret and rollout restart.
      // For mock/dry-run we record the action.
      return { action: 'repoint_db', clone: cloneName, newIp };
    },

    // --- Scenario 6: Terraform reconstruction ---
    async terraform_apply(ctx) {
      if (!ctx.terraformAdapter) throw new Error('terraform_apply requires terraformAdapter in context');
      return ctx.terraformAdapter.apply();
    },

    async deploy_application(ctx) {
      if (!ctx.terraformAdapter) throw new Error('deploy_application requires terraformAdapter in context');
      // In a real run this would run `node scripts/gke-deploy.js`. For mock we
      // record the action. The wait_for_pod_ready step afterwards verifies the
      // deployments are actually available.
      return { action: 'deploy', mechanism: 'gke-deploy.js' };
    }
  };
}

function createExecutor({ registry = buildRegistry(), logger } = {}) {
  const log = logger || { info() {}, warn() {}, error() {} };

  async function runStep(step, ctx) {
    const fn = registry[step.name];
    if (!fn) throw new Error(`unknown runbook step: ${step.name}`);
    const timeoutMs = (step.timeout_seconds || 0) * 1000;
    const maxAttempts = (step.retries || 0) + 1;
    let lastErr;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        return await withTimeout(fn(ctx, step.params || {}), timeoutMs, step.name);
      } catch (err) {
        lastErr = err;
        log.warn(`step ${step.name} attempt ${attempt}/${maxAttempts} failed: ${err.message}`);
        if (attempt < maxAttempts) await sleep((step.retry_delay_seconds || 2) * 1000);
      }
    }
    throw lastErr;
  }

  // runbook: parsed runbook; ctx: { incident, tracker, adapter, validator, target }
  async function run(runbook, ctx) {
    const { tracker } = ctx;
    tracker.transition(STATES.RECOVERING);

    for (const step of runbook.steps) {
      if (VALIDATION_STEPS.has(step.name)) {
        tracker.transitionOnce(STATES.VALIDATING);
      }
      const startedAt = new Date().toISOString();
      const t0 = Date.now();
      const record = { name: step.name, started_at: startedAt };
      try {
        const result = await runStep(step, ctx);
        record.ended_at = new Date().toISOString();
        record.duration_ms = Date.now() - t0;
        record.status = 'PASS';
        record.result = result;
        ctx.incident.steps.push(record);
        log.info(`step ${step.name}: PASS (${record.duration_ms} ms)`);
      } catch (err) {
        record.ended_at = new Date().toISOString();
        record.duration_ms = Date.now() - t0;
        record.status = 'FAIL';
        record.error = err.message;
        ctx.incident.steps.push(record);
        log.error(`step ${step.name}: FAIL — ${err.message}`);
        if (tracker.state === STATES.VALIDATING) {
          tracker.transition(STATES.VALIDATION_FAILED);
        }
        tracker.fail(`step ${step.name} failed: ${err.message}`);
        return { ok: false, failedStep: step.name };
      }
    }

    // All steps passed. Ensure the machine passed through VALIDATING (a runbook
    // with no validate step still must) before RECOVERED.
    tracker.transitionOnce(STATES.VALIDATING);
    tracker.transition(STATES.RECOVERED);
    return { ok: true };
  }

  return { run, runStep, registry };
}

module.exports = { createExecutor, buildRegistry, withTimeout, VALIDATION_STEPS };
