'use strict';

// Metrics. Phase 6 records TIMESTAMPS and the few durations that follow directly
// from them (detection latency, and the infra-ready vs business-ready gap when
// those steps ran). The full set — RTO/RPO/downtime/data-loss with an
// independent prober and write-ack load generator — is Phase 8; those fields are
// emitted as null here with a note, so the report schema is already the final one.

function seconds(fromIso, toIso) {
  if (!fromIso || !toIso) return null;
  const ms = new Date(toIso).getTime() - new Date(fromIso).getTime();
  return Math.round(ms) / 1000;
}

// incident: the tracked incident. ctx.infraReadyAt / ctx.businessOkAt are set by
// the executor when the corresponding steps pass.
function compute(incident, ctx = {}) {
  const t = incident.timestamps || {};
  const tFailure = incident.failure_at;
  const tDetected = incident.detected_at;
  const tInfraReady = ctx.infraReadyAt || null;
  const tBusinessOk = ctx.businessOkAt || t.RECOVERED || null;

  return {
    timestamps: {
      t_failure: tFailure,
      t_detected: tDetected,
      t_classified: t.CLASSIFIED || null,
      t_recovery_started: t.RECOVERY_STARTED || null,
      t_infra_ready: tInfraReady,
      t_business_ok: tBusinessOk
    },
    detection_seconds: seconds(tFailure, tDetected),
    infra_ready_seconds: seconds(tFailure, tInfraReady),
    rto_seconds: seconds(tFailure, tBusinessOk),
    // Measured with the independent prober + write-ack generator in Phase 8.
    rpo_seconds: null,
    downtime_seconds: null,
    data_loss: { count: null, classification: 'not_measured' },
    note: 'rpo/downtime/data_loss are measured in Phase 8 (probes); Phase 6 records timestamps + RTO'
  };
}

module.exports = { compute, seconds };
