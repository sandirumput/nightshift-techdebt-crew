import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

/**
 * The boring chore: tech-debt night crew.
 * Scout finds SonarQube-style issues, Triage marks the safe ones,
 * Fixer hands safe fixes to Tirion (or applies a deterministic safe fix
 * when Tirion has no model configured), Gatekeeper only keeps a fix
 * when tests pass and the issue count does not grow.
 */

const RULES = [
  { id: "no-var", severity: "MINOR", pattern: /\bvar\s+[A-Za-z_$]/, safe: true, describe: "var declaration (Sonar S3504: use let/const)" },
  { id: "eqeqeq", severity: "MAJOR", pattern: /[^=!<>]==[^=]/, safe: false, describe: "loose equality (Sonar S1440)" },
  { id: "console-log", severity: "MINOR", pattern: /console\.log\(/, safe: true, describe: "console.log left in code (Sonar S106)" },
  { id: "todo", severity: "INFO", pattern: /\b(TODO|FIXME)\b/, safe: false, describe: "TODO/FIXME marker (Sonar S1135)" },
  { id: "empty-catch", severity: "MAJOR", pattern: /catch\s*\([^)]*\)\s*\{\s*\}/, safe: false, describe: "empty catch block (Sonar S2486)" },
  { id: "trailing-ws", severity: "INFO", pattern: /[ \t]+$/, safe: true, describe: "trailing whitespace" }
];

export function listJsFiles(root) {
  const out = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      if (name === "node_modules" || name === ".git" || name === "runs") continue;
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (name.endsWith(".js") || name.endsWith(".mjs")) out.push(path);
    }
  };
  if (existsSync(root)) walk(root);
  return out.sort();
}

export function scanIssues(root) {
  const issues = [];
  for (const file of listJsFiles(root)) {
    const lines = readFileSync(file, "utf8").split("\n");
    lines.forEach((line, index) => {
      for (const rule of RULES) {
        if (rule.pattern.test(line)) {
          issues.push({
            id: `${relative(root, file)}:${index + 1}:${rule.id}`,
            file: relative(root, file),
            line: index + 1,
            rule: rule.id,
            severity: rule.severity,
            safe: rule.safe,
            message: rule.describe,
            snippet: line.trim().slice(0, 120)
          });
        }
      }
    });
  }
  return issues;
}

/** Real SonarQube Cloud issues when a project key is configured (public API, no token needed for public projects). */
export async function fetchSonarIssues(projectKey, fetchImpl = fetch) {
  if (!projectKey) return { source: "local-scan", issues: [] };
  const url = `https://sonarcloud.io/api/issues/search?componentKeys=${encodeURIComponent(projectKey)}&resolved=false&ps=100`;
  const response = await fetchImpl(url);
  if (!response.ok) throw new Error(`SonarQube Cloud API ${response.status}`);
  const body = await response.json();
  return {
    source: "sonarqube-cloud",
    issues: (body.issues ?? []).map((issue) => ({
      id: issue.key,
      file: issue.component?.split(":").at(-1) ?? "",
      line: issue.line ?? 0,
      rule: issue.rule,
      severity: issue.severity,
      safe: ["MINOR", "INFO"].includes(issue.severity),
      message: issue.message
    }))
  };
}

export async function fetchSonarGate(projectKey, fetchImpl = fetch) {
  if (!projectKey) return { source: "local-gate", status: "UNKNOWN" };
  const url = `https://sonarcloud.io/api/qualitygates/project_status?projectKey=${encodeURIComponent(projectKey)}`;
  const response = await fetchImpl(url);
  if (!response.ok) throw new Error(`SonarQube Cloud gate API ${response.status}`);
  const body = await response.json();
  return { source: "sonarqube-cloud", status: body.projectStatus?.status ?? "UNKNOWN" };
}

const SAFE_FIXES = {
  "no-var": (line) => line.replace(/\bvar(\s+[A-Za-z_$])/, "const$1"),
  "console-log": (line) => line.replace(/^(\s*)console\.log\(.*\);?\s*$/, "$1// night-shift: debug log removed"),
  "trailing-ws": (line) => line.replace(/[ \t]+$/, "")
};

export function applySafeFix(root, issue) {
  const fix = SAFE_FIXES[issue.rule];
  if (!fix || !issue.safe) return { applied: false, reason: `no deterministic safe fix for ${issue.rule}` };
  const file = join(root, issue.file);
  const lines = readFileSync(file, "utf8").split("\n");
  const before = lines[issue.line - 1];
  if (before === undefined) return { applied: false, reason: "line no longer exists" };
  const after = fix(before);
  if (after === before) return { applied: false, reason: "fix produced no change" };
  lines[issue.line - 1] = after;
  writeFileSync(file, lines.join("\n"));
  return { applied: true, file: issue.file, line: issue.line, before: before.trim(), after: after.trim() };
}

/**
 * Hand a fix to Tirion headlessly when it is installed and a model is
 * configured. Returns null when Tirion cannot run, so the caller falls
 * back to the deterministic safe fix and logs the handover honestly.
 */
export function tryTirionFix(root, issue, { tirionBin = process.env.TIRION_BIN ?? "tirion" } = {}) {
  const probe = spawnSync(tirionBin, ["doctor"], { cwd: root, encoding: "utf8", timeout: 30_000 });
  if (probe.error || /provider is not configured/.test(probe.stdout ?? "")) return null;
  const prompt =
    `Fix exactly one SonarQube issue and nothing else: ${issue.message} ` +
    `in ${issue.file} line ${issue.line}. Keep the SonarQube quality gate green and run the tests.`;
  const run = spawnSync(tirionBin, ["--prompt", prompt], { cwd: root, encoding: "utf8", timeout: 600_000 });
  if (run.status !== 0) return null;
  return { applied: true, via: "tirion", output: (run.stdout ?? "").slice(-500) };
}

export function runTests(root) {
  try {
    const testFiles = readdirSync(join(root, "test"))
      .filter((name) => name.endsWith(".test.js"))
      .map((name) => join("test", name));
    const out = execFileSync(process.execPath, ["--test", ...testFiles], { cwd: root, encoding: "utf8", timeout: 120_000 });
    return { passed: true, tail: out.slice(-300) };
  } catch (error) {
    return { passed: false, tail: String(error.stdout ?? error.message).slice(-500) };
  }
}

export function dependencyCheck(root) {
  const pkgFile = join(root, "package.json");
  if (!existsSync(pkgFile)) return { checked: 0, outdated: [] };
  const pkg = JSON.parse(readFileSync(pkgFile, "utf8"));
  const deps = Object.entries(pkg.dependencies ?? {});
  return { checked: deps.length, pinned: deps.map(([name, version]) => ({ name, version })) };
}

export function docsDriftCheck(root) {
  const readme = join(root, "README.md");
  if (!existsSync(readme)) return { drift: ["README.md missing"] };
  const text = readFileSync(readme, "utf8");
  const drift = [];
  for (const script of ["start", "once", "test"]) {
    if (!text.includes(`npm ${script === "start" ? "start" : `run ${script}`}`) && !text.includes(`npm ${script}`)) {
      drift.push(`README does not mention npm ${script}`);
    }
  }
  return { drift };
}
