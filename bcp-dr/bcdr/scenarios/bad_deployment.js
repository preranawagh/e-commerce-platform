'use strict';

// Scenario 3 — bad deployment injector. Rolls out a broken revision of the target
// Deployment (an unpullable image), so its new pods never become ready and the
// Deployment goes degraded. Records that moment as t_failure. The recovery
// mechanism is a Kubernetes rollback (handled by the runbook's rollback_deployment
// step); the controller observes and validates that recovery.

const SCENARIO = 'bad_deployment';

module.exports = {
  name: SCENARIO,
  failure: 'bad_deployment',
  defaultTarget: 'order-service',
  signals: { bad_revision: true },

  // { adapter, target, logger } -> { failureAt, detail }
  async inject({ adapter, target = 'order-service', logger } = {}) {
    const log = logger || { info() {} };
    const failureAt = new Date().toISOString();
    const res = await adapter.applyBadRevision(target);
    log.info(`injector: rolled out bad revision of ${target}${res.revision ? ` (revision ${res.revision})` : ''}`);
    return {
      failureAt,
      detail: { action: 'bad_deployment', deployment: target, revision: res.revision ?? null }
    };
  }
};
