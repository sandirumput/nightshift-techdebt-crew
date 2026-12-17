import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Checkpoint } from "../src/state.js";
import { applySafeFix, scanIssues } from "../src/tools.js";

test("scout finds safe tech-debt issues", () => {
  const dir = mkdtempSync(join(tmpdir(), "night-shift-"));
  writeFileSync(join(dir, "a.js"), "var x = 1;\nconsole.log(x);\n");
  const issues = scanIssues(dir);
  assert.equal(issues.length, 2);
  assert.ok(issues.every((issue) => issue.safe));
});

test("safe fix rewrites var to const", () => {
  const dir = mkdtempSync(join(tmpdir(), "night-shift-"));
  writeFileSync(join(dir, "a.js"), "var x = 1;\n");
  const [issue] = scanIssues(dir);
  const result = applySafeFix(dir, issue);
  assert.equal(result.applied, true);
  assert.equal(scanIssues(dir).length, 0);
});

test("checkpoint survives a restart and skips completed cycles", () => {
  const dir = mkdtempSync(join(tmpdir(), "night-shift-"));
  const first = new Checkpoint(dir);
  first.beginRun();
  first.completeCycle("cycle-001", { keep: true });
  const resumed = new Checkpoint(dir);
  assert.equal(resumed.isCycleDone("cycle-001"), true);
  assert.equal(resumed.isCycleDone("cycle-002"), false);
});
