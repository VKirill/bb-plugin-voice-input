<!-- bb-aif-helper:research:start -->
<!-- research-model: acp-antigravity/gemini-4-carbon?reasoning=high -->
<!-- research-model-2: codex/gpt-6.2-sol?reasoning=high -->
<!-- research-model-3: claude-code/claude-opus-5-5?reasoning=high -->
## Research delegation (managed by BB AIF Helper)

The project owner chose models (BB provider/model?reasoning&tier) for research subagents. Whenever an AI Factory skill tells you to launch exploration or research subagents — for example `Task(subagent_type: Explore, …)` in /aif-plan, /aif-fix or /aif-qa — or you would use your own native subagents for read-only codebase research, number them in the order the skill lists them and run each one as assigned below. Ignore any model the skill names for those subagents.

- Research worker 1 — the first or only research subagent (in /aif-plan: architecture & affected modules): `acp-antigravity/gemini-4-carbon?reasoning=high` → spawn flags `--provider 'acp-antigravity' --model 'gemini-4-carbon' --reasoning-level 'high' --service-tier 'default'`
- Research worker 2 — the second subagent (in /aif-plan: existing patterns & conventions): `codex/gpt-6.2-sol?reasoning=high` → spawn flags `--provider 'codex' --model 'gpt-6.2-sol' --reasoning-level 'high' --service-tier 'default'`
- Research worker 3 — the third and any further subagents (in /aif-plan: dependencies & integration points): `claude-code/claude-opus-5-5?reasoning=high` → spawn flags `--provider 'claude-code' --model 'claude-opus-5-5' --reasoning-level 'high' --service-tier 'default'`

For each worker on a BB model:

1. Write its research prompt to its own temporary file. It starts with these rules (replace `<thread-id>` with your own `BB_THREAD_ID`), then gives the exact question, the paths to look at and the thoroughness the skill asked for:

```
You are a read-only research worker for an AI Factory skill run by BB thread <thread-id>.
Investigate the current workspace and answer the question below. Do not create, edit or delete files, do not commit, and do not start AI Factory skills.
Finish with a concise structured report: the relevant files and symbols with paths, the patterns and integration points you found, and open questions. No full file contents.
```

Write each prompt file in UTF-8 whose name has only letters, digits, `-`, `_` and `.`, in a folder whose path has no `'`: the path goes inside single quotes, which keep `$`, spaces and `\` as they are in bash and PowerShell alike (in Windows PowerShell 5.1 use `Set-Content -Encoding utf8`, not `Out-File` or `>`).

2. Spawn all research workers at once — they only read, so they may run in parallel — with that worker's spawn flags, and take each thread id from the JSON answer:

```bash
bb thread spawn --project "$BB_PROJECT_ID" --environment "$BB_ENVIRONMENT_ID" --parent-self --lifecycle-owner-thread "$BB_THREAD_ID" --parent-notifications off <spawn flags> --title 'AIF research · <skill> · <topic>' --prompt-file '<prompt>' --json
```

3. Wait for each: Wait with `bb plugin run aif-chat wait-worker --worker <id> --json`, then call it again with `--after <seq>` from its previous answer: it answers within two minutes with `state`, `seq`, `quietForMs` (time since the worker's last event) and `output` (the worker's latest report) and sees everything that happened between two calls. `working`: call again. `idle`: a complete final report in the form its brief asks for means done; an empty or interim one ("waiting for the tests") means it still works in the background (some agents pause while a command runs and resume by themselves), so call again. Whatever the state, once `quietForMs` passes 480000 and the worker is not done (`working`, or `idle` with such a report), send it nothing and ask the owner whether to keep waiting, restart the task or do it yourself; a worker waiting for an approval shows up this way too. `stopped`: someone stopped it; ask the owner. `failed`: its run failed; handle it as a BB failure. Before you restart a task or do it yourself, run `bb thread stop <id>` and archive the old worker, so it never writes into the files later.
4. Use the reports exactly as the skill uses its subagent results and continue the skill. Its rules on artifacts, questions and approvals do not change.

If `bb thread spawn` fails, say so and do that research yourself; do not repeat the same error. Use no `node` commands in this flow. In PowerShell the BB variables are `$env:BB_PROJECT_ID`, `$env:BB_THREAD_ID` and `$env:BB_ENVIRONMENT_ID`, not `$BB_PROJECT_ID`.
<!-- bb-aif-helper:research:end -->
