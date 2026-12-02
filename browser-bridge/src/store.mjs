import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

function ensureDir(dir, mode = 0o700) {
  fs.mkdirSync(dir, { recursive: true, mode });
  try { fs.chmodSync(dir, mode); } catch {}
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJson(file, value) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
  try { fs.chmodSync(file, 0o600); } catch {}
}

export function publicProfile(profile) {
  if (!profile) return null;
  const { dir: _dir, ...safe } = profile;
  return safe;
}

export function publicJob(job) {
  if (!job) return null;
  return {
    id: job.id,
    profileId: job.profileId,
    kind: job.kind,
    status: job.status,
    url: job.url ?? null,
    resultUrl: job.resultUrl ?? null,
    authenticated: job.authenticated ?? null,
    httpStatus: job.httpStatus ?? null,
    title: job.title ?? null,
    errorCode: job.errorCode ?? null,
    errorMessage: job.errorMessage ?? null,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
  };
}

export class BridgeStore {
  constructor(rootDir) {
    this.root = path.resolve(rootDir);
    ensureDir(this.root, 0o700);
    this.profilesDir = path.join(this.root, 'profiles');
    ensureDir(this.profilesDir, 0o700);
    this.profilesFile = path.join(this.root, 'profiles.json');
    this.jobsFile = path.join(this.root, 'jobs.json');
    this.profiles = readJson(this.profilesFile, []);
    this.jobs = readJson(this.jobsFile, []);
    // A process restart may have interrupted jobs. Never claim they succeeded.
    for (const job of this.jobs) {
      if (job.status === 'processing' || job.status === 'pending') {
        job.status = 'uncertain';
        job.errorCode = 'BRIDGE_RESTARTED';
        job.errorMessage = 'The bridge restarted before this job completed. Verify the platform before retrying.';
        job.updatedAt = new Date().toISOString();
      }
    }
    this.saveJobs();
  }

  saveProfiles() { writeJson(this.profilesFile, this.profiles); }
  saveJobs() { writeJson(this.jobsFile, this.jobs.slice(-200)); }

  createProfile({ platform, accountId = null, label }) {
    const id = crypto.randomUUID();
    const dir = path.join(this.profilesDir, id);
    ensureDir(dir, 0o700);
    const now = new Date().toISOString();
    const profile = { id, platform, accountId, label, status: 'stopped', createdAt: now, updatedAt: now, lastCheckedAt: null, lastError: null, dir };
    this.profiles.push(profile);
    this.saveProfiles();
    return profile;
  }

  listProfiles() { return this.profiles; }
  getProfile(id) { return this.profiles.find((p) => p.id === id) ?? null; }

  updateProfile(id, patch) {
    const profile = this.getProfile(id);
    if (!profile) return null;
    Object.assign(profile, patch, { updatedAt: new Date().toISOString() });
    this.saveProfiles();
    return profile;
  }

  deleteProfile(id) {
    const profile = this.getProfile(id);
    if (!profile) return false;
    this.profiles = this.profiles.filter((p) => p.id !== id);
    this.jobs = this.jobs.filter((j) => j.profileId !== id);
    this.saveProfiles();
    this.saveJobs();
    try { fs.rmSync(profile.dir, { recursive: true, force: true }); } catch {}
    return true;
  }

  createJob({ profileId, kind, url = null }) {
    const now = new Date().toISOString();
    const job = {
      id: crypto.randomUUID(), profileId, kind, url, status: 'pending',
      resultUrl: null, authenticated: null, errorCode: null, errorMessage: null,
      createdAt: now, updatedAt: now, cancelRequested: false,
    };
    this.jobs.push(job);
    this.saveJobs();
    return job;
  }

  getJob(id) { return this.jobs.find((j) => j.id === id) ?? null; }

  updateJob(id, patch) {
    const job = this.getJob(id);
    if (!job) return null;
    Object.assign(job, patch, { updatedAt: new Date().toISOString() });
    this.saveJobs();
    return job;
  }

  listJobs(limit = 50) { return this.jobs.slice(-limit).reverse(); }
}
