'use strict';

const { classify, FAILURE_CLASSES } = require('../controller/classifier');

describe('classifier (deterministic rules)', () => {
  test('explicit failure strings map to their class', () => {
    expect(classify({ failure: 'pod_failure' }).class).toBe(FAILURE_CLASSES.POD_FAILURE);
    expect(classify({ failure: 'node_failure' }).class).toBe(FAILURE_CLASSES.NODE_FAILURE);
    expect(classify({ failure: 'bad_deployment' }).class).toBe(FAILURE_CLASSES.BAD_DEPLOYMENT);
    expect(classify({ failure: 'db_failure' }).class).toBe(FAILURE_CLASSES.DB_AVAILABILITY_FAILURE);
    expect(classify({ failure: 'data_corruption' }).class).toBe(FAILURE_CLASSES.DATA_CORRUPTION);
    expect(classify({ failure: 'infrastructure_failure' }).class).toBe(FAILURE_CLASSES.INFRASTRUCTURE_FAILURE);
    expect(classify({ failure: 'full_disaster' }).class).toBe(FAILURE_CLASSES.FULL_DISASTER);
  });

  test('derives POD_FAILURE from replica counts', () => {
    expect(classify({ available_replicas: 1, desired_replicas: 2 }).class).toBe(FAILURE_CLASSES.POD_FAILURE);
  });

  test('a healthy replica count does NOT classify as pod failure', () => {
    expect(classify({ available_replicas: 2, desired_replicas: 2 }).class).toBe(FAILURE_CLASSES.UNKNOWN);
  });

  test('derives NODE_FAILURE and DB failure from signals', () => {
    expect(classify({ node_not_ready: true }).class).toBe(FAILURE_CLASSES.NODE_FAILURE);
    expect(classify({ db_reachable: false }).class).toBe(FAILURE_CLASSES.DB_AVAILABILITY_FAILURE);
  });

  test('cluster + db both down → FULL_DISASTER (most severe wins)', () => {
    expect(classify({ cluster_unreachable: true, db_reachable: false }).class).toBe(FAILURE_CLASSES.FULL_DISASTER);
  });

  test('cluster unreachable (db unknown) → INFRASTRUCTURE_FAILURE', () => {
    expect(classify({ cluster_unreachable: true }).class).toBe(FAILURE_CLASSES.INFRASTRUCTURE_FAILURE);
  });

  test('data corruption outranks a plain db availability signal', () => {
    expect(classify({ data_corrupted: true, db_reachable: false }).class).toBe(FAILURE_CLASSES.DATA_CORRUPTION);
  });

  test('unrecognised signals → UNKNOWN (never throws)', () => {
    expect(classify({}).class).toBe(FAILURE_CLASSES.UNKNOWN);
    expect(classify().class).toBe(FAILURE_CLASSES.UNKNOWN);
  });
});
