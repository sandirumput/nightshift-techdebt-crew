import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, appendFileSync } from "node:fs";
import { dirname, join } from "node:path";

export function ensureDir(dir) {
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** Atomic JSON write: a kill mid-write leaves the previous file intact. */
export function writeJsonAtomic(file, value) {
  ensureDir(dirname(file));
  writeFileSync(`${file}.tmp`, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(`${file}.tmp`, file);
}

export function readJson(file, fallback) {
  if (!existsSync(file)) return fallback;
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

export class RunLog {
  constructor(runsDir) {
    this.runsDir = ensureDir(runsDir);
    this.file = join(runsDir, "night-shift.jsonl");
  }

  log(event, data = {}) {
    const line = { ts: new Date().toISOString(), event, ...data };
    appendFileSync(this.file, `${JSON.stringify(line)}\n`);
    process.stdout.write(`${line.ts} ${event} ${JSON.stringify(data)}\n`);
    return line;
  }
}

export class Checkpoint {
  constructor(runsDir) {
    this.file = join(ensureDir(runsDir), "checkpoint.json");
    this.state = readJson(this.file, {
      startedAt: null,
      completedCycles: [],
      fixedIssues: [],
      refusedFixes: [],
      cycles: 0
    });
  }

  save() {
    writeJsonAtomic(this.file, this.state);
  }

  beginRun() {
    if (!this.state.startedAt) {
      this.state.startedAt = new Date().toISOString();
      this.save();
    }
    return this.state.startedAt;
  }

  isCycleDone(cycleId) {
    return this.state.completedCycles.includes(cycleId);
  }

  completeCycle(cycleId, summary) {
    if (!this.isCycleDone(cycleId)) this.state.completedCycles.push(cycleId);
    this.state.cycles = this.state.completedCycles.length;
    this.state.lastSummary = summary;
    this.save();
  }
}
