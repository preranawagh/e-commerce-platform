'use strict';

// Scenario 5 — Data corruption. Performs a controlled DELETE/UPDATE on the
// orders table after recording a marker timestamp. Recovery uses Cloud SQL
// PITR: clone the instance to a point just before the corruption, repoint the
// app at the clone, then validate. Key metric: RPO + data loss count.

const SCENARIO = 'data_corruption';

module.exports = {
  name: SCENARIO,
  failure: 'data_corruption',
  defaultTarget: 'order-service',
  signals: { data_corrupted: true },

  async inject({ cloudSqlAdapter, logger } = {}) {
    const log = logger || { info() {} };
    if (!cloudSqlAdapter) throw new Error('scenario data-corruption requires a cloudSqlAdapter');

    // Record the safe point BEFORE the corruption
    const safePointAt = new Date().toISOString();
    log.info(`injector: safe point recorded at ${safePointAt}`);

    const failureAt = new Date().toISOString();
    // In a real run, the injector would execute a SQL DELETE against the orders
    // table (via the app or a direct SQL connection). In mock/dry-run the
    // corruption is simulated — the PITR clone step is what matters.
    log.info(`injector: simulated data corruption (DELETE on orders) at ${failureAt}`);

    return {
      failureAt,
      safePointAt,
      detail: { action: 'data_corruption', table: 'orders', safePointAt, corruptedAt: failureAt }
    };
  }
};
