#!/usr/bin/env node
// Static validation for the production deployment workflow.
//
// Dependency-free: parses the fixed top-level structure of
// .github/workflows/deploy.yml and .github/workflows/ci.yml and asserts
// operational safety properties. Never executes GitHub Actions or contacts
// Cloudflare.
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
    if (indent === 0) break;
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

check('workflow has exactly two jobs (migrate and deploy)', jobs.size === 2 && jobs.has('migrate') && jobs.has('deploy'), `found jobs: ${[...jobs.keys()].join(', ')}`);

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
  /^\s{4}environment:\s*production-migrations\s*$/m.test(migrate),
  'migrate job environment missing/incorrect'
);
check(
  'Gate 2 uses the production-worker environment',
  /^\s{4}environment:\s*production-worker\s*$/m.test(worker),
  'deploy job environment missing/incorrect'
);
check(
  'legacy single-environment name "production" is not used as a job environment',
  !/^\s{4}environment:\s*production\s*$/m.test(deploy),
  'found legacy environment: production'
);
check(
  'Gate 2 depends on Gate 1',
  /^\s{4}needs:\s*\[?\s*migrate\s*\]?\s*$/m.test(worker),
  'deploy job does not need migrate'
);
check(
  'Gate 2 requires success() and !inputs.skip_migrations',
  /^\s{4}if:\s*\$\{\{\s*success\(\)\s*&&\s*!inputs\.skip_migrations\s*\}\}\s*$/m.test(worker),
  'deploy job lacks success() && !inputs.skip_migrations guard'
);
check(
  'Gate 1 explicitly rejects skipped migrations',
  /skip_migrations\s*==\s*true/.test(migrate) && /exit\s+1/.test(migrate),
  'migrate job does not fail on skip_migrations=true'
);

check(
  'Gate 1 always checks D1 read access in preflight',
  /check "D1"/.test(migrate) && !/if \[ "\$\{\{ inputs\.workers_only \}\}" = "true" \]; then[\s\S]*?check "Workers Scripts"[\s\S]*?else[\s\S]*?check "D1"/.test(migrate),
  'D1 read check should not be bypassed by workers_only'
);
check(
  'preflight distinguishes read-only checks from write permissions',
  /READ-ONLY GET checks/i.test(migrate) && /does NOT prove write access/i.test(migrate),
  'read-vs-write distinction missing in preflight comments'
);

check(
  'Gate 1 applies remote D1 migrations',
  /wrangler d1 migrations apply[^\n]*--remote/.test(migrate),
  'remote migration apply missing from Gate 1'
);
check(
  'Gate 1 verifies all expected migrations (0001, 0002, 0003)',
  /wrangler d1 migrations list[^\n]*--remote/.test(migrate) &&
    /0001_initial/.test(migrate) &&
    /0002_unified_publishing/.test(migrate) &&
    /0003_rate_limits/.test(migrate),
  'migration list verification missing 0001/0002/0003 in Gate 1'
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
  'Gate 2 independently verifies all migrations (0001, 0002, 0003) before deploy',
  /d1 migrations list[^\n]*--remote/.test(worker) &&
    /0001_initial/.test(worker) &&
    /0002_unified_publishing/.test(worker) &&
    /0003_rate_limits/.test(worker),
  'deploy job lacks full migration verification step'
);
check(
  'Gate 2 runs read-only health and dashboard smoke tests',
  /\/api\/v1\/health/.test(worker) && /curl -fsS/.test(worker) && /social-auto-publisher-core/.test(worker),
  'read-only health/dashboard smoke test missing'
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
  'CI workflow runs workflow-static and remains test-only',
  /name:\s*CI/.test(ci) &&
    /workflow-static:/.test(ci) &&
    /node tests\/workflow-static\.mjs/.test(ci) &&
    !/wrangler deploy/.test(ci) &&
    !/d1 migrations apply/.test(ci),
  'CI workflow check failed'
);

console.log(`Workflow static validation: ${passes.length} passed, ${failures.length} failed.`);
for (const name of passes) console.log(`PASS  ${name}`);
for (const name of failures) console.log(`FAIL  ${name}`);

if (failures.length > 0) {
  process.exit(1);
}
