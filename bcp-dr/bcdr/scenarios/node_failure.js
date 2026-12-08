'use strict';

// Scenario 2 — node failure injector. Picks a node that is hosting a ready pod of
// the target service and fails it (cordon + evict its pods on a real cluster; drop
// them in the mock). Records that moment as t_failure. Kubernetes then reschedules
// the evicted pods onto the surviving nodes; the controller observes and validates
// that recovery.

const SCENARIO = 'node_failure';

module.exports = {
  name: SCENARIO,
  failure: 'node_failure',
  defaultTarget: 'order-service',
  signals: { node_not_ready: true },

  // { adapter, target, logger } -> { failureAt, detail }
  async inject({ adapter, target = 'order-service', logger } = {}) {
    const log = logger || { info() {} };
    const pods = await adapter.listPods(target);
    const host = (pods.find((p) => p.ready && !p.deleting) || pods[0] || {}).node;
    if (!host) {
      throw new Error(`no node hosting a ready ${target} pod (found ${pods.length} pod(s))`);
    }
    const failureAt = new Date().toISOString();
    const res = await adapter.failNode(host);
    const evicted = res.evicted || [];
    log.info(`injector: failed node ${host} (evicted ${evicted.length} pod(s))`);
    return {
      failureAt,
      detail: { action: 'fail_node', node: host, evicted, target }
    };
  }
};
