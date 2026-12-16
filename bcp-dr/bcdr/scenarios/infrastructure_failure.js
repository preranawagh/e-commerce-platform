'use strict';

// Scenario 6 — Infrastructure loss. Destroys the GKE cluster (keeping the DB
// or restoring from backup) using terraform destroy, then rebuilds everything
// with terraform apply → deploy application → validate. This is the most
// catastrophic scenario and the longest to recover.
//
// Key metric: RTO (end-to-end rebuild time) + RPO.

const SCENARIO = 'infrastructure_failure';

module.exports = {
  name: SCENARIO,
  failure: 'infrastructure_failure',
  defaultTarget: 'order-service',
  signals: { cluster_unreachable: true },

  async inject({ terraformAdapter, logger } = {}) {
    const log = logger || { info() {} };
    if (!terraformAdapter) throw new Error('scenario infrastructure-failure requires a terraformAdapter');

    log.info('injector: destroying infrastructure via terraform destroy');
    const failureAt = new Date().toISOString();
    const res = await terraformAdapter.destroy();
    log.info(`injector: terraform destroy complete — ${res.output?.slice(-200) || 'done'}`);

    return {
      failureAt,
      detail: { action: 'terraform_destroy', output: res.output?.slice(-200) }
    };
  }
};
