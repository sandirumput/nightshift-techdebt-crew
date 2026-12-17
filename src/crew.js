import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  AgentWorkflowRunner,
  EchoModelProvider,
  OmegaRuntime,
  ProviderRegistry,
  ToolRegistry,
  agentStep,
  defineWorkflow,
  inputStep,
  outputStep,
  tool,
  toolStep
} from "@future-agi/omega-core";
import {
  applySafeFix,
  dependencyCheck,
  docsDriftCheck,
  fetchSonarGate,
  fetchSonarIssues,
  runTests,
  scanIssues,
  tryTirionFix
} from "./tools.js";

/**
 * The crew, as an Omega workflow. Roles hand work to each other:
 *   Scout      -> finds SonarQube-style issues (local scan + SonarQube Cloud API when configured)
 *   Triage     -> picks one safe issue the crew has not fixed or refused before
 *   Fixer      -> hands it to Tirion headlessly; deterministic safe fix as honest fallback
 *   Gatekeeper -> tests + rescan + SonarQube gate; reverts the fix when anything regresses
 *   Reporter   -> Omega agent step that writes the morning-report line
 * Omega checkpoints after every superstep; our Checkpoint store mirrors
 * completed cycles to disk so a killed process resumes, never repeats.
 */
export function buildCrew({ root, checkpoint, log, sonarProjectKey = process.env.SONAR_PROJECT_KEY ?? "" }) {
  const context = { issues: [], chosen: null, fix: null, gate: null };

  const scout = tool({
    name: "scout_scan",
    description: "Scan the repo for SonarQube-style tech-debt issues.",
    inputSchema: {},
    execute: async () => {
      const local = scanIssues(root).filter((issue) => !issue.file.startsWith("test/"));
      let sonar = { source: "local-scan", issues: [] };
      try {
        sonar = await fetchSonarIssues(sonarProjectKey);
      } catch (error) {
        log.log("scout.sonar_error", { message: String(error.message) });
      }
      context.issues = [...local, ...sonar.issues];
      const summary = {
        total: context.issues.length,
        safe: context.issues.filter((issue) => issue.safe).length,
        sonarSource: sonar.source,
        dependencies: dependencyCheck(root),
        docsDrift: docsDriftCheck(root).drift
      };
      log.log("scout.done", summary);
      return summary;
    }
  });

  const triage = tool({
    name: "triage_pick",
    description: "Pick one safe issue not already fixed or refused.",
    inputSchema: {},
    execute: () => {
      const done = new Set([...checkpoint.state.fixedIssues, ...checkpoint.state.refusedFixes]);
      context.chosen =
        context.issues.find((issue) => issue.safe && !done.has(issue.id) && issue.file.startsWith("sample/")) ??
        context.issues.find((issue) => issue.safe && !done.has(issue.id)) ??
        null;
      log.log("triage.done", { chosen: context.chosen?.id ?? null });
      return { chosen: context.chosen?.id ?? null, message: context.chosen?.message ?? "nothing safe left" };
    }
  });

  const fixer = tool({
    name: "fixer_apply",
    description: "Hand the chosen issue to Tirion, or apply the deterministic safe fix.",
    inputSchema: {},
    execute: () => {
      if (!context.chosen) {
        context.fix = { applied: false, reason: "no issue chosen" };
        return context.fix;
      }
      const tirion = tryTirionFix(root, context.chosen);
      if (tirion) {
        context.fix = { ...tirion, issue: context.chosen.id };
        log.log("fixer.tirion", { issue: context.chosen.id });
        return context.fix;
      }
      log.log("fixer.tirion_unavailable", { issue: context.chosen.id, fallback: "deterministic-safe-fix" });
      context.fix = { ...applySafeFix(root, context.chosen), issue: context.chosen.id, via: "deterministic-safe-fix" };
      log.log("fixer.done", context.fix);
      return context.fix;
    }
  });

  const gatekeeper = tool({
    name: "gatekeeper_verify",
    description: "Keep the fix only when tests pass, issues do not grow, and the SonarQube gate is not red.",
    inputSchema: {},
    execute: async () => {
      const tests = runTests(root);
      const after = scanIssues(root).filter((issue) => !issue.file.startsWith("test/"));
      let sonarGate = { source: "local-gate", status: "UNKNOWN" };
      try {
        sonarGate = await fetchSonarGate(sonarProjectKey);
      } catch (error) {
        log.log("gatekeeper.sonar_error", { message: String(error.message) });
      }
      const grew = after.length > context.issues.filter((issue) => issue.file).length;
      const keep = tests.passed && !grew && sonarGate.status !== "ERROR";
      if (!keep && context.fix?.applied && context.fix.before !== undefined) {
        const file = join(root, context.fix.file);
        const lines = readFileSync(file, "utf8").split("\n");
        lines[context.fix.line - 1] = context.fix.before;
        writeFileSync(file, lines.join("\n"));
        log.log("gatekeeper.reverted", { issue: context.chosen?.id });
      }
      if (context.chosen) {
        const bucket = keep && context.fix?.applied ? "fixedIssues" : "refusedFixes";
        if (!checkpoint.state[bucket].includes(context.chosen.id)) checkpoint.state[bucket].push(context.chosen.id);
        checkpoint.save();
      }
      context.gate = { keep, testsPassed: tests.passed, issuesAfter: after.length, sonarGate };
      log.log("gatekeeper.done", context.gate);
      return context.gate;
    }
  });

  const model = new EchoModelProvider();
  const reporterSpec = {
    id: "morning-reporter",
    name: "Morning reporter",
    instructions:
      "Write one honest morning-report line for the night shift: what was scanned, what was fixed, " +
      "what was refused, and whether the quality gate stayed green. Admit failures plainly.",
    model: model.id,
    tools: []
  };

  const workflow = defineWorkflow({
    id: "night-shift-tech-debt",
    name: "Night Shift tech-debt crew",
    steps: [
      inputStep(),
      toolStep("scout", "scout_scan", { arguments: {} }),
      toolStep("triage", "triage_pick", { arguments: {} }),
      toolStep("fixer", "fixer_apply", { arguments: {} }),
      toolStep("gatekeeper", "gatekeeper_verify", { arguments: {} }),
      agentStep("report", reporterSpec, {
        input:
          "Morning report for cycle {{input.cycleId}}: scout found {{nodes.scout.content.total}} issues " +
          "({{nodes.scout.content.safe}} safe), triage chose {{nodes.triage.content.chosen}}, " +
          "gatekeeper keep={{nodes.gatekeeper.content.keep}} testsPassed={{nodes.gatekeeper.content.testsPassed}}."
      }),
      outputStep("final", { inputFrom: "nodes.report.content" })
    ]
  }).workflow;

  const tools = new ToolRegistry();
  for (const definition of [scout, triage, fixer, gatekeeper]) tools.register(definition);
  const runtime = new OmegaRuntime({ tools, providers: new ProviderRegistry().register(model) });
  const runner = new AgentWorkflowRunner({ runtime, agents: [reporterSpec] });

  return {
    context,
    async runCycle(cycleId) {
      const result = await runner.run(workflow, { input: { cycleId } });
      return { status: result.status, output: result.output, context };
    }
  };
}
