'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const reporter = require('../controller/reporter');

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'bcdr-reporter-'));
}

function sampleIncident(overrides = {}) {
  return {
    incident_id: 'INC-099',
    scenario: 'pod-failure',
    failure: 'pod_failure',
    classification: { class: 'POD_FAILURE', why: 'pod_not_ready signal' },
    resource: 'order-service',
    policy: 'kubernetes_self_healing',
    runbook: 'pod_failure.yaml',
    state: 'RECOVERED',
    failure_reason: null,
    timestamps: { DETECTED: '2026-01-01T10:00:01Z', CLASSIFIED: '2026-01-01T10:00:02Z', RECOVERED: '2026-01-01T10:03:00Z' },
    failure_at: '2026-01-01T10:00:00Z',
    detected_at: '2026-01-01T10:00:01Z',
    validation: { infrastructure: 'PASS', service: 'PASS', api: 'PASS', database: 'PASS', business: 'PASS' },
    steps: [
      { name: 'verify_failure', started_at: '2026-01-01T10:00:03Z', ended_at: '2026-01-01T10:00:04Z', duration_ms: 1000, status: 'PASS' },
      { name: 'wait_for_pod_ready', started_at: '2026-01-01T10:00:04Z', ended_at: '2026-01-01T10:02:00Z', duration_ms: 116000, status: 'PASS' },
      { name: 'validate_application', started_at: '2026-01-01T10:02:00Z', ended_at: '2026-01-01T10:02:30Z', duration_ms: 30000, status: 'PASS' }
    ],
    history: [
      { state: 'DETECTED', at: '2026-01-01T10:00:01Z' },
      { state: 'CLASSIFIED', at: '2026-01-01T10:00:02Z', from: 'DETECTED' },
      { state: 'RECOVERED', at: '2026-01-01T10:03:00Z', from: 'VALIDATING' }
    ],
    metrics: {
      timestamps: { t_failure: '2026-01-01T10:00:00Z', t_detected: '2026-01-01T10:00:01Z', t_business_ok: '2026-01-01T10:03:00Z' },
      detection_seconds: 1,
      infra_ready_seconds: 120,
      service_ready_seconds: null,
      rto_seconds: 180,
      rpo_seconds: null,
      downtime_seconds: 115,
      data_loss: { count: 0, classification: 'preserved' },
      probe_summary: { probeCount: 180, failCount: 115, firstFailAt: '2026-01-01T10:00:01Z', firstPassAfterFailAt: '2026-01-01T10:01:56Z' }
    },
    ...overrides
  };
}

describe('Reporter — Markdown', () => {
  test('toMarkdown produces valid Markdown with all sections', () => {
    const md = reporter.toMarkdown(sampleIncident());
    expect(md).toContain('# Incident Report — INC-099');
    expect(md).toContain('pod-failure');
    expect(md).toContain('POD_FAILURE');
    expect(md).toContain('180 s');
    expect(md).toContain('115 s');
    expect(md).toContain('## Metrics');
    expect(md).toContain('## Validation');
    expect(md).toContain('## Recovery Steps');
    expect(md).toContain('## Timeline');
    expect(md).toContain('## Availability Probes');
    expect(md).toContain('180'); // probeCount
  });

  test('writeMarkdown creates a .md file', () => {
    const dir = tmpDir();
    const file = reporter.writeMarkdown(sampleIncident(), { dir });
    expect(fs.existsSync(file)).toBe(true);
    expect(file.endsWith('.md')).toBe(true);
    const content = fs.readFileSync(file, 'utf8');
    expect(content).toContain('# Incident Report');
    fs.rmSync(dir, { recursive: true });
  });
});

describe('Reporter — CSV', () => {
  test('toCsvRow produces the right number of columns', () => {
    const row = reporter.toCsvRow(sampleIncident());
    const cols = row.split(',');
    const headerCols = reporter.CSV_HEADER.split(',');
    expect(cols.length).toBe(headerCols.length);
    expect(cols[0]).toBe('INC-099');
    expect(cols[1]).toBe('pod-failure');
  });

  test('appendCsv creates file with header on first call, appends on second', () => {
    const dir = tmpDir();
    const file1 = reporter.appendCsv(sampleIncident(), { dir });
    expect(fs.existsSync(file1)).toBe(true);
    const content1 = fs.readFileSync(file1, 'utf8');
    const lines1 = content1.trim().split('\n');
    expect(lines1.length).toBe(2);
    expect(lines1[0]).toBe(reporter.CSV_HEADER);

    reporter.appendCsv(sampleIncident({ incident_id: 'INC-100' }), { dir });
    const content2 = fs.readFileSync(file1, 'utf8');
    const lines2 = content2.trim().split('\n');
    expect(lines2.length).toBe(3);
    fs.rmSync(dir, { recursive: true });
  });
});

describe('Reporter — JSON (existing)', () => {
  test('write and read round-trip', () => {
    const dir = tmpDir();
    reporter.write(sampleIncident(), { dir });
    const r = reporter.read('INC-099', { dir });
    expect(r.incident_id).toBe('INC-099');
    expect(r.rto_seconds).toBe(180);
    expect(r.probe_summary.probeCount).toBe(180);
    fs.rmSync(dir, { recursive: true });
  });

  test('toReport includes new fields', () => {
    const r = reporter.toReport(sampleIncident());
    expect(r).toHaveProperty('service_ready_seconds');
    expect(r).toHaveProperty('probe_summary');
    expect(r.probe_summary.probeCount).toBe(180);
  });
});
