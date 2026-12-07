'use strict';

const { createExecutor, withTimeout } = require('../controller/executor');
const { Tracker, STATES } = require('../controller/tracker');
const { createMockAdapter } = require('../adapters/kubernetes');
const { createValidator } = require('../controller/validator');
const { loadRunbook } = require('../controller/policy');

function ctxFor({ validator } = {}) {
  const incident = { incident_id: 'INC-X', steps: [], validation: {} };
  const tracker = new Tracker(incident);
  tracker.transition(STATES.CLASSIFIED);
  tracker.transition(STATES.RECOVERY_STARTED);
  return {
    incident,
    tracker,
    adapter: createMockAdapter({ recoverMs: 10 }),
    validator: validator || createValidator({ stub: true }),
    target: 'order-service'
  };
}

describe('executor', () => {
  test('runs the pod_failure runbook to RECOVERED (mock adapter + stub validator)', async () => {
    const ctx = ctxFor();
    // inject the fault so verify_failure sees a degraded deployment
    const pods = await ctx.adapter.listPods('order-service');
    await ctx.adapter.deletePod(pods[0].name);

    const exec = createExecutor();
    const res = await exec.run(loadRunbook('pod_failure.yaml'), ctx);

    expect(res.ok).toBe(true);
    expect(ctx.tracker.state).toBe(STATES.RECOVERED);
    expect(ctx.incident.steps.map((s) => s.status)).toEqual(['PASS', 'PASS', 'PASS', 'PASS', 'PASS', 'PASS']);
    expect(ctx.incident.validation.business).toBe('PASS');
    expect(ctx.businessOkAt).toBeDefined();
  });

  test('a failing validation step → VALIDATION_FAILED → RECOVERY_FAILED', async () => {
    const failingValidator = {
      async validateApplication() {
        return { status: 'PASS', levels: { infrastructure: 'PASS', service: 'PASS', api: 'PASS', database: 'PASS' } };
      },
      async validateBusinessTransaction() {
        return { status: 'FAIL', levels: { business: 'FAIL' } };
      }
    };
    const ctx = ctxFor({ validator: failingValidator });
    const pods = await ctx.adapter.listPods('order-service');
    await ctx.adapter.deletePod(pods[0].name);

    const res = await createExecutor().run(loadRunbook('pod_failure.yaml'), ctx);

    expect(res.ok).toBe(false);
    expect(res.failedStep).toBe('validate_business_transaction');
    expect(ctx.tracker.state).toBe(STATES.RECOVERY_FAILED);
    // it passed through VALIDATION_FAILED on the way
    expect(ctx.incident.history.some((h) => h.state === STATES.VALIDATION_FAILED)).toBe(true);
  });

  test('unknown step aborts to RECOVERY_FAILED', async () => {
    const ctx = ctxFor();
    const res = await createExecutor().run({ name: 'x.yaml', steps: [{ name: 'does_not_exist' }] }, ctx);
    expect(res.ok).toBe(false);
    expect(ctx.tracker.state).toBe(STATES.RECOVERY_FAILED);
  });

  test('withTimeout rejects a slow step', async () => {
    const slow = new Promise((r) => setTimeout(r, 50));
    await expect(withTimeout(slow, 10, 'slow')).rejects.toThrow(/timed out/);
  });
});
