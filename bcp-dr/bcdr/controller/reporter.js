'use strict';

// Reporter. Phase 6 writes the incident report as JSON to bcdr/reports/INC-<n>.json
// (decision D7: JSON files, archived to GCS later). The human-readable Markdown
// version and the results.csv roll-up are Phase 8. The JSON already follows the
// final schema (blueprint §17) so nothing downstream has to change.

const fs = require('fs');
const path = require('path');

const REPORTS_DIR = path.join(__dirname, '..', 'reports');

function toReport(incident) {
  const m = incident.metrics || {};
  return {
    incident_id: incident.incident_id,
    scenario: incident.scenario,
    failure: incident.failure,
    failure_class: incident.classification ? incident.classification.class : null,
    resource: incident.resource,
    policy: incident.policy,
    runbook: incident.runbook,
    state: incident.state,
    failure_reason: incident.failure_reason || null,
    timestamps: m.timestamps || incident.timestamps || {},
    detection_seconds: m.detection_seconds ?? null,
    infra_ready_seconds: m.infra_ready_seconds ?? null,
    rto_seconds: m.rto_seconds ?? null,
    rpo_seconds: m.rpo_seconds ?? null,
    downtime_seconds: m.downtime_seconds ?? null,
    data_loss: m.data_loss ?? { count: null, classification: 'not_measured' },
    validation: incident.validation || {},
    steps: incident.steps || [],
    history: incident.history || [],
    generated_at: new Date().toISOString()
  };
}

function write(incident, { dir = REPORTS_DIR } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${incident.incident_id}.json`);
  fs.writeFileSync(file, JSON.stringify(toReport(incident), null, 2) + '\n');
  return file;
}

function read(incidentId, { dir = REPORTS_DIR } = {}) {
  const file = path.join(dir, `${incidentId}.json`);
  if (!fs.existsSync(file)) throw new Error(`no report for ${incidentId} at ${file}`);
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

module.exports = { write, read, toReport, REPORTS_DIR };
