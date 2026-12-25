# Claude Code Agent Team Workflow

## Purpose
This repository includes Claude Code agent definitions for coordinated HRMS development. Agent Teams is an experimental Claude Code capability; support and availability depend on the installed Claude Code version and account.

## Enablement
The repository setting in `.claude/settings.json` sets:

```json
{
  "env": {
    "CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS": "1"
  }
}
```

Restart Claude Code after changing settings. Check the official Agent Teams documentation for current requirements and controls:
https://code.claude.com/docs/en/agent-teams

## Suggested team
Start with a small team to control token use:
- Team lead / architect: owns the plan, integration and final review.
- `backend`: API and PostgreSQL changes, if its agent definition is present in the checked-out branch.
- `frontend`: React UI, accessibility and responsive behavior.
- `security`: read-only security review by default.
- `qa`: test strategy and safe test execution, read-only by default.

Use two or three teammates for small tasks. Add more only when work can be separated cleanly.

## Suggested prompt
Ask Claude Code to inspect the repository, read this guide and the agent definitions, then create a plan with file ownership before editing. Assign independent workstreams and ask teammates to report findings to the lead. The lead must resolve conflicting recommendations and integrate changes.

## Safety rules
- Begin with a read-only audit.
- Establish explicit file ownership before parallel edits.
- Do not have multiple agents edit the same files concurrently.
- Do not run migrations or tests against production or an unidentified database.
- Preserve existing migrations; add new numbered migrations with rollback support.
- Keep tenant scoping and server-side authorization on every applicable route.
- Never include secrets or real employee/payroll data in prompts, logs or reports.
- Run typecheck, lint, unit/integration tests and build where available; report unavailable checks honestly.
- Do not commit, push, merge, deploy, or process real payroll without the user's explicit approval.

## Token efficiency
- Start with 2–3 agents, not every available agent.
- Give each agent a narrow task and a limited set of files.
- Avoid asking every agent to inspect the entire repository.
- Have agents return concise findings, not repeated full summaries.
- Use the team lead for final integration and a single consolidated report.
