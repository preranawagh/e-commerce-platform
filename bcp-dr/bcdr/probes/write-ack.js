'use strict';

// Write-ack load generator — continuously creates lightweight probe writes
// (heartbeat rows) and logs every acknowledged write ID. After recovery, call
// verify() to check which IDs survived, producing a data-loss count.
//
// For pod/node/bad-deploy scenarios this is a no-op (data loss is not expected).
// For DB scenarios (Phase 9: failover, PITR) this is the core RPO instrument.
//
// Usage:
//   const gen = createWriteAckGenerator({ writeImpl, verifyImpl, intervalMs, logger });
//   gen.start();
//   // ... run the scenario ...
//   gen.stop();
//   const summary = await gen.verify();

let nextSeq = 1;

function createWriteAckGenerator(opts = {}) {
  const {
    intervalMs = 500,
    logger,
    writeImpl = null,
    verifyImpl = null,
    enabled = true
  } = opts;

  const log = logger || { info() {}, warn() {} };
  const acked = [];
  let timer = null;
  let running = false;

  async function write() {
    if (!writeImpl) return;
    const writeId = `probe-write-${nextSeq++}`;
    const t0 = Date.now();
    try {
      await writeImpl(writeId);
      acked.push({ writeId, ackedAt: new Date().toISOString(), latencyMs: Date.now() - t0 });
    } catch (err) {
      log.warn(`[write-ack] write ${writeId} failed: ${err.message}`);
    }
  }

  function start() {
    if (!enabled || running) return;
    running = true;
    log.info(`[write-ack] started, interval ${intervalMs} ms`);
    write();
    timer = setInterval(write, intervalMs);
  }

  function stop() {
    if (!running) return;
    running = false;
    clearInterval(timer);
    timer = null;
    log.info(`[write-ack] stopped after ${acked.length} acked writes`);
  }

  async function verify() {
    if (!verifyImpl || acked.length === 0) {
      return {
        totalAcked: acked.length,
        presentAfterRecovery: acked.length,
        lost: 0,
        classification: acked.length === 0 ? 'not_measured' : 'preserved'
      };
    }
    const ids = acked.map((a) => a.writeId);
    const present = await verifyImpl(ids);
    const lost = ids.length - present.length;
    let classification;
    if (lost === 0) classification = 'preserved';
    else if (lost < ids.length) classification = 'partially_lost';
    else classification = 'restored_from_earlier_point';

    const lastAcked = acked[acked.length - 1];
    const lastPresent = present.length > 0 ? present[present.length - 1] : null;
    const lastAckedIdx = lastPresent ? ids.indexOf(lastPresent) : -1;
    const rpoEntry = lastAckedIdx >= 0 && lastAckedIdx < acked.length ? acked[lastAckedIdx] : null;

    return {
      totalAcked: ids.length,
      presentAfterRecovery: present.length,
      lost,
      classification,
      lastAckedAt: lastAcked?.ackedAt || null,
      lastRecoveredAt: rpoEntry?.ackedAt || null
    };
  }

  return { start, stop, verify, acked: () => [...acked], isRunning: () => running };
}

module.exports = { createWriteAckGenerator };
