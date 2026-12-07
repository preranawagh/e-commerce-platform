#!/usr/bin/env node
// Deploys the app to the GKE cluster built by terraform/environments/dev.
//
//   node scripts/gke-deploy.js
//
// 1. Reads the cluster and the Cloud SQL private IP from the Terraform outputs.
// 2. Writes kubernetes/overlays/gke/generated/ (DB_HOST and a NetworkPolicy
//    that lets the APIs reach Cloud SQL). Regenerated on every run, because a
//    rebuilt database can get a new IP.
// 3. Copies the app secrets from Secret Manager into the app-secrets Secret
//    (through stdin, so they never appear in a file or a command line).
// 4. Applies kubernetes/overlays/gke, waits for the migration Job and the
//    rollouts, then waits until the website answers through the load balancer.
//
// Every kubectl call names the GKE context, so the kind cluster is never touched.

const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const TF_DIR = path.join(ROOT, 'terraform', 'environments', 'dev');
const OVERLAY = path.join(ROOT, 'kubernetes', 'overlays', 'gke');
const GENERATED = path.join(OVERLAY, 'generated');
const NS = 'cloudresilience';
const DEPLOYMENTS = ['user-service', 'product-service', 'inventory-service', 'order-service', 'notification-service', 'frontend'];
// Secret Manager id (without the "cloudresilience-" prefix) → key in app-secrets.
const SECRETS = {
  'db-password': 'DB_PASSWORD',
  'jwt-secret': 'JWT_SECRET',
  'internal-service-token': 'INTERNAL_SERVICE_TOKEN',
  'bcdr-probe-password': 'BCDR_PROBE_PASSWORD',
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (msg) => console.log(`${new Date().toISOString().slice(11, 19)}  ${msg}`);
const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { encoding: 'utf8', ...opts }).trim();
// gcloud is a .cmd script on Windows, which Node only starts through a shell.
const gcloud = (...args) => run('gcloud', args, { shell: process.platform === 'win32' });

async function main() {
  const out = JSON.parse(run('terraform', [`-chdir=${TF_DIR}`, 'output', '-json']));
  const [, cluster, location, project] = out.get_credentials_command.value
    .match(/get-credentials (\S+) --location (\S+) --project (\S+)/);
  const dbIp = out.cloudsql_private_ip.value;
  const context = `gke_${project}_${location}_${cluster}`;
  const kubectl = (...args) => run('kubectl', ['--context', context, ...args]);
  const kubectlInput = (input, ...args) => run('kubectl', ['--context', context, ...args], { input });

  log(`cluster ${cluster} (${location}), Cloud SQL at ${dbIp}`);
  gcloud('container', 'clusters', 'get-credentials', cluster, '--location', location, '--project', project, '--dns-endpoint', '--quiet');

  fs.mkdirSync(GENERATED, { recursive: true });
  fs.writeFileSync(path.join(GENERATED, 'cloudsql.env'), `DB_HOST=${dbIp}\n`);
  fs.writeFileSync(path.join(GENERATED, 'cloudsql-egress.yaml'), `# Written by scripts/gke-deploy.js from the Terraform outputs; do not edit.
# Every API and the migration Job may reach Cloud SQL (outside the cluster).
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: api-to-cloudsql
  namespace: ${NS}
spec:
  podSelector:
    matchExpressions:
      - key: app.kubernetes.io/name
        operator: In
        values: [user-service, product-service, inventory-service, order-service, notification-service, db-migrate]
  policyTypes: [Egress]
  egress:
    - to:
        - ipBlock: { cidr: ${dbIp}/32 }
      ports:
        - { protocol: TCP, port: 5432 }
`);
  log('wrote kubernetes/overlays/gke/generated/');

  kubectl('apply', '-f', path.join(ROOT, 'kubernetes', 'base', 'namespace.yaml'));
  const stringData = {};
  for (const [id, key] of Object.entries(SECRETS)) {
    stringData[key] = gcloud('secrets', 'versions', 'access', 'latest', `--secret=cloudresilience-${id}`, `--project=${project}`);
  }
  const secret = {
    apiVersion: 'v1',
    kind: 'Secret',
    metadata: { name: 'app-secrets', namespace: NS, labels: { 'app.kubernetes.io/part-of': 'cloudresilience' } },
    type: 'Opaque',
    stringData,
  };
  kubectlInput(JSON.stringify(secret), 'apply', '-f', '-');
  log('app-secrets copied from Secret Manager');

  // A Job's pod template can't be changed in place; migrations are idempotent.
  kubectl('-n', NS, 'delete', 'job', 'db-migrate', '--ignore-not-found');
  console.log(kubectl('apply', '-k', OVERLAY));

  log('waiting for the migration Job');
  kubectl('-n', NS, 'wait', '--for=condition=complete', 'job/db-migrate', '--timeout=600s');
  for (const name of DEPLOYMENTS) {
    kubectl('-n', NS, 'rollout', 'status', `deploy/${name}`, '--timeout=600s');
    log(`${name} rolled out`);
  }

  log('waiting for the load balancer address (a new one takes a few minutes)');
  let ip = '';
  for (let i = 0; i < 120 && !ip; i++) {
    ip = kubectl('-n', NS, 'get', 'gateway', 'web', '-o', 'jsonpath={.status.addresses[0].value}');
    if (!ip) await sleep(5000);
  }
  if (!ip) throw new Error('the Gateway got no address within 10 minutes');

  const url = `http://${ip}`;
  log(`waiting for ${url}/ to answer`);
  for (let i = 0; i < 120; i++) {
    try {
      const res = await fetch(`${url}/`, { signal: AbortSignal.timeout(5000) });
      if (res.ok) {
        log(`website is up: ${url}`);
        console.log(`\nBusiness test through the load balancer: see "Run on GKE" in README.md (URL ${url})`);
        return;
      }
    } catch {
      // Not routed yet.
    }
    await sleep(5000);
  }
  throw new Error(`${url} did not answer within 10 minutes`);
}

main().catch((err) => {
  console.error(err.stderr || err.message || err);
  process.exit(1);
});
