#!/usr/bin/env node
// Static validation for the production deployment workflow.
//
// This is intentionally dependency-free: it parses the small, fixed structure
// of .github/workflows/deploy.yml by indentation and asserts operational safety
// properties. It does NOT execute GitHub Actions and never contacts Cloudflare.
//
// Run with: node tests/workflow-static.mjs

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const deployPath = join(root, '.github', 'workflows', 'deploy.yml');
const ciPath = join(root, '.github', 'workflows', 'ci.yml');

const failures = [];
const passes = [];

function check(name, condition, detail = '') {
  if (condition) {
    passes.push(name);
  } else {
    failures.push(detail ? `${name}: ${detail}` : name);
  }
}

function topLevelJobs(yaml) {
  const lines = yaml.split(/\r?\n/);
  const jobs = new Map();
  let inJobs = false;
  let current = null;
  let currentIndent = 0;
  for (const line of lines) {
    const trimmed = line.trim();
    if (!inJobs) {
      if (trimmed === 'jobs:') inJobs = true;
      continue;
    }
    if (trimmed === '') continue;
    const indent = line.length - line.trimStart().length;
    if (indent === 0) break; // end of jobs block
    // A job key is an indented "name:" line whose indent is the base indent.
    if (indent === 2 && /^[A-Za-z0-9_-]+:\s*$/.test(trimmed)) {
      current = trimmed.slice(0, -1);
      currentIndent = indent;
      jobs.set(current, []);
      continue;
    }
    if (current !== null && indent > currentIndent) {
      jobs.get(current).push(line);
    }
  }
  return jobs;
}

let deploy;
let ci;
try {
  deploy = readFileSync(deployPath, 'utf8');
  ci = readFileSync(ciPath, 'utf8');
} catch (error) {
  console.error(`FAIL: cannot read workflow files: ${error.message}`);
  process.exit(1);
}

const jobs = topLevelJobs(deploy);
const migrate = (jobs.get('migrate') || []).join('\n');
const worker = (jobs.get('deploy') || []).join('\n');

check('workflow has a migrate job', jobs.has('migrate'), 'missing jobs.migrate');
check('workflow has a deploy job', jobs.has('deploy'), 'missing jobs.deploy');

check(
  'deployment is manual only (workflow_dispatch)',
  /^\s{2}workflow_dispatch:/m.test(deploy),
  'workflow_dispatch trigger missing'
);
check(
  'deployment does not trigger on push or pull_request',
  !/^\s{2}(push|pull_request):/m.test(deploy),
  'automatic trigger found'
);
check(
  'concurrency protection is configured',
  /^concurrency:\s*$/m.test(deploy) && /group:\s*deploy-production/.test(deploy) && /cancel-in-progress:\s*false/.test(deploy),
  'concurrency group/cancel-in-progress missing'
);
check(
  'workflow token permissions are read-only',
  /^permissions:\s*$/m.test(deploy) && /contents:\s*read/.test(deploy),
  'permissions.contents: read missing'
);

check(
  'Gate 1 uses the production-migrations environment',
  /environment:\s*production-migrations/.test(migrate),
  'migrate job environment missing/incorrect'
);
check(
  'Gate 2 uses the production-worker environment',
  /environment:\s*production-worker/.test(worker),
  'deploy job environment missing/incorrect'
);
check(
  'Gate 2 depends on Gate 1',
  /needs:\s*\[?\s*migrate\s*\]?/.test(worker),
  'deploy job does not need migrate'
);
check(
  'Gate 2 is blocked when migrations are skipped',
  /if:\s*\$\{\{\s*!inputs\.skip_migrations\s*\}\}/.test(worker),
  'deploy job lacks skip_migrations guard'
);
check(
  'Gate 1 explicitly rejects skipped migrations',
  /skip_migrations\s*==\s*true/.test(migrate) && /exit\s+1/.test(migrate),
  'migrate job does not fail on skip_migrations=true'
);

check(
  'Gate 1 applies remote D1 migrations',
  /wrangler d1 migrations apply[^\n]*--remote/.test(migrate),
  'remote migration apply missing from Gate 1'
);
check(
  'Gate 1 verifies the applied migration ledger',
  /wrangler d1 execute[^\n]*--remote[^\n]*--json[^\n]*d1_migrations/.test(migrate),
  'd1_migrations ledger verification missing from Gate 1'
);
check(
  'Gate 1 does not deploy Worker code',
  !/wrangler deploy/.test(migrate),
  'migrate job contains wrangler deploy'
);
check(
  'Gate 1 does not sync runtime secrets',
  !/wrangler secret put/.test(migrate),
  'migrate job contains wrangler secret put'
);

check(
  'Gate 2 does not apply D1 migrations',
  !/d1 migrations apply/.test(worker),
  'deploy job applies migrations'
);
check(
  'Gate 2 deploys the Worker',
  /wrangler deploy[^\n]*--config\s+\.\/wrangler\.toml/.test(worker),
  'wrangler deploy missing from Gate 2'
);
check(
  'Gate 2 independently verifies the applied migration ledger before deploy',
  /wrangler d1 execute[^\n]*--remote[^\n]*--json[^\n]*d1_migrations/.test(worker),
  'deploy job lacks d1_migrations ledger verification step'
);
check(
  'Gate 2 runs a read-only health smoke test',
  /\/api\/v1\/health/.test(worker) && /curl -fsS/.test(worker),
  'health smoke test missing'
);
check(
  'smoke test fails instead of silently skipping when URL is unknown',
  /Could not determine the deployed Worker URL/.test(worker) &&
    !/Smoke test deployed API[\s\S]{0,80}if:\s*steps\.deploy\.outputs\.url/.test(worker),
  'smoke test can be skipped when the deploy URL is empty'
);

check(
  'required secrets fail fast without being printed',
  /SAP_API_KEY GitHub secret is required/.test(worker) &&
    /ENCRYPTION_KEY GitHub secret is required/.test(worker) &&
    /\[ -z "\$\{SAP_API_KEY:-\}" \]/.test(worker) &&
    /\[ -z "\$\{ENCRYPTION_KEY:-\}" \]/.test(worker),
  'required-secret guards missing'
);
check(
  'secret values are piped to wrangler without echo',
  /printf '%s' "\$value" \| wrangler secret put/.test(worker) &&
    /wrangler secret put[^\n]*>\/dev\/null/.test(worker),
  'secret sync does not suppress output / may echo values'
);
check(
  'no echo/cat of secret values',
  !/echo\s+"?\$(SAP_API_KEY|ENCRYPTION_KEY|OPENAI_API_KEY|ANTHROPIC_API_KEY|GEMINI_API_KEY|TWITTER_CONSUMER_SECRET|FACEBOOK_APP_SECRET|PINTEREST_APP_SECRET|BROWSER_BRIDGE_SECRET)/.test(
    worker
  ),
  'a secret value appears in an echo statement'
);
check(
  'ENCRYPTION_KEY is written but never rotated',
  !/ENCRYPTION_KEY[\s\S]{0,40}(rotate|delete)/i.test(deploy),
  'rotation/delete logic found for ENCRYPTION_KEY'
);
check(
  'platform integrations are preserved',
  [
    'TWITTER_CONSUMER_KEY',
    'TWITTER_CONSUMER_SECRET',
    'FACEBOOK_APP_ID',
    'FACEBOOK_APP_SECRET',
    'PINTEREST_APP_ID',
    'PINTEREST_APP_SECRET',
  ].every((name) => worker.includes(name)),
  'one or more platform secrets were removed'
);

check(
  'CI workflow remains separate and test-only',
  /name:\s*CI/.test(ci) && !/wrangler deploy/.test(ci) && !/d1 migrations apply/.test(ci),
  'CI workflow appears to deploy'
);

console.log(`Workflow static validation: ${passes.length} passed, ${failures.length} failed.`);
for (const name of passes) console.log(`PASS  ${name}`);
for (const name of failures) console.log(`FAIL  ${name}`);

if (failures.length > 0) {
  process.exit(1);
}
