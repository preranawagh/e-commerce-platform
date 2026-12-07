'use strict';

// Detector: turns an observed fault into an incident record. In Phase 6 it is
// driven by `bcdr simulate` (which tells it what was injected); the polling
// detector (watch K8s events + /ready + DB ping) is Phase 9 work and plugs in
// here behind the same `detect()` output shape.

const fs = require('fs');
const path = require('path');

const REPORTS_DIR = path.join(__dirname, '..', 'reports');

// Incident id: INC-NNN, sequence derived from existing report files so ids are
// stable and human-readable across runs. Falls back to a timestamp id if the
// reports dir is unreadable.
function nextIncidentId(dir = REPORTS_DIR) {
  try {
    const nums = fs
      .readdirSync(dir)
      .map((f) => /^INC-(\d+)\.json$/.exec(f))
      .filter(Boolean)
      .map((m) => Number(m[1]));
    const next = (nums.length ? Math.max(...nums) : 0) + 1;
    return `INC-${String(next).padStart(3, '0')}`;
  } catch {
    return `INC-${Date.now()}`;
  }
}

// input: { scenario, resource, failure, signals, detectedAt?, failureAt?, idFn? }
// returns the initial incident object (state is set by the Tracker afterwards).
function detect(input) {
  const detectedAt = (input.detectedAt || new Date()).toISOString?.() || input.detectedAt || new Date().toISOString();
  // The id sequence must be counted from the SAME directory the reporter writes
  // to, otherwise ids collide when a custom reportsDir is used (e.g. in tests).
  const idFn = input.idFn || (() => nextIncidentId(input.reportsDir || REPORTS_DIR));
  return {
    incident_id: idFn(),
    scenario: input.scenario,
    resource: input.resource,
    failure: input.failure,
    signals: input.signals || { failure: input.failure, resource: input.resource },
    failure_at: input.failureAt || null,
    detected_at: detectedAt,
    classification: null,
    policy: null,
    runbook: null,
    steps: [],
    validation: {},
    metrics: {},
    state: null
  };
}

module.exports = { detect, nextIncidentId, REPORTS_DIR };
