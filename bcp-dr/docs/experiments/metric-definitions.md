# CloudResilience — Metric Definitions

> **Frozen before experiments begin.** Do not change these definitions
> mid-evaluation; every incident report and the results CSV use them.

## Timestamps (recorded per incident)

| Symbol | Meaning | Source |
|---|---|---|
| `t_failure` | Moment the fault is injected | Scenario injector |
| `t_detected` | Detector creates the incident | Detector module |
| `t_classified` | Classifier assigns a failure class | Classifier module |
| `t_recovery_started` | Executor begins the first recovery step | Executor module |
| `t_infra_ready` | Level 1 (infrastructure) validation passes | Validator / executor |
| `t_service_ready` | Levels 2–4 (service, API, database) pass | Validator / executor |
| `t_business_ok` | Level 5 (business transaction) passes = recovery complete | Validator / executor |

## Derived Metrics

| Metric | Formula | Unit | Notes |
|---|---|---|---|
| **Detection latency** | `t_detected − t_failure` | seconds | How fast the controller notices the fault |
| **RTO (Recovery Time Objective, measured)** | `t_business_ok − t_failure` | seconds | End-to-end: from fault to a real customer transaction succeeding |
| **Infrastructure recovery** | `t_infra_ready − t_failure` | seconds | Shows the gap between "pods are running" and "business works" |
| **Service recovery** | `t_service_ready − t_failure` | seconds | Shows when health/readiness + API + DB pass |
| **Downtime** | First failed availability probe → first successful business probe | seconds | Measured by the independent availability prober polling every 1 s |
| **RPO (Recovery Point Objective, measured)** | `t_failure − t_last_recovered_write` | seconds | Meaningful only for data-loss scenarios (DB failover, PITR) |
| **Data loss** | `acked_writes_before − writes_present_after` | count | From the write-ack load generator |

## Data-loss Classification

| Value | Meaning |
|---|---|
| `preserved` | All acknowledged writes present after recovery (count = 0) |
| `partially_lost` | Some acknowledged writes missing (count > 0) |
| `restored_from_earlier_point` | PITR restored to a point before the last ack (count > 0) |
| `not_measured` | Scenario does not involve data (pod/node/bad-deploy) |

## Measurement Instruments

### Availability Prober (`bcdr/probes/availability.js`)

- Polls a configurable health endpoint every **1 second**
- Records timestamped `{ok, status, latencyMs}` entries
- Started before fault injection, stopped after `t_business_ok`
- Output: array of probe results, plus `firstFailAt` / `firstPassAfterFailAt`

### Write-Ack Load Generator (`bcdr/probes/write-ack.js`)

- Creates lightweight heartbeat writes (order-like rows or dedicated probe rows)
- Logs every write with `{writeId, ackedAt}` on success
- After recovery, queries which write IDs are present
- Output: `{totalAcked, presentAfterRecovery, lost, classification}`

## Report Schema

Each incident produces:

1. `bcdr/reports/INC-NNN.json` — machine-readable, full schema
2. `bcdr/reports/INC-NNN.md` — human-readable Markdown summary
3. A row appended to `bcdr/reports/results.csv`
