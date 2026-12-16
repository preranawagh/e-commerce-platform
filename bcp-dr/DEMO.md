# CloudResilience — Live Demo Runbook

Run everything in **one PowerShell terminal**, top to bottom.

> **The core demo (Stages 1–4) is 100% local and free — it does not need the cloud.**
> The cloud stages (0 and 5) are optional "it's really on GKE" showmanship and cost a
> little trial credit. Skip them if you're demoing locally.

Project folder (all commands assume you start here):

```
cd C:\Users\waghp\Desktop\e-commerce-platform\bcp-dr
```

---

## Stage 0 — (OPTIONAL) Start the cloud *before* the demo

Skip this stage for a local-only demo. It takes ~10 min and spends trial credit.

**0.1 — Flip the infrastructure switches to "running":**

```powershell
(Get-Content "C:\Users\waghp\Desktop\e-commerce-platform\bcp-dr\terraform\environments\dev\terraform.tfvars") -replace 'nodes_per_zone\s*=\s*0','nodes_per_zone = 1' -replace 'db_running\s*=\s*false','db_running     = true' | Set-Content "C:\Users\waghp\Desktop\e-commerce-platform\bcp-dr\terraform\environments\dev\terraform.tfvars"
```

Sets GKE nodes back to 1-per-zone and the database back on.

**0.2 — Apply it (brings up 3 nodes + the HA database). Type `yes` when prompted (~5–8 min):**

```powershell
cd C:\Users\waghp\Desktop\e-commerce-platform\bcp-dr\terraform\environments\dev; terraform apply
```

**0.3 — Deploy the app onto GKE and print its public URL (note the URL for Stage 5):**

```powershell
cd C:\Users\waghp\Desktop\e-commerce-platform\bcp-dr; node scripts/gke-deploy.js
```

---

## Stage 1 — Start the application (local, required)

**1.1 — Make sure Docker Desktop is running** (open it; wait for the whale icon to settle), then move into the project:

```powershell
cd C:\Users\waghp\Desktop\e-commerce-platform\bcp-dr
```

**1.2 — Build and start the whole stack (database + 5 services + website).**
Startup order is automatic: postgres (healthy) -> migrate+seed runs once -> 5 services -> frontend:

```powershell
docker compose -f docker/docker-compose.yml up --build -d
```

**1.3 — Confirm all 7 containers are healthy (wait until every row says `(healthy)`):**

```powershell
docker compose -f docker/docker-compose.yml ps
```

**1.4 — Open the storefront** in your browser: **http://localhost:8088**
Register, browse, place an order to show it's a real app.

---

## Stage 2 — Prove the system works (healthy baseline)

**2.1 — Run the end-to-end business transaction (expect 10/10 PASS):**
login -> add to cart -> place order -> stock dropped -> notification sent -> cancel.

```powershell
npm run e2e:docker
```

**2.2 — Run the Phase 7 five-level validator (expect overall PASS):**
infrastructure -> service -> API -> database -> business. This is the headline of the contribution.

```powershell
npm run validate:docker
```

---

## Stage 3 — Reproduce a failure and watch the validator catch it

The key "application-aware recovery" demonstration.

**3.1 — Baseline (healthy -> PASS):**

```powershell
npm run validate:docker
```

**3.2 — Inject a failure (take the notification service down):**

```powershell
docker compose -f docker/docker-compose.yml stop notification-service
```

**3.3 — Validate again — it now FAILS and names `failedLevel: service`:**

```powershell
npm run validate:docker
```

**3.4 — Recover the service (give it ~15 seconds):**

```powershell
docker compose -f docker/docker-compose.yml start notification-service
```

**3.5 — Confirm it's healthy again (wait for `notification-service` to read `(healthy)`):**

```powershell
docker compose -f docker/docker-compose.yml ps
```

**3.6 — Validate once more — back to PASS (failure -> detected -> recovered -> re-validated):**

```powershell
npm run validate:docker
```

---

## Stage 4 — Show the BCDR controller recovery pipeline

The controller runs the same pipeline for every failure — DETECTED -> CLASSIFIED ->
RECOVERING -> VALIDATING -> RECOVERED — classifying with deterministic rules (no AI),
reusing the platform's own recovery mechanism, and writing a timestamped incident report.
`--dry-run` uses the in-memory Kubernetes mock, so these run without GKE. Note the incident
id each one prints (`INC-001`, `INC-002`, ...).

**4.0 — List the scenarios the controller can run:**

```powershell
node bcdr/cli.js list
```

**4.1 — Scenario 1 — pod failure.**
A pod is killed; Kubernetes self-healing recreates it. Recovery mechanism: `kubernetes_self_healing`.

```powershell
node bcdr/cli.js simulate pod-failure --dry-run
```

**4.2 — Scenario 2 — node failure.**
A node is cordoned and its pods evicted; Kubernetes reschedules them onto surviving nodes.
Classifies as `NODE_FAILURE`, policy `kubernetes_rescheduling`, runbook `node_failure.yaml`.

```powershell
node bcdr/cli.js simulate node-failure --dry-run
```

**4.3 — Scenario 3 — bad deployment.**
A broken image revision is rolled out; the controller detects the unhealthy rollout and rolls
back to the previous good revision. Classifies as `BAD_DEPLOYMENT`, policy `kubernetes_rollback`,
runbook `bad_deployment.yaml` (note the `rollback_deployment` step).

```powershell
node bcdr/cli.js simulate bad-deployment --dry-run
```

**4.4 — Show a recorded incident report (use any id from 4.1-4.3):**
classification, each recovery step, validation result, and measured RTO.

```powershell
node bcdr/cli.js report INC-001
```

**4.5 — Show the summary table (all incidents side by side, Phase 8 metrics):**

```powershell
node bcdr/cli.js summary
```

Shows detection latency, infrastructure recovery, RTO, downtime, RPO, and data-loss classification for every run. The same data is also in `bcdr/reports/results.csv` and in Markdown files (`bcdr/reports/INC-*.md`).

**4.6 — Scenario 4 — DB availability failure (Cloud SQL HA failover).**
Triggers a Cloud SQL failover; the HA standby promotes. Classifies as `DB_AVAILABILITY_FAILURE`,
policy `cloudsql_ha_failover`, runbook `db_failure.yaml`.

```powershell
node bcdr/cli.js simulate db-failure --dry-run
```

**4.7 — Scenario 5 — data corruption (PITR restore).**
Simulates accidental data deletion; recovers via PITR clone + DB repoint + rollout.
Classifies as `DATA_CORRUPTION`, policy `cloudsql_pitr_restore`, runbook `data_restore.yaml`.

```powershell
node bcdr/cli.js simulate data-corruption --dry-run
```

**4.8 — Scenario 6 — infrastructure loss (Terraform reconstruction).**
Destroys the GKE cluster; rebuilds from IaC with `terraform apply` + deploy + validate.
Classifies as `INFRASTRUCTURE_FAILURE`, policy `terraform_reconstruction`, the longest recovery.

```powershell
node bcdr/cli.js simulate infrastructure-failure --dry-run
```

**4.9 — Show the full summary table again (now with all 6 scenarios):**

```powershell
node bcdr/cli.js summary
```

---

## Stage 5 — (OPTIONAL) Show it running live on the cloud

Only if you did Stage 0. Open the GKE URL printed in **step 0.3** in your browser — the same
app on Google Cloud. Then open **console.cloud.google.com** -> **Kubernetes Engine**
(the `cloudresilience` cluster) and **SQL** (the `cloudresilience-pg` instance, Availability
type **Regional / HA**) to prove the infrastructure is real.

---

## Stage 6 — End of demo: stop the app and re-pause the cloud

**6.1 — Stop the local stack (data volume is kept for next time):**

```powershell
docker compose -f docker/docker-compose.yml down
```

**6.2 — (Only if you did Stage 0) flip the cloud switches back to "paused":**

```powershell
(Get-Content "C:\Users\waghp\Desktop\e-commerce-platform\bcp-dr\terraform\environments\dev\terraform.tfvars") -replace 'nodes_per_zone\s*=\s*1','nodes_per_zone = 0' -replace 'db_running\s*=\s*true','db_running     = false' | Set-Content "C:\Users\waghp\Desktop\e-commerce-platform\bcp-dr\terraform\environments\dev\terraform.tfvars"
```

**6.3 — Apply the pause (type `yes`). Scales GKE to 0 nodes and stops Cloud SQL —**
**credit burn drops to near-zero; cluster, database and data all remain intact:**

```powershell
cd C:\Users\waghp\Desktop\e-commerce-platform\bcp-dr\terraform\environments\dev; terraform apply
```

---

## Quick reference — shortest local demo (no cloud)

1.2 -> 1.3 -> open http://localhost:8088 -> 2.1 -> 2.2 -> 3.2 -> 3.3 -> 3.4 -> 3.6 -> 4.0 -> 4.1 -> 4.2 -> 4.3 -> 4.6 -> 4.7 -> 4.8 -> 4.4 -> 4.9 -> 6.1

## Notes

- **Cloud is paused by default** (Cloud SQL stopped, 0 GKE nodes) — no credit burn at rest.
- If `npm run validate:docker` shows a **401 at login**, the `--env-file=docker/.env`
  credentials weren't loaded — always use the `npm run validate:docker` script, never a bare
  `node bcdr/cli.js validate`.
- `docker compose ... stop/start <service>` uses the **service name** (reliable), so you never
  need to look up the generated container name.
