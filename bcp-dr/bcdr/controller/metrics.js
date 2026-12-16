'use strict';

// Metrics — computes all BCDR measurements from tracker timestamps + probe data.
// Phase 6 recorded only timestamps + RTO. Phase 8 adds downtime (from the
// availability prober), RPO and data loss (from the write-ack generator).

function seconds(fromIso, toIso) {
  if (!fromIso || !toIso) return null;
  const ms = new Date(toIso).getTime() - new Date(fromIso).getTime();
  return Math.round(ms) / 1000;
}

// incident: the tracked incident.
// ctx.infraReadyAt / ctx.businessOkAt / ctx.serviceReadyAt are set by the executor.
// probes: { probeSummary, writeAckSummary } from the prober + write-ack generator.
function compute(incident, ctx = {}, probes = {}) {
  const t = incident.timestamps || {};
  const tFailure = incident.failure_at;
  const tDetected = incident.detected_at;
  const tInfraReady = ctx.infraReadyAt || null;
  const tServiceReady = ctx.serviceReadyAt || null;
  const tBusinessOk = ctx.businessOkAt || t.RECOVERED || null;

  const { probeSummary, writeAckSummary } = probes;

  // Downtime from the availability prober
  const downtimeSeconds = probeSummary?.downtimeSeconds ?? null;

  // RPO from the write-ack generator
  let rpoSeconds = null;
  if (writeAckSummary && writeAckSummary.lastAckedAt && writeAckSummary.lastRecoveredAt) {
    rpoSeconds = seconds(writeAckSummary.lastRecoveredAt, writeAckSummary.lastAckedAt);
    if (rpoSeconds !== null) rpoSeconds = Math.abs(rpoSeconds);
  }

  // Data loss
  const dataLoss = writeAckSummary
    ? { count: writeAckSummary.lost, classification: writeAckSummary.classification }
    : { count: null, classification: 'not_measured' };

  return {
    timestamps: {
      t_failure: tFailure,
      t_detected: tDetected,
      t_classified: t.CLASSIFIED || null,
      t_recovery_started: t.RECOVERY_STARTED || null,
      t_infra_ready: tInfraReady,
      t_service_ready: tServiceReady,
      t_business_ok: tBusinessOk
    },
    detection_seconds: seconds(tFailure, tDetected),
    infra_ready_seconds: seconds(tFailure, tInfraReady),
    service_ready_seconds: seconds(tFailure, tServiceReady),
    rto_seconds: seconds(tFailure, tBusinessOk),
    rpo_seconds: rpoSeconds,
    downtime_seconds: downtimeSeconds,
    data_loss: dataLoss,
    probe_summary: probeSummary ? {
      probeCount: probeSummary.probeCount,
      failCount: probeSummary.failCount,
      firstFailAt: probeSummary.firstFailAt,
      firstPassAfterFailAt: probeSummary.firstPassAfterFailAt
    } : null
  };
}

module.exports = { compute, seconds };
