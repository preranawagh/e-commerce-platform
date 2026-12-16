'use strict';

// Reporter — writes incident results in three formats:
//   1. JSON  (bcdr/reports/INC-NNN.json)  — machine-readable, full schema
//   2. Markdown (bcdr/reports/INC-NNN.md) — human-readable summary
//   3. CSV row (bcdr/reports/results.csv) — roll-up for comparison tables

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
    service_ready_seconds: m.service_ready_seconds ?? null,
    rto_seconds: m.rto_seconds ?? null,
    rpo_seconds: m.rpo_seconds ?? null,
    downtime_seconds: m.downtime_seconds ?? null,
    data_loss: m.data_loss ?? { count: null, classification: 'not_measured' },
    probe_summary: m.probe_summary || null,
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

// --- Markdown report --------------------------------------------------------

const fmt = (v) => (v === null || v === undefined ? 'n/a' : v);

function toMarkdown(incident) {
  const r = toReport(incident);
  const lines = [];
  const p = (l) => lines.push(l);

  p(`# Incident Report — ${r.incident_id}`);
  p('');
  p(`| Field | Value |`);
  p(`|---|---|`);
  p(`| **Scenario** | ${r.scenario} |`);
  p(`| **Failure class** | ${r.failure_class} |`);
  p(`| **Resource** | ${r.resource} |`);
  p(`| **Policy** | ${r.policy} |`);
  p(`| **Runbook** | ${r.runbook} |`);
  p(`| **Final state** | ${r.state} |`);
  if (r.failure_reason) p(`| **Failure reason** | ${r.failure_reason} |`);
  p('');

  p('## Metrics');
  p('');
  p(`| Metric | Value |`);
  p(`|---|---|`);
  p(`| Detection latency | ${fmt(r.detection_seconds)} s |`);
  p(`| Infrastructure recovery | ${fmt(r.infra_ready_seconds)} s |`);
  p(`| Service recovery | ${fmt(r.service_ready_seconds)} s |`);
  p(`| **RTO (business recovery)** | **${fmt(r.rto_seconds)} s** |`);
  p(`| Downtime (prober) | ${fmt(r.downtime_seconds)} s |`);
  p(`| RPO | ${fmt(r.rpo_seconds)} s |`);
  p(`| Data loss | ${fmt(r.data_loss?.count)} (${r.data_loss?.classification || 'n/a'}) |`);
  p('');

  if (r.probe_summary) {
    p('## Availability Probes');
    p('');
    p(`- Total probes: ${r.probe_summary.probeCount}`);
    p(`- Failed: ${r.probe_summary.failCount}`);
    p(`- First failure: ${fmt(r.probe_summary.firstFailAt)}`);
    p(`- First pass after failure: ${fmt(r.probe_summary.firstPassAfterFailAt)}`);
    p('');
  }

  p('## Validation');
  p('');
  for (const [level, status] of Object.entries(r.validation)) {
    p(`- ${level}: ${status}`);
  }
  p('');

  p('## Recovery Steps');
  p('');
  p(`| Step | Status | Duration |`);
  p(`|---|---|---|`);
  for (const s of r.steps) {
    p(`| ${s.name} | ${s.status} | ${fmt(s.duration_ms)} ms |`);
  }
  p('');

  p('## Timeline');
  p('');
  for (const h of r.history) {
    p(`- **${h.state}** at ${h.at}${h.from ? ` (from ${h.from})` : ''}`);
  }
  p('');

  p(`---`);
  p(`*Generated: ${r.generated_at}*`);

  return lines.join('\n');
}

function writeMarkdown(incident, { dir = REPORTS_DIR } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${incident.incident_id}.md`);
  fs.writeFileSync(file, toMarkdown(incident) + '\n');
  return file;
}

// --- CSV roll-up ------------------------------------------------------------

const CSV_HEADER = 'incident_id,scenario,failure_class,resource,state,detection_s,infra_ready_s,service_ready_s,rto_s,downtime_s,rpo_s,data_loss_count,data_loss_class,generated_at';

function toCsvRow(incident) {
  const r = toReport(incident);
  const f = (v) => (v === null || v === undefined ? '' : v);
  return [
    r.incident_id,
    r.scenario,
    r.failure_class,
    r.resource,
    r.state,
    f(r.detection_seconds),
    f(r.infra_ready_seconds),
    f(r.service_ready_seconds),
    f(r.rto_seconds),
    f(r.downtime_seconds),
    f(r.rpo_seconds),
    f(r.data_loss?.count),
    f(r.data_loss?.classification),
    r.generated_at
  ].join(',');
}

function appendCsv(incident, { dir = REPORTS_DIR } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'results.csv');
  const exists = fs.existsSync(file);
  if (!exists) fs.writeFileSync(file, CSV_HEADER + '\n');
  fs.appendFileSync(file, toCsvRow(incident) + '\n');
  return file;
}

module.exports = { write, read, toReport, toMarkdown, writeMarkdown, toCsvRow, appendCsv, REPORTS_DIR, CSV_HEADER };
