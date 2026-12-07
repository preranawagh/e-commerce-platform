'use strict';

// Incident state machine. Pure and synchronous: it holds no I/O, so it is
// exhaustively unit-tested. Every accepted transition is timestamped, which is
// what the metrics module (Phase 8) later reads to compute RTO/RPO/downtime.
//
//   DETECTED → CLASSIFIED → RECOVERY_STARTED → RECOVERING → VALIDATING → RECOVERED
//                                                               └→ VALIDATION_FAILED → RECOVERY_FAILED
//   (any non-terminal state) ───────────────────────────────────────→ RECOVERY_FAILED

const STATES = Object.freeze({
  DETECTED: 'DETECTED',
  CLASSIFIED: 'CLASSIFIED',
  RECOVERY_STARTED: 'RECOVERY_STARTED',
  RECOVERING: 'RECOVERING',
  VALIDATING: 'VALIDATING',
  RECOVERED: 'RECOVERED',
  VALIDATION_FAILED: 'VALIDATION_FAILED',
  RECOVERY_FAILED: 'RECOVERY_FAILED'
});

const TERMINAL = Object.freeze([STATES.RECOVERED, STATES.RECOVERY_FAILED]);

// Allowed "happy path" / explicit transitions. RECOVERY_FAILED is reachable
// from any non-terminal state (handled separately) so a step error can always
// abort the incident.
const TRANSITIONS = Object.freeze({
  DETECTED: [STATES.CLASSIFIED],
  CLASSIFIED: [STATES.RECOVERY_STARTED],
  RECOVERY_STARTED: [STATES.RECOVERING],
  RECOVERING: [STATES.VALIDATING],
  VALIDATING: [STATES.RECOVERED, STATES.VALIDATION_FAILED],
  VALIDATION_FAILED: [STATES.RECOVERY_FAILED],
  RECOVERED: [],
  RECOVERY_FAILED: []
});

class IllegalTransitionError extends Error {
  constructor(from, to) {
    super(`illegal incident transition: ${from} → ${to}`);
    this.name = 'IllegalTransitionError';
    this.from = from;
    this.to = to;
  }
}

class Tracker {
  // `clock` is injectable so tests get deterministic timestamps.
  constructor(incident, { clock = () => new Date() } = {}) {
    this.incident = incident;
    this._clock = clock;
    const at = this._iso();
    incident.state = STATES.DETECTED;
    incident.timestamps = { DETECTED: at };
    incident.history = [{ state: STATES.DETECTED, at }];
  }

  _iso() {
    return this._clock().toISOString();
  }

  get state() {
    return this.incident.state;
  }

  isTerminal() {
    return TERMINAL.includes(this.incident.state);
  }

  canTransition(to) {
    const from = this.incident.state;
    if (TERMINAL.includes(from)) return false;
    if (to === STATES.RECOVERY_FAILED) return true; // abort is always legal from non-terminal
    return (TRANSITIONS[from] || []).includes(to);
  }

  transition(to) {
    const from = this.incident.state;
    if (!this.canTransition(to)) {
      throw new IllegalTransitionError(from, to);
    }
    const at = this._iso();
    this.incident.state = to;
    this.incident.timestamps[to] = at;
    this.incident.history.push({ state: to, at, from });
    return this.incident;
  }

  // Transition only if the machine is not already in/past the target; used by
  // the executor so re-entering VALIDATING for a second validate step is a no-op.
  transitionOnce(to) {
    if (this.incident.state === to) return this.incident;
    return this.transition(to);
  }

  fail(reason) {
    if (this.isTerminal()) return this.incident;
    this.incident.failure_reason = reason || this.incident.failure_reason || 'unknown';
    return this.transition(STATES.RECOVERY_FAILED);
  }
}

module.exports = { Tracker, STATES, TERMINAL, TRANSITIONS, IllegalTransitionError };
