# CloudResilience BCDR Controller (`bcdr/`)

The application-aware control layer. It **coordinates** the recovery mechanisms
that already exist (Kubernetes self-healing, Cloud SQL HA/PITR, Terraform) around
the microservices app, and then **proves** recovery happened — infrastructure
recovered → application recovered → **business transaction recovered** — recording
RTO / RPO / downtime / data-loss evidence in an incident report.

It does **not** reimplement self-healing. For a pod failure the ReplicaSet
recreates the pod; the controller verifies, observes, waits, and validates.

> **Phase status.** Phase 6 ships the controller skeleton + **Scenario 1 (pod
> failure)** end-to-end with a **stub validator** (returns PASS). The real
> 5-level validator is Phase 7; measured RTO/RPO/downtime/data-loss with probes
> is Phase 8; Scenarios 2–6 are Phase 9.

## Layout

```
bcdr/
├── cli.js                 bcdr simulate | report | validate | list
├── controller/
│   ├── index.js           orchestrator: detect→classify→policy→execute→metrics→report
│   ├── detector.js        fault → incident record (simulate-driven in P6)
│   ├── classifier.js      signals → failure class (pure rules table, no AI/ML)
│   ├── policy.js          failure class → runbook (loads policy.yaml + runbook)
│   ├── executor.js        runs runbook steps (timeouts/retries) + drives the state machine
│   ├── tracker.js         incident state machine, timestamps every transition
│   ├── validator.js       5-level validator — STUB in P6 (PASS)
│   ├── metrics.js         timestamps + RTO in P6; RPO/downtime/data-loss in P8
│   └── reporter.js        writes reports/INC-<n>.json (decision D7)
├── adapters/kubernetes.js kubectl wrapper + in-memory mock (for --dry-run / CI)
├── policy/policy.yaml     failure class → runbook map (blueprint §13)
├── runbooks/pod_failure.yaml
├── scenarios/             fault injectors (pod_failure in P6)
├── reports/               generated reports (git-ignored except .gitkeep)
└── tests/                 unit tests for the pure modules
```

## State machine

```
DETECTED → CLASSIFIED → RECOVERY_STARTED → RECOVERING → VALIDATING → RECOVERED
                                                            └→ VALIDATION_FAILED → RECOVERY_FAILED
(any non-terminal state) ─────────────────────────────────────────→ RECOVERY_FAILED
```

## Usage

```bash
cd bcp-dr/bcdr
npm install

# Full chain with NO cluster (mock adapter) — used by CI and for development:
npm run simulate:pod
#   or: node cli.js simulate pod-failure --dry-run --json

# Against a real cluster (kind or GKE): point kubectl at it, drop --dry-run:
kubectl config use-context kind-cloudresilience
node cli.js simulate pod-failure --target order-service

node cli.js report INC-001        # print a saved report
node cli.js validate              # run the validator (stub) only
node cli.js list                  # list scenarios

npm test                          # unit tests (tracker, classifier, policy, executor)
```

`--dry-run` (or `BCDR_MOCK_K8S=1`) swaps in an in-memory Kubernetes adapter that
models one Deployment: it "deletes" a pod, then simulates the ReplicaSet bringing
it back, so the whole state machine runs to `RECOVERED` deterministically.

Namespace defaults to `cloudresilience` (`BCDR_NAMESPACE` to override).

## Definition of Done (Phase 6)

`bcdr simulate pod-failure` produces an incident that walks the state machine to
`RECOVERED` (stub validator) and writes `reports/INC-<n>.json`. ✅
