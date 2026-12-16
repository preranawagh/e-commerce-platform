'use strict';

// Scenario 4 — DB availability failure. Triggers a Cloud SQL HA failover
// (or restart). The regional standby takes over; the app reconnects via the
// same private IP. The controller waits for Cloud SQL to reach RUNNABLE, then
// validates the full application + business transaction.
//
// Key metric: RTO + downtime + data loss (expected ≈ 0 for HA failover).

const SCENARIO = 'db_failure';

module.exports = {
  name: SCENARIO,
  failure: 'db_failure',
  defaultTarget: 'order-service',
  signals: { db_reachable: false },

  async inject({ cloudSqlAdapter, logger } = {}) {
    const log = logger || { info() {} };
    if (!cloudSqlAdapter) throw new Error('scenario db-failure requires a cloudSqlAdapter');

    const before = await cloudSqlAdapter.getInstance();
    log.info(`injector: Cloud SQL ${before.name} state=${before.state} HA=${before.availabilityType}`);

    const failureAt = new Date().toISOString();
    const res = await cloudSqlAdapter.triggerFailover();
    log.info(`injector: triggered failover on ${res.instance}`);

    return {
      failureAt,
      detail: { action: 'cloudsql_failover', instance: res.instance, previousState: before.state }
    };
  }
};
