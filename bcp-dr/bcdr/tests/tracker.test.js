'use strict';

const { Tracker, STATES, IllegalTransitionError } = require('../controller/tracker');

// A fixed clock so timestamps are deterministic.
function fixedClock(startMs = 0, stepMs = 1000) {
  let t = startMs;
  return () => {
    const d = new Date(t);
    t += stepMs;
    return d;
  };
}

function newIncident() {
  return { incident_id: 'INC-TEST' };
}

describe('Tracker state machine', () => {
  test('starts in DETECTED and timestamps it', () => {
    const tr = new Tracker(newIncident(), { clock: fixedClock() });
    expect(tr.state).toBe(STATES.DETECTED);
    expect(tr.incident.timestamps.DETECTED).toBeDefined();
    expect(tr.incident.history).toHaveLength(1);
  });

  test('walks the full happy path to RECOVERED', () => {
    const tr = new Tracker(newIncident(), { clock: fixedClock() });
    for (const s of [
      STATES.CLASSIFIED,
      STATES.RECOVERY_STARTED,
      STATES.RECOVERING,
      STATES.VALIDATING,
      STATES.RECOVERED
    ]) {
      tr.transition(s);
    }
    expect(tr.state).toBe(STATES.RECOVERED);
    expect(tr.isTerminal()).toBe(true);
    expect(Object.keys(tr.incident.timestamps)).toHaveLength(6);
  });

  test('rejects an illegal transition', () => {
    const tr = new Tracker(newIncident(), { clock: fixedClock() });
    expect(() => tr.transition(STATES.RECOVERED)).toThrow(IllegalTransitionError);
    expect(tr.state).toBe(STATES.DETECTED);
  });

  test('VALIDATING can go to VALIDATION_FAILED then RECOVERY_FAILED', () => {
    const tr = new Tracker(newIncident(), { clock: fixedClock() });
    tr.transition(STATES.CLASSIFIED);
    tr.transition(STATES.RECOVERY_STARTED);
    tr.transition(STATES.RECOVERING);
    tr.transition(STATES.VALIDATING);
    tr.transition(STATES.VALIDATION_FAILED);
    tr.transition(STATES.RECOVERY_FAILED);
    expect(tr.state).toBe(STATES.RECOVERY_FAILED);
    expect(tr.isTerminal()).toBe(true);
  });

  test('fail() aborts from any non-terminal state', () => {
    const tr = new Tracker(newIncident(), { clock: fixedClock() });
    tr.transition(STATES.CLASSIFIED);
    tr.fail('boom');
    expect(tr.state).toBe(STATES.RECOVERY_FAILED);
    expect(tr.incident.failure_reason).toBe('boom');
  });

  test('fail() on a terminal state is a no-op', () => {
    const tr = new Tracker(newIncident(), { clock: fixedClock() });
    tr.transition(STATES.CLASSIFIED);
    tr.transition(STATES.RECOVERY_STARTED);
    tr.transition(STATES.RECOVERING);
    tr.transition(STATES.VALIDATING);
    tr.transition(STATES.RECOVERED);
    tr.fail('late');
    expect(tr.state).toBe(STATES.RECOVERED);
  });

  test('transitionOnce is a no-op when already in the target state', () => {
    const tr = new Tracker(newIncident(), { clock: fixedClock() });
    tr.transition(STATES.CLASSIFIED);
    tr.transition(STATES.RECOVERY_STARTED);
    tr.transition(STATES.RECOVERING);
    tr.transitionOnce(STATES.VALIDATING);
    const len = tr.incident.history.length;
    tr.transitionOnce(STATES.VALIDATING);
    expect(tr.incident.history.length).toBe(len);
  });

  test('no transition out of a terminal state', () => {
    const tr = new Tracker(newIncident(), { clock: fixedClock() });
    tr.transition(STATES.CLASSIFIED);
    tr.fail('x');
    expect(tr.canTransition(STATES.CLASSIFIED)).toBe(false);
  });
});
