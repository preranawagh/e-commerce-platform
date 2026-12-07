'use strict';

const { resolve, loadPolicyTable, loadRunbook } = require('../controller/policy');
const { FAILURE_CLASSES } = require('../controller/classifier');

describe('policy table + runbook loading', () => {
  test('policy.yaml parses and has a POD_FAILURE entry', () => {
    const table = loadPolicyTable();
    expect(table.policies.POD_FAILURE.runbook).toBe('pod_failure.yaml');
    expect(table.policies.POD_FAILURE.mechanism).toBe('kubernetes_self_healing');
  });

  test('resolve(POD_FAILURE) returns the parsed runbook with normalised steps', () => {
    const resolved = resolve(FAILURE_CLASSES.POD_FAILURE);
    expect(resolved.mechanism).toBe('kubernetes_self_healing');
    expect(resolved.runbookName).toBe('pod_failure.yaml');
    expect(Array.isArray(resolved.runbook.steps)).toBe(true);
    // every step normalised to an object with a name
    for (const step of resolved.runbook.steps) {
      expect(typeof step.name).toBe('string');
    }
    const names = resolved.runbook.steps.map((s) => s.name);
    expect(names).toEqual([
      'verify_failure',
      'allow_kubernetes_recovery',
      'wait_for_pod_ready',
      'validate_application',
      'validate_business_transaction',
      'record_metrics'
    ]);
  });

  test('wait_for_pod_ready carries its params and timeout', () => {
    const rb = loadRunbook('pod_failure.yaml');
    const wait = rb.steps.find((s) => s.name === 'wait_for_pod_ready');
    expect(wait.params.deployment).toBe('order-service');
    expect(wait.timeout_seconds).toBe(180);
  });

  test('an unknown failure class throws', () => {
    expect(() => resolve('NONSENSE')).toThrow(/no policy for failure class/);
  });
});
