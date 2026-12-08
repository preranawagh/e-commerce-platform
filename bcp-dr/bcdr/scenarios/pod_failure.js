'use strict';

// Scenario 1 — pod failure injector. Deletes ONE ready pod of the target service
// and records the moment of deletion as t_failure. Kubernetes (the ReplicaSet)
// then recreates it; the controller observes and validates that recovery.

const SCENARIO = 'pod_failure';

module.exports = {
  name: SCENARIO,
  failure: 'pod_failure',
  defaultTarget: 'order-service',
  signals: { pod_not_ready: true },

  // { adapter, target, logger } -> { failureAt, detail }
  async inject({ adapter, target = 'order-service', logger } = {}) {
    const log = logger || { info() {} };
    const pods = await adapter.listPods(target);
    const victim = pods.find((p) => p.ready && !p.deleting);
    if (!victim) {
      throw new Error(`no ready ${target} pod to delete (found ${pods.length})`);
    }
    const failureAt = new Date().toISOString();
    const res = await adapter.deletePod(victim.name);
    log.info(`injector: deleted pod ${res.deleted} on ${victim.node || 'n/a'}`);
    return {
      failureAt,
      detail: { action: 'delete_pod', pod: res.deleted, node: victim.node || null, target }
    };
  }
};
