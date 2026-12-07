'use strict';

// Deterministic classifier. Rules/policy tables only — NO AI/ML (ground rule 3).
// Maps the signals an incident carries to exactly one failure class. Rules are
// evaluated in order; the first match wins. Pure and synchronous → unit-tested.

const FAILURE_CLASSES = Object.freeze({
  POD_FAILURE: 'POD_FAILURE',
  NODE_FAILURE: 'NODE_FAILURE',
  BAD_DEPLOYMENT: 'BAD_DEPLOYMENT',
  DB_AVAILABILITY_FAILURE: 'DB_AVAILABILITY_FAILURE',
  DATA_CORRUPTION: 'DATA_CORRUPTION',
  INFRASTRUCTURE_FAILURE: 'INFRASTRUCTURE_FAILURE',
  FULL_DISASTER: 'FULL_DISASTER',
  UNKNOWN: 'UNKNOWN'
});

// Each rule: { class, when(signals) -> boolean, why }. Order matters: the more
// catastrophic / specific signals are checked first.
const RULES = [
  {
    class: FAILURE_CLASSES.FULL_DISASTER,
    why: 'control plane and data plane both unreachable',
    when: (s) => s.failure === 'full_disaster' || (s.cluster_unreachable === true && s.db_reachable === false)
  },
  {
    class: FAILURE_CLASSES.INFRASTRUCTURE_FAILURE,
    why: 'cluster/nodes gone — needs reconstruction',
    when: (s) => s.failure === 'infrastructure_failure' || s.cluster_unreachable === true
  },
  {
    class: FAILURE_CLASSES.DATA_CORRUPTION,
    why: 'data integrity violated — needs point-in-time restore',
    when: (s) => s.failure === 'data_corruption' || s.data_corrupted === true
  },
  {
    class: FAILURE_CLASSES.DB_AVAILABILITY_FAILURE,
    why: 'database not reachable but cluster is up',
    when: (s) => s.failure === 'db_failure' || s.failure === 'db_availability' || s.db_reachable === false
  },
  {
    class: FAILURE_CLASSES.BAD_DEPLOYMENT,
    why: 'new revision failing readiness / crash-looping',
    when: (s) => s.failure === 'bad_deployment' || s.bad_revision === true
  },
  {
    class: FAILURE_CLASSES.NODE_FAILURE,
    why: 'a node is NotReady/Unknown',
    when: (s) => s.failure === 'node_failure' || s.node_not_ready === true
  },
  {
    class: FAILURE_CLASSES.POD_FAILURE,
    why: 'pod(s) missing/not-ready while the Deployment and node are otherwise healthy',
    when: (s) =>
      s.failure === 'pod_failure' ||
      s.pod_not_ready === true ||
      (typeof s.available_replicas === 'number' &&
        typeof s.desired_replicas === 'number' &&
        s.available_replicas < s.desired_replicas)
  }
];

// signals: a plain object describing what the detector observed. Returns
// { class, why } — never throws; an unrecognised signal set is UNKNOWN so the
// policy layer can route it to a no-op/escalation rather than crashing.
function classify(signals = {}) {
  for (const rule of RULES) {
    if (rule.when(signals)) {
      return { class: rule.class, why: rule.why };
    }
  }
  return { class: FAILURE_CLASSES.UNKNOWN, why: 'no classification rule matched the observed signals' };
}

module.exports = { classify, FAILURE_CLASSES, RULES };
