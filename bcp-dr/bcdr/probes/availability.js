'use strict';

// Availability prober — polls a health endpoint every `intervalMs` and records
// timestamped results. Started before fault injection and stopped after
// recovery so the log captures the full outage window.
//
// Usage:
//   const prober = createAvailabilityProber({ url, intervalMs, logger });
//   prober.start();
//   // ... run the scenario ...
//   prober.stop();
//   const summary = prober.summary();

function createAvailabilityProber(opts = {}) {
  const {
    url = 'http://localhost:3004/health',
    intervalMs = 1000,
    timeoutMs = 5000,
    logger,
    fetchImpl = globalThis.fetch
  } = opts;

  const log = logger || { info() {}, warn() {} };
  const results = [];
  let timer = null;
  let running = false;

  async function probe() {
    const t0 = Date.now();
    const entry = { at: new Date().toISOString(), ok: false, status: 0, latencyMs: 0 };
    try {
      const res = await fetchImpl(url, {
        method: 'GET',
        signal: AbortSignal.timeout(timeoutMs)
      });
      entry.status = res.status;
      entry.ok = res.status >= 200 && res.status < 300;
    } catch (err) {
      entry.error = err.cause?.code || err.message;
    }
    entry.latencyMs = Date.now() - t0;
    results.push(entry);
  }

  function start() {
    if (running) return;
    running = true;
    log.info(`[prober] started → ${url} every ${intervalMs} ms`);
    probe();
    timer = setInterval(probe, intervalMs);
  }

  function stop() {
    if (!running) return;
    running = false;
    clearInterval(timer);
    timer = null;
    log.info(`[prober] stopped after ${results.length} probes`);
  }

  function summary() {
    if (results.length === 0) {
      return { probeCount: 0, firstFailAt: null, firstPassAfterFailAt: null, downtimeMs: null };
    }

    let firstFailAt = null;
    let firstPassAfterFailAt = null;
    let sawFail = false;

    for (const r of results) {
      if (!r.ok && !sawFail) {
        firstFailAt = r.at;
        sawFail = true;
      }
      if (r.ok && sawFail && !firstPassAfterFailAt) {
        firstPassAfterFailAt = r.at;
      }
    }

    const downtimeMs =
      firstFailAt && firstPassAfterFailAt
        ? new Date(firstPassAfterFailAt).getTime() - new Date(firstFailAt).getTime()
        : null;

    const failCount = results.filter((r) => !r.ok).length;

    return {
      probeCount: results.length,
      failCount,
      passCount: results.length - failCount,
      firstFailAt,
      firstPassAfterFailAt,
      downtimeMs,
      downtimeSeconds: downtimeMs !== null ? Math.round(downtimeMs) / 1000 : null
    };
  }

  return { start, stop, summary, results: () => [...results], isRunning: () => running };
}

module.exports = { createAvailabilityProber };
