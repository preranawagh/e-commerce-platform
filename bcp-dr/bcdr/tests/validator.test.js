'use strict';

const { createValidator } = require('../controller/validator');

const silent = { info() {}, warn() {} };

function resp(status, body) {
  return { status, json: async () => body };
}

// A healthy fake stack. `overrides` are functions (url, method) => resp|null,
// tried first, so a test can break exactly one endpoint.
function fakeFetch(overrides = []) {
  return async (url, init = {}) => {
    const method = init.method || 'GET';
    for (const o of overrides) {
      const r = o(url, method);
      if (r) return r;
    }
    if (method === 'POST' && url.endsWith('/api/users/login')) {
      return resp(200, { success: true, data: { token: 'jwt-123', id: 'user-1' } });
    }
    if (url.endsWith('/health') || url.endsWith('/ready')) return resp(200, { status: 'ok' });
    if (url.endsWith('/api/products')) return resp(200, { success: true, data: [{ sku: 'SKU-BCDR-PROBE', id: 'prod-1' }] });
    if (url.includes('/api/inventory/')) return resp(200, { success: true, data: { availableQuantity: 7 } });
    if (url.endsWith('/api/orders')) return resp(200, { success: true, data: [] });
    if (url.includes('/api/notifications/user/')) return resp(200, { success: true, data: [] });
    return resp(404, { success: false });
  };
}

const readyAdapter = { getDeployment: async () => ({ desiredReplicas: 2, readyReplicas: 2, availableReplicas: 2 }) };
const degradedAdapter = { getDeployment: async () => ({ desiredReplicas: 2, readyReplicas: 0, availableReplicas: 0 }) };

const passFlow = async () => ({ status: 'PASS', runId: 'r1', durationMs: 5, failedStep: null });

function realValidator(overrides = {}) {
  return createValidator({
    stub: false,
    logger: silent,
    adapter: readyAdapter,
    fetchImpl: fakeFetch(),
    runBusinessFlowImpl: passFlow,
    businessBackoffMs: 0,
    ...overrides
  });
}

describe('validator — stub mode', () => {
  test('both entry points PASS without touching the network', async () => {
    const v = createValidator({ stub: true, logger: silent });
    expect((await v.validateApplication()).status).toBe('PASS');
    expect((await v.validateBusinessTransaction()).status).toBe('PASS');
  });
});

describe('validator — real mode, healthy system', () => {
  test('levels 1–4 all PASS', async () => {
    const app = await realValidator().validateApplication();
    expect(app.status).toBe('PASS');
    expect(app.levels).toEqual({ infrastructure: 'PASS', service: 'PASS', api: 'PASS', database: 'PASS' });
  });

  test('business level PASSes', async () => {
    const biz = await realValidator().validateBusinessTransaction();
    expect(biz.status).toBe('PASS');
    expect(biz.levels.business).toBe('PASS');
  });

  test('infrastructure is SKIPPED (not failed) when no cluster adapter is given', async () => {
    const app = await realValidator({ adapter: null }).validateApplication();
    expect(app.status).toBe('PASS');
    expect(app.levels.infrastructure).toBe('SKIPPED');
  });
});

describe('validator — real mode, fails at the right level', () => {
  test('(a) a scaled-to-0 deployment fails at infrastructure', async () => {
    const app = await realValidator({ adapter: degradedAdapter }).validateApplication();
    expect(app.status).toBe('FAIL');
    expect(app.failedLevel).toBe('infrastructure');
    expect(app.levels.service).toBeUndefined(); // stopped before probing services
  });

  test('a down service fails at service level', async () => {
    const breakReady = (url) => (url.endsWith('/ready') ? resp(503, { status: 'down' }) : null);
    const app = await realValidator({ fetchImpl: fakeFetch([breakReady]) }).validateApplication();
    expect(app.status).toBe('FAIL');
    expect(app.failedLevel).toBe('service');
  });

  test('a rejected login fails at api level', async () => {
    const breakLogin = (url, method) => (method === 'POST' && url.endsWith('/api/users/login') ? resp(401, { success: false }) : null);
    const app = await realValidator({ fetchImpl: fakeFetch([breakLogin]) }).validateApplication();
    expect(app.status).toBe('FAIL');
    expect(app.failedLevel).toBe('api');
  });

  test('(b) an unreadable inventory row fails at database level', async () => {
    const breakInv = (url) => (url.includes('/api/inventory/') ? resp(500, { success: false }) : null);
    const app = await realValidator({ fetchImpl: fakeFetch([breakInv]) }).validateApplication();
    expect(app.status).toBe('FAIL');
    expect(app.failedLevel).toBe('database');
  });

  test('(c) a broken business transaction fails level 5 after exhausting retries', async () => {
    let calls = 0;
    const alwaysFail = async () => { calls += 1; return { status: 'FAIL', failedStep: 'notification_created', runId: 'r', durationMs: 2 }; };
    const biz = await realValidator({ runBusinessFlowImpl: alwaysFail, businessRetries: 3 }).validateBusinessTransaction();
    expect(biz.status).toBe('FAIL');
    expect(biz.levels.business).toBe('FAIL');
    expect(biz.failedStep).toBe('notification_created');
    expect(calls).toBe(3);
  });
});

describe('validator — business retry/backoff', () => {
  test('a transaction that fails twice then passes is reported PASS', async () => {
    let calls = 0;
    const flaky = async () => {
      calls += 1;
      return calls < 3
        ? { status: 'FAIL', failedStep: 'create_order', runId: 'r', durationMs: 2 }
        : { status: 'PASS', failedStep: null, runId: 'r', durationMs: 2 };
    };
    const biz = await realValidator({ runBusinessFlowImpl: flaky, businessRetries: 3, businessBackoffMs: 0 }).validateBusinessTransaction();
    expect(biz.status).toBe('PASS');
    expect(biz.attempts).toBe(3);
  });
});
