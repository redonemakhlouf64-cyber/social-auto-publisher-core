import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BridgeStore, publicProfile } from '../src/store.mjs';

test('profiles get isolated private directories and never expose paths', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-test-'));
  const store = new BridgeStore(root);
  const a = store.createProfile({ platform: 'x', label: 'A' });
  const b = store.createProfile({ platform: 'x', label: 'B' });
  assert.notEqual(a.dir, b.dir);
  assert.equal(fs.existsSync(a.dir), true);
  assert.equal(fs.statSync(a.dir).mode & 0o777, 0o700);
  assert.equal('dir' in publicProfile(a), false);
  assert.equal(store.listProfiles().length, 2);
  store.deleteProfile(a.id);
  assert.equal(fs.existsSync(a.dir), false);
  assert.equal(store.getProfile(a.id), null);
  fs.rmSync(root, { recursive: true, force: true });
});

test('restart marks interrupted jobs uncertain, not successful', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-test-'));
  const store = new BridgeStore(root);
  const p = store.createProfile({ platform: 'pinterest', label: 'P' });
  const job = store.createJob({ profileId: p.id, kind: 'session_check' });
  store.updateJob(job.id, { status: 'processing' });
  const reloaded = new BridgeStore(root);
  const restored = reloaded.getJob(job.id);
  assert.equal(restored.status, 'uncertain');
  assert.equal(restored.errorCode, 'BRIDGE_RESTARTED');
  fs.rmSync(root, { recursive: true, force: true });
});
