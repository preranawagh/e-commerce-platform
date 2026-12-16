'use strict';

const { createAvailabilityProber } = require('../probes/availability');
const { createWriteAckGenerator } = require('../probes/write-ack');

describe('Availability Prober', () => {
  test('records probes and computes summary', async () => {
    let callCount = 0;
    const mockFetch = async () => {
      callCount++;
      if (callCount <= 2) return { status: 200, ok: true };
      if (callCount <= 4) return { status: 503, ok: false };
      return { status: 200, ok: true };
    };

    const prober = createAvailabilityProber({
      url: 'http://test/health',
      intervalMs: 50,
      fetchImpl: mockFetch
    });

    prober.start();
    expect(prober.isRunning()).toBe(true);

    await new Promise((r) => setTimeout(r, 350));
    prober.stop();
    expect(prober.isRunning()).toBe(false);

    const results = prober.results();
    expect(results.length).toBeGreaterThanOrEqual(5);

    const summary = prober.summary();
    expect(summary.probeCount).toBe(results.length);
    expect(summary.failCount).toBeGreaterThanOrEqual(2);
    expect(summary.firstFailAt).toBeTruthy();
    expect(summary.firstPassAfterFailAt).toBeTruthy();
    expect(summary.downtimeSeconds).toBeGreaterThan(0);
  });

  test('handles empty results', () => {
    const prober = createAvailabilityProber({ fetchImpl: async () => ({ status: 200 }) });
    const summary = prober.summary();
    expect(summary.probeCount).toBe(0);
    expect(summary.downtimeMs).toBeNull();
  });

  test('handles all-pass scenario', async () => {
    const prober = createAvailabilityProber({
      intervalMs: 30,
      fetchImpl: async () => ({ status: 200, ok: true })
    });
    prober.start();
    await new Promise((r) => setTimeout(r, 120));
    prober.stop();

    const summary = prober.summary();
    expect(summary.failCount).toBe(0);
    expect(summary.firstFailAt).toBeNull();
    expect(summary.downtimeMs).toBeNull();
  });

  test('handles fetch errors', async () => {
    const prober = createAvailabilityProber({
      intervalMs: 30,
      fetchImpl: async () => { throw new Error('ECONNREFUSED'); }
    });
    prober.start();
    await new Promise((r) => setTimeout(r, 100));
    prober.stop();

    const results = prober.results();
    expect(results.every((r) => !r.ok)).toBe(true);
    expect(results[0].error).toBe('ECONNREFUSED');
  });
});

describe('Write-Ack Generator', () => {
  test('records acked writes and verifies', async () => {
    const written = [];
    const gen = createWriteAckGenerator({
      intervalMs: 30,
      enabled: true,
      writeImpl: async (id) => { written.push(id); },
      verifyImpl: async (ids) => ids.slice(0, -1) // simulate losing the last write
    });

    gen.start();
    expect(gen.isRunning()).toBe(true);
    await new Promise((r) => setTimeout(r, 160));
    gen.stop();

    const acked = gen.acked();
    expect(acked.length).toBeGreaterThanOrEqual(3);
    expect(written.length).toBe(acked.length);

    const summary = await gen.verify();
    expect(summary.totalAcked).toBe(acked.length);
    expect(summary.lost).toBe(1);
    expect(summary.classification).toBe('partially_lost');
  });

  test('reports preserved when all present', async () => {
    const gen = createWriteAckGenerator({
      intervalMs: 30,
      enabled: true,
      writeImpl: async () => {},
      verifyImpl: async (ids) => ids
    });
    gen.start();
    await new Promise((r) => setTimeout(r, 100));
    gen.stop();

    const summary = await gen.verify();
    expect(summary.lost).toBe(0);
    expect(summary.classification).toBe('preserved');
  });

  test('disabled generator does nothing', async () => {
    const gen = createWriteAckGenerator({ enabled: false, writeImpl: async () => {} });
    gen.start();
    expect(gen.isRunning()).toBe(false);
    const summary = await gen.verify();
    expect(summary.totalAcked).toBe(0);
    expect(summary.classification).toBe('not_measured');
  });

  test('handles write failures gracefully', async () => {
    let calls = 0;
    const gen = createWriteAckGenerator({
      intervalMs: 30,
      enabled: true,
      writeImpl: async () => {
        calls++;
        if (calls === 2) throw new Error('DB down');
      }
    });
    gen.start();
    await new Promise((r) => setTimeout(r, 130));
    gen.stop();

    const acked = gen.acked();
    expect(acked.length).toBe(calls - 1); // one failed write not acked
  });
});
