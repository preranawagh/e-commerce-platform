'use strict';

// Application validator (Phase 7). Answers the question the platform can't:
// "is the system *actually* back?" — not "is the pod Running?" but "can a
// customer complete a purchase?". Five levels, checked in order, stopping at
// the first that fails so the report names exactly where recovery is stuck:
//
//   1 infrastructure — deployments have their replicas available  (K8s adapter)
//   2 service        — /health and /ready of all 5 services → 200 (HTTP)
//   3 api            — login returns a JWT; products + orders list readable
//   4 database       — inventory + notification rows readable (persistence)
//   5 business       — full order transaction via runBusinessFlow()  (HTTP)
//
// Level 5 reuses scripts/e2e-business-flow.js directly (single source of truth
// for "a real transaction"), and that flow always cancels its probe order in a
// finally block, so validation never leaves reserved stock behind.
//
// Two modes:
//   stub:true  — both entry points return PASS (used by --dry-run / mock / CI,
//                where no real stack is running).
//   stub:false — the real checks run against the live services.
//
// The entry points keep the Phase 6 shape so the executor is unchanged:
//   validateApplication()         -> levels 1–4
//   validateBusinessTransaction() -> level 5

const path = require('path');

const LEVELS = ['infrastructure', 'service', 'api', 'database', 'business'];

// Deployment names checked at level 1 (match kubernetes/ manifests).
const WORKLOADS = ['user-service', 'product-service', 'inventory-service', 'order-service', 'notification-service'];

const PROBE_SKU = 'SKU-BCDR-PROBE';

function serviceUrls(overrides = {}) {
  return {
    users: process.env.USER_SERVICE_URL || 'http://localhost:3001',
    products: process.env.PRODUCT_SERVICE_URL || 'http://localhost:3002',
    inventory: process.env.INVENTORY_SERVICE_URL || 'http://localhost:3003',
    orders: process.env.ORDER_SERVICE_URL || 'http://localhost:3004',
    notifications: process.env.NOTIFICATION_SERVICE_URL || 'http://localhost:3005',
    ...overrides
  };
}

function createValidator(opts = {}) {
  const {
    stub = true,
    logger,
    adapter = null,
    baseUrls,
    workloads = WORKLOADS,
    requestTimeoutMs = Number(process.env.E2E_REQUEST_TIMEOUT_MS || 10000),
    businessRetries = Number(process.env.BCDR_VALIDATE_RETRIES || 3),
    businessBackoffMs = Number(process.env.BCDR_VALIDATE_BACKOFF_MS || 3000)
  } = opts;

  const log = logger || { info() {}, warn() {} };
  const urls = serviceUrls(baseUrls);
  const probeEmail = process.env.BCDR_PROBE_EMAIL || 'bcdr-probe@example.com';
  const probePassword = process.env.BCDR_PROBE_PASSWORD || 'Password123!';
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  const runBusinessFlow = opts.runBusinessFlowImpl || lazyBusinessFlow();

  // --- tiny HTTP helper -----------------------------------------------------
  async function http(service, method, urlPath, { token } = {}) {
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    let res;
    try {
      res = await fetchImpl(`${urls[service]}${urlPath}`, {
        method,
        headers,
        signal: AbortSignal.timeout(requestTimeoutMs)
      });
    } catch (err) {
      return { ok: false, status: 0, payload: null, error: err.cause?.code || err.message };
    }
    const payload = await res.json().catch(() => null);
    return { ok: res.status >= 200 && res.status < 300, status: res.status, payload };
  }

  // --- level 1: infrastructure (K8s) ---------------------------------------
  async function levelInfrastructure() {
    const t0 = Date.now();
    // Without a cluster adapter (e.g. a Docker-compose target) there is no
    // Deployment to inspect — report SKIPPED rather than a false failure.
    if (!adapter || typeof adapter.getDeployment !== 'function') {
      return { level: 'infrastructure', status: 'SKIPPED', checks: [], duration_ms: Date.now() - t0, note: 'no cluster adapter' };
    }
    const checks = [];
    for (const name of workloads) {
      try {
        const d = await adapter.getDeployment(name);
        const ready = d.availableReplicas >= d.desiredReplicas && d.desiredReplicas > 0;
        checks.push({ name, status: ready ? 'PASS' : 'FAIL', detail: { available: d.availableReplicas, desired: d.desiredReplicas } });
      } catch (err) {
        checks.push({ name, status: 'FAIL', detail: { error: err.message } });
      }
    }
    const status = checks.every((c) => c.status === 'PASS') ? 'PASS' : 'FAIL';
    return { level: 'infrastructure', status, checks, duration_ms: Date.now() - t0 };
  }

  // --- level 2: service health/readiness -----------------------------------
  async function levelService() {
    const t0 = Date.now();
    const checks = [];
    for (const service of Object.keys(urls)) {
      for (const probe of ['/health', '/ready']) {
        const r = await http(service, 'GET', probe);
        checks.push({ name: `${service}${probe}`, status: r.status === 200 ? 'PASS' : 'FAIL', detail: { status: r.status, error: r.error } });
      }
    }
    const status = checks.every((c) => c.status === 'PASS') ? 'PASS' : 'FAIL';
    return { level: 'service', status, checks, duration_ms: Date.now() - t0 };
  }

  // --- level 3: API (auth + core reads) ------------------------------------
  // Returns a carry { token, userId, productId } used by level 4.
  async function levelApi() {
    const t0 = Date.now();
    const checks = [];
    const carry = {};

    // login carries a body, so it uses its own request helper (http() is body-free).
    const loginRes = await loginRequest();
    const loggedIn = loginRes.ok && loginRes.payload?.success && loginRes.payload?.data?.token;
    checks.push({ name: 'login_returns_jwt', status: loggedIn ? 'PASS' : 'FAIL', detail: { status: loginRes.status } });
    if (loggedIn) {
      carry.token = loginRes.payload.data.token;
      carry.userId = loginRes.payload.data.id;
    }

    const products = await http('products', 'GET', '/api/products');
    const list = Array.isArray(products.payload?.data) ? products.payload.data : null;
    const probe = list && list.find((p) => p.sku === PROBE_SKU);
    checks.push({ name: 'products_list', status: list ? 'PASS' : 'FAIL', detail: { status: products.status } });
    checks.push({ name: 'probe_product_present', status: probe ? 'PASS' : 'FAIL', detail: { sku: PROBE_SKU } });
    if (probe) carry.productId = probe.id;

    const orders = await http('orders', 'GET', '/api/orders', { token: carry.token });
    checks.push({ name: 'orders_list_authed', status: orders.status === 200 ? 'PASS' : 'FAIL', detail: { status: orders.status } });

    const status = checks.every((c) => c.status === 'PASS') ? 'PASS' : 'FAIL';
    return { level: 'api', status, checks, duration_ms: Date.now() - t0, carry };
  }

  async function loginRequest() {
    try {
      const res = await fetchImpl(`${urls.users}/api/users/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: probeEmail, password: probePassword }),
        signal: AbortSignal.timeout(requestTimeoutMs)
      });
      const payload = await res.json().catch(() => null);
      return { ok: res.status >= 200 && res.status < 300, status: res.status, payload };
    } catch (err) {
      return { ok: false, status: 0, payload: null, error: err.cause?.code || err.message };
    }
  }

  // --- level 4: database (rows readable through the services) ---------------
  async function levelDatabase(carry = {}) {
    const t0 = Date.now();
    const checks = [];

    if (carry.productId) {
      const inv = await http('inventory', 'GET', `/api/inventory/${carry.productId}`);
      const qty = inv.payload?.data?.availableQuantity;
      checks.push({ name: 'inventory_row_readable', status: typeof qty === 'number' ? 'PASS' : 'FAIL', detail: { status: inv.status } });
    } else {
      checks.push({ name: 'inventory_row_readable', status: 'FAIL', detail: { error: 'no probe productId from level 3' } });
    }

    if (carry.token && carry.userId) {
      const notif = await http('notifications', 'GET', `/api/notifications/user/${carry.userId}`, { token: carry.token });
      checks.push({ name: 'notifications_rows_readable', status: notif.status === 200 ? 'PASS' : 'FAIL', detail: { status: notif.status } });
    } else {
      checks.push({ name: 'notifications_rows_readable', status: 'FAIL', detail: { error: 'no probe identity from level 3' } });
    }

    const status = checks.every((c) => c.status === 'PASS') ? 'PASS' : 'FAIL';
    return { level: 'database', status, checks, duration_ms: Date.now() - t0 };
  }

  // --- validateApplication: levels 1–4 -------------------------------------
  async function validateApplication() {
    if (stub) {
      log.info('validator stub: application levels 1–4 → PASS');
      return { status: 'PASS', stub: true, levels: { infrastructure: 'PASS', service: 'PASS', api: 'PASS', database: 'PASS' } };
    }

    const results = [];
    const levelsStatus = {};

    const infra = await levelInfrastructure();
    results.push(infra);
    levelsStatus.infrastructure = infra.status;
    if (infra.status === 'FAIL') return finishApp(results, levelsStatus, 'infrastructure');

    const svc = await levelService();
    results.push(svc);
    levelsStatus.service = svc.status;
    if (svc.status === 'FAIL') return finishApp(results, levelsStatus, 'service');

    const api = await levelApi();
    results.push(api);
    levelsStatus.api = api.status;
    if (api.status === 'FAIL') return finishApp(results, levelsStatus, 'api');

    const db = await levelDatabase(api.carry);
    results.push(db);
    levelsStatus.database = db.status;
    if (db.status === 'FAIL') return finishApp(results, levelsStatus, 'database');

    return finishApp(results, levelsStatus, null);
  }

  function finishApp(results, levels, failedLevel) {
    const status = failedLevel ? 'FAIL' : 'PASS';
    log.info(`validator application: ${status}${failedLevel ? ` (failed at ${failedLevel})` : ''}`);
    return { status, failedLevel, levels, results };
  }

  // --- validateBusinessTransaction: level 5, with retry/backoff ------------
  async function validateBusinessTransaction() {
    if (stub) {
      log.info('validator stub: business transaction (level 5) → PASS');
      return { status: 'PASS', stub: true, levels: { business: 'PASS' } };
    }

    let last;
    const maxAttempts = Math.max(1, businessRetries);
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      last = await runBusinessFlow({ checkReadiness: true });
      if (last.status === 'PASS') {
        log.info(`validator business: PASS (attempt ${attempt}/${maxAttempts}, ${last.durationMs} ms)`);
        return { status: 'PASS', levels: { business: 'PASS' }, attempts: attempt, detail: summarizeFlow(last) };
      }
      log.warn(`validator business attempt ${attempt}/${maxAttempts} FAIL at ${last.failedStep}`);
      if (attempt < maxAttempts) await sleep(businessBackoffMs * attempt);
    }
    return { status: 'FAIL', levels: { business: 'FAIL' }, attempts: maxAttempts, failedStep: last?.failedStep || null, detail: summarizeFlow(last) };
  }

  return { validateApplication, validateBusinessTransaction, stub, LEVELS };
}

function summarizeFlow(flow) {
  if (!flow) return null;
  return { runId: flow.runId, status: flow.status, failedStep: flow.failedStep, durationMs: flow.durationMs };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Load the shared business-flow lazily so unit tests that inject their own
// runBusinessFlowImpl never touch dotenv / the network path.
function lazyBusinessFlow() {
  return async (overrides) => {
    const mod = require(path.join(__dirname, '..', '..', 'scripts', 'e2e-business-flow.js'));
    return mod.runBusinessFlow(overrides);
  };
}

module.exports = { createValidator, LEVELS, WORKLOADS };
