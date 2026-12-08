# Triage an issue

Let your own coding agent investigate a T3 Code problem—reading local logs/state, inspecting the source for your installed version, checking known issues, and helping draft a GitHub issue. The agent always asks before applying fixes or posting anything.

## In the app

Open the command palette (`Cmd/Ctrl+K`) and run **Triage an issue**. A no-project thread opens on the active machine with the triage playbook attached—pick any provider, describe the problem, and send.

## In a terminal

If the app won't start or in-app triage fails, run:

```sh
npx t3 triage
# Or choose a specific CLI agent and model:
npx t3 triage --agent codex --model <model-id>
npx t3 triage --agent antigravity
```

Supports Claude Code, Codex, and standalone Antigravity (`agy` on `PATH` with its own sign-in; T3's managed ACP runtime does not include the standalone terminal CLI).

T4 Code builds don't run triage, because it files issues on T3 Code's repository: the app doesn't offer it and T4 Code's own `t3 triage` refuses. `npx t3 triage` downloads T3 Code's CLI instead, so don't use it for T4 Code. Report T4 Code problems in [its own issues](https://github.com/LukasDoubleU/t4code/issues).
