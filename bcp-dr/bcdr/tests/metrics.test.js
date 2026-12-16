'use strict';

const { compute, seconds } = require('../controller/metrics');

describe('seconds()', () => {
  test('computes difference in seconds', () => {
    expect(seconds('2026-01-01T10:00:00Z', '2026-01-01T10:02:30Z')).toBe(150);
  });
  test('returns null for missing inputs', () => {
    expect(seconds(null, '2026-01-01T10:00:00Z')).toBeNull();
    expect(seconds('2026-01-01T10:00:00Z', null)).toBeNull();
  });
});

describe('compute()', () => {
  const baseIncident = {
    failure_at: '2026-01-01T10:00:00Z',
    detected_at: '2026-01-01T10:00:01Z',
    timestamps: {
      CLASSIFIED: '2026-01-01T10:00:02Z',
      RECOVERY_STARTED: '2026-01-01T10:00:03Z',
      RECOVERED: '2026-01-01T10:03:00Z'
    }
  };

  test('computes timestamps and RTO without probes', () => {
    const m = compute(baseIncident, { businessOkAt: '2026-01-01T10:03:00Z' });
    expect(m.detection_seconds).toBe(1);
    expect(m.rto_seconds).toBe(180);
    expect(m.downtime_seconds).toBeNull();
    expect(m.rpo_seconds).toBeNull();
    expect(m.data_loss.classification).toBe('not_measured');
  });

  test('includes downtime from probe summary', () => {
    const m = compute(baseIncident, {}, {
      probeSummary: { probeCount: 180, failCount: 115, downtimeSeconds: 115, firstFailAt: 'x', firstPassAfterFailAt: 'y' }
    });
    expect(m.downtime_seconds).toBe(115);
    expect(m.probe_summary.probeCount).toBe(180);
    expect(m.probe_summary.failCount).toBe(115);
  });

  test('includes data loss from write-ack summary', () => {
    const m = compute(baseIncident, {}, {
      writeAckSummary: { totalAcked: 50, presentAfterRecovery: 48, lost: 2, classification: 'partially_lost', lastAckedAt: '2026-01-01T10:02:50Z', lastRecoveredAt: '2026-01-01T10:02:45Z' }
    });
    expect(m.data_loss.count).toBe(2);
    expect(m.data_loss.classification).toBe('partially_lost');
    expect(m.rpo_seconds).toBe(5);
  });

  test('includes infra and service timestamps', () => {
    const m = compute(baseIncident, {
      infraReadyAt: '2026-01-01T10:01:00Z',
      serviceReadyAt: '2026-01-01T10:01:30Z',
      businessOkAt: '2026-01-01T10:03:00Z'
    });
    expect(m.infra_ready_seconds).toBe(60);
    expect(m.service_ready_seconds).toBe(90);
    expect(m.rto_seconds).toBe(180);
  });
});
