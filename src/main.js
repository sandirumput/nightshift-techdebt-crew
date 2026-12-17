import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildCrew } from "./crew.js";
import { Checkpoint, RunLog, ensureDir } from "./state.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const runsDir = ensureDir(join(root, "runs"));
const log = new RunLog(runsDir);
const checkpoint = new Checkpoint(runsDir);

const args = process.argv.slice(2);
const once = args.includes("--once");
const intervalMinutes = Number(process.env.NIGHT_SHIFT_INTERVAL_MINUTES ?? 10);
const durationHours = Number(process.env.NIGHT_SHIFT_HOURS ?? 6.5);

function morningReport() {
  const { state } = checkpoint;
  const lines = [
    "# Morning report — Night Shift tech-debt crew",
    "",
    `Shift started: ${state.startedAt ?? "not yet"}`,
    `Cycles completed: ${state.completedCycles.length}`,
    `Issues fixed and kept by the gatekeeper: ${state.fixedIssues.length}`,
    ...state.fixedIssues.map((id) => `- fixed: ${id}`),
    `Fixes refused or reverted: ${state.refusedFixes.length}`,
    ...state.refusedFixes.map((id) => `- refused: ${id}`),
    "",
    "Honest notes: Tirion handover is attempted every cycle; when Tirion has no model",
    "configured the crew logs `fixer.tirion_unavailable` and uses a deterministic safe",
    "fix instead. Nothing is kept unless tests pass and the issue count does not grow.",
    "Full timestamped log: runs/night-shift.jsonl"
  ];
  writeFileSync(join(root, "MORNING_REPORT.md"), `${lines.join("\n")}\n`);
}

async function cycle(cycleId) {
  if (checkpoint.isCycleDone(cycleId)) {
    log.log("cycle.skip_completed", { cycleId });
    return;
  }
  log.log("cycle.start", { cycleId });
  const crew = buildCrew({ root, checkpoint, log });
  const result = await crew.runCycle(cycleId);
  checkpoint.completeCycle(cycleId, {
    status: result.status,
    chosen: result.context.chosen?.id ?? null,
    keep: result.context.gate?.keep ?? null
  });
  morningReport();
  log.log("cycle.done", { cycleId, status: result.status });
}

async function main() {
  const startedAt = checkpoint.beginRun();
  log.log("shift.start", { startedAt, once, intervalMinutes, durationHours, pid: process.pid });
  if (once) {
    await cycle(`once-${new Date().toISOString().slice(0, 16)}`);
    log.log("shift.done", { mode: "once" });
    return;
  }
  const deadline = Date.now() + durationHours * 60 * 60 * 1000;
  let index = checkpoint.state.completedCycles.length;
  while (Date.now() < deadline) {
    index += 1;
    await cycle(`cycle-${String(index).padStart(3, "0")}`);
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    const sleepMs = Math.min(intervalMinutes * 60 * 1000, remaining);
    log.log("shift.sleep", { minutes: Math.round(sleepMs / 60000) });
    await new Promise((resolve) => setTimeout(resolve, sleepMs));
  }
  morningReport();
  log.log("shift.done", { cycles: checkpoint.state.completedCycles.length });
}

main().catch((error) => {
  log.log("shift.error", { message: String(error?.stack ?? error) });
  process.exitCode = 1;
});
