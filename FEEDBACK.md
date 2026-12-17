# Feedback draft (Tirion + Omega) — submit via the official form

## Omega
- Worked: npm packages install clean on Node 24; AgentWorkflowRunner + tool/agent steps
  composed exactly like cookbook 39; EchoModelProvider makes keyless CI possible.
- Broke / friction: the huge export surface makes discovery hard; workflow tool-journal
  warning on resume is easy to miss; examples import @omega/core while npm is
  @future-agi/omega-core.
- Missing: a one-page "crew in 50 lines" with a real model and a durable journal preset.

## Tirion
- Worked: signed installer, headless `tirion --prompt`, `tirion doctor` clearly reports
  "provider is not configured", `tirion vortex setup` for SonarQube tokens.
- Broke / friction: 274 MiB download; no free bundled model, so a zero-budget hackathon
  entry needs a free provider key (OpenRouter/Groq/Gemini) or local Ollama before the
  first real fix; GitHub token without `workflow` scope blocks pushing Sonar CI.
- Missing: a free-tier hackathon model allowance would make "built with Tirion"
  reachable for broke solo builders.

## Other AI tools used
Muse (coordinator/build), Gemini via Antigravity attempted for trade logic in other
projects; this repo's crew code was written with Muse assistance and verified by tests.
