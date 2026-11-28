import fs from 'node:fs';
import path from 'node:path';
import { CONFIG } from './config.js';

export function ensureDir(p) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
}

/** Reads a JSONL file of timestamped records, sorted oldest first. */
export function readJsonl(file) {
  if (!fs.existsSync(file)) return [];
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  const out = [];
  for (const line of lines) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    try {
      out.push(JSON.parse(t));
    } catch {
      /* skip corrupt line */
    }
  }
  out.sort((a, b) => Date.parse(a.t) - Date.parse(b.t));
  return out;
}

export function appendJsonl(file, record) {
  ensureDir(file);
  fs.appendFileSync(file, JSON.stringify(record) + '\n', 'utf8');
}

export function readSamples(file = CONFIG.paths.samples) {
  return readJsonl(file);
}

export function appendSample(sample, file = CONFIG.paths.samples) {
  appendJsonl(file, sample);
}

/** Drops records older than retainDays. Rewrites the file only when needed. */
export function pruneJsonl(file, retainDays = CONFIG.retainDays) {
  const records = readJsonl(file);
  const cutoff = Date.now() - retainDays * 86400000;
  const kept = records.filter((s) => Date.parse(s.t) >= cutoff);
  if (kept.length !== records.length) {
    fs.writeFileSync(file, kept.map((s) => JSON.stringify(s)).join('\n') + '\n', 'utf8');
  }
  return { before: records.length, after: kept.length };
}

export function pruneSamples(file = CONFIG.paths.samples) {
  return pruneJsonl(file);
}
