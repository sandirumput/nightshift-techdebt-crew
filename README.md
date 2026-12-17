# Night Shift Tech-Debt Crew

Built for the WeMakeDevs **Night Shift** hackathon (17–23 Dec 2026):
build AI agents that work while you sleep, with Tirion + Omega.

The boring chore: **tech debt nobody schedules**. Every cycle, an Omega
crew scans the repo for SonarQube-style issues, picks one safe fix,
hands it to Tirion, and only keeps it when the gatekeeper is satisfied.

## The crew (Omega workflow, `src/crew.js`)

| Role | Job |
|---|---|
| Scout | Local Sonar-style scan + SonarQube Cloud issues API when `SONAR_PROJECT_KEY` is set; also dependency pinning and docs-drift checks |
| Triage | Picks one safe issue not already fixed or refused (checkpointed, never repeats) |
| Fixer | Hands the issue to **Tirion** headlessly (`tirion --prompt`); when Tirion has no model configured it logs `fixer.tirion_unavailable` and applies a deterministic safe fix instead — honestly, in the log |
| Gatekeeper | Runs the tests, rescans, checks the SonarQube quality gate API; **reverts the fix** if anything regresses |
| Reporter | Omega agent step that writes the morning-report line |

Omega checkpoints the workflow after every superstep; the crew also
mirrors completed cycles to `runs/checkpoint.json` (atomic write), so
the pull-the-plug test passes: kill the process mid-shift, restart it,
and it resumes at the next cycle without redoing finished work.

## Run it

Requires Node.js 22.18+.

```sh
npm install --ignore-scripts
npm test          # unit tests
npm run once      # one crew cycle, then exit
npm start         # the night shift: a cycle every 10 minutes for 6.5 hours
```

Pacing is configurable: `NIGHT_SHIFT_INTERVAL_MINUTES`,
`NIGHT_SHIFT_HOURS`. The timestamped log lands in
`runs/night-shift.jsonl`; the handover lands in `MORNING_REPORT.md`.

## Tirion + SonarQube

- Install Tirion: `curl -fsSL https://raw.githubusercontent.com/tirioncode/tirion/main/install.sh | sh`
- Connect it to SonarQube: `/config vortex` in Tirion, sign in, pick this project.
- SonarQube Cloud (free for public projects): import this repo; the
  quality gate must pass on `main`. CI scan lives in
  `docs/sonar-workflow.yml (move to .github/workflows/ to enable)` (needs the `SONAR_TOKEN` repo secret),
  or use SonarQube Cloud automatic analysis.
- Set `SONAR_PROJECT_KEY` (see `.env.example`) and the Scout/Gatekeeper
  read live SonarQube Cloud issues and gate status every cycle.

## Tools used

- **Omega** (`@future-agi/omega-core` 1.4.2) — crew workflow, agent step, checkpointing
- **Tirion** (Sonar) — fixer handover, SonarQube-checked code changes
- **SonarQube Cloud** — quality gate
- Other AI tools used during development are listed in `FEEDBACK.md`
