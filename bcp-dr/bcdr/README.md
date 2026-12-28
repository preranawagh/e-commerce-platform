# CloudResilience BCDR Controller (`bcdr/`)

The application-aware control layer. It **coordinates** the recovery mechanisms
that already exist (Kubernetes self-healing, Cloud SQL HA/PITR, Terraform) around
the microservices app, and then **proves** recovery happened — infrastructure
recovered → application recovered → **business transaction recovered** — recording
RTO / RPO / downtime / data-loss evidence in an incident report.

It does **not** reimplement self-healing. For a pod failure the ReplicaSet
recreates the pod; the controller verifies, observes, waits, and validates.

> **Phase status.** Phases 6–9 complete: controller, real 5-level validator,
> measured RTO/RPO/downtime/data-loss via probes, and all **6 failure
> scenarios** (pod, node, bad-deployment, DB failover, data corruption/PITR,
> infrastructure loss) — all passing in mock/dry-run (**67/67 tests**). Phase
> 10 (real-cluster experiments & evaluation) is in progress.

## Layout

```
bcdr/
├── cli.js                      bcdr simulate | report | validate | summary | list
├── controller/
│   ├── index.js                orchestrator: detect→classify→policy→execute→probes→validate→report
│   ├── detector.js             fault → incident record
│   ├── classifier.js           signals → failure class (pure rules table, no AI/ML)
│   ├── policy.js                failure class → runbook (loads policy.yaml + runbook)
│   ├── executor.js             runs runbook steps (timeouts/retries), drives the state machine
│   ├── tracker.js              incident state machine, timestamps every transition
│   ├── validator.js            real 5-level validator: infra → service → API → database → business
│   ├── metrics.js              RTO/RPO/downtime/data-loss computation from probe summaries
│   └── reporter.js             writes reports/INC-<n>.json + .md, appends results.csv
├── adapters/
│   ├── kubernetes.js           kubectl wrapper + in-memory mock (scenarios 1–3)
│   ├── cloudsql.js             gcloud sql wrapper + mock (scenarios 4–5: failover, PITR clone)
│   └── terraform.js            terraform CLI wrapper + mock (scenario 6: destroy/apply)
├── probes/
│   ├── availability.js         polls a health endpoint every 1s → downtime
│   └── write-ack.js            continuous write/verify → RPO + data-loss classification
├── policy/policy.yaml          failure class → runbook map (blueprint §13)
├── runbooks/                   pod_failure, node_failure, bad_deployment, db_failure,
│                                data_restore, infrastructure_failure (one per scenario)
├── scenarios/                  fault injectors — one per scenario, registered in index.js
├── reports/                    generated INC-<n>.json / .md + results.csv (git-ignored except .gitkeep)
└── tests/                      11 suites / 67 tests — classifier, policy, tracker, executor,
                                 validator, probes, reporter, metrics, scenarios (all 6)
```

## State machine

```
DETECTED → CLASSIFIED → RECOVERY_STARTED → RECOVERING → VALIDATING → RECOVERED
                                                            └→ VALIDATION_FAILED → RECOVERY_FAILED
(any non-terminal state) ─────────────────────────────────────────→ RECOVERY_FAILED
```

## Scenarios

| # | Scenario | Failure class | Mechanism | Adapter |
|---|---|---|---|---|
| 1 | `pod-failure` | POD_FAILURE | Kubernetes self-healing | kubernetes.js |
| 2 | `node-failure` | NODE_FAILURE | Kubernetes rescheduling | kubernetes.js |
| 3 | `bad-deployment` | BAD_DEPLOYMENT | Kubernetes rollback | kubernetes.js |
| 4 | `db-failure` | DB_AVAILABILITY_FAILURE | Cloud SQL HA failover | cloudsql.js |
| 5 | `data-corruption` | DATA_CORRUPTION | Cloud SQL PITR restore | cloudsql.js |
| 6 | `infrastructure-failure` | INFRASTRUCTURE_FAILURE | Terraform reconstruction | terraform.js |

## Usage

```bash
cd bcp-dr/bcdr
npm install

node cli.js list                                # list all 6 scenarios

# Mock/dry-run mode — no cluster or cloud needed, used by CI and development:
node cli.js simulate pod-failure --dry-run
node cli.js simulate db-failure --dry-run
node cli.js simulate infrastructure-failure --dry-run

# Against a real cluster (kind or GKE): point kubectl/gcloud/terraform at it, drop --dry-run:
kubectl config use-context kind-cloudresilience
node cli.js simulate pod-failure --target order-service

node cli.js report INC-001        # print a saved report (metrics, steps, timeline)
node cli.js validate              # run the 5-level validator standalone
node cli.js summary               # all incidents side by side (RTO/RPO/downtime/data-loss)
node cli.js summary --csv         # same, written to reports/results.csv

npm test                          # 67 tests across 11 suites
```

`--dry-run` (or `BCDR_MOCK_K8S=1` / mock mode on the Cloud SQL and Terraform
adapters) swaps in in-memory adapters so the whole state machine — including
availability probing and write-ack verification — runs to `RECOVERED`
deterministically, without touching a real cluster, database, or cloud spend.

Namespace defaults to `cloudresilience` (`BCDR_NAMESPACE` to override). Cloud
SQL/Terraform real-mode env vars: `BCDR_GCP_PROJECT`, `BCDR_CLOUDSQL_INSTANCE`,
`BCDR_TF_DIR`.

## Definition of Done

**Phase 6–9 (done):** all 6 scenarios walk the state machine to `RECOVERED`
through the real 5-level validator, with measured RTO/RPO/downtime/data-loss
and a written incident report, in mock/dry-run mode. ✅

**Phase 10 (in progress):** the same scenarios run N≥5 times against the real
GKE cluster, Cloud SQL instance and Terraform state, with results aggregated
into the evaluation report.
