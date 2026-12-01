<!-- bb-aif-helper:verify:start -->
<!-- verify-model: claude-code/claude-opus-5-5?reasoning=high -->
## Verification delegation (managed by BB AIF Helper)

The project owner chose `claude-code/claude-opus-5-5?reasoning=high` (BB provider/model?reasoning&tier) to run `/aif-verify` (independent verification of implementation completeness against the plan) in an isolated read-only BB worker thread in this same workspace.

If your own prompt already says you are the delegated verifier worker (or forbids calling `spawn-checker`), ignore this block and run `/aif-verify` directly in this thread.

Otherwise, whenever `/aif-verify` is invoked, do NOT use your own native subagents or run the check yourself unless `spawn-checker` answers `delegated: false` or fails:

1. Write the brief to a temporary UTF-8 file whose name has only `[A-Za-z0-9._-]` characters, in a folder whose path has no `'` (the path goes inside single quotes, which keep `$`, spaces and `\` as they are in bash and PowerShell alike; in Windows PowerShell 5.1 `Out-File` and `>` write UTF-16: use `Set-Content -Encoding utf8` there). It starts with the mandatory worker rules below (replace `<thread-id>` with your own `BB_THREAD_ID`), followed by the exact user request, ALL user arguments and flags verbatim (`--strict`, plan path or target name, or any user flags), and any active plan/target context:

```
You are a read-only verify worker for an AI Factory /aif-verify run by BB thread <thread-id>.
You ARE the delegated verifier worker — do NOT call spawn-checker and do NOT spawn child threads or delegate again; execute the full skill directly in this thread.
Do not edit, create or delete project files, and do not commit, push or switch branches.
Follow the installed skill contract (.claude/skills/aif-verify/SKILL.md, .ai-factory/config.yaml, rules and architecture) and preserve ALL user arguments/flags verbatim (`--strict`, plan path or target name, or any user flags).
If the skill hits a non-interactive question (for example an invalid ref or more than 20 commits), stop and return the question and its options to the coordinator.
Finish with the complete report in the project's language.ui, followed by the single final aif-gate-result fenced JSON block ("gate": "verify") as the very last block with nothing after it.
```

2. Call `spawn-checker` (pass a safe label for `--target`, such as the plan name, commit SHA, PR number, or `plan`):

```bash
bb plugin run aif-chat spawn-checker --role verify --target '<label>' --brief '<brief>' --json
```

3. Check the JSON response:
   - If `delegated` is `false` (the quick toggle is OFF or the role switched to `self`), do NOT treat it as an error — execute `/aif-verify` directly in this thread as usual.
   - If `delegated` is `true`, take `id` and wait: Wait with `bb plugin run aif-chat wait-worker --worker <id> --json`, then call it again with `--after <seq>` from its previous answer: it answers within two minutes with `state`, `seq`, `quietForMs` (time since the worker's last event) and `output` (the worker's latest report) and sees everything that happened between two calls. `working`: call again. `idle`: a complete final report in the form its brief asks for means done; an empty or interim one ("waiting for the tests") means it still works in the background (some agents pause while a command runs and resume by themselves), so call again. Whatever the state, once `quietForMs` passes 480000 and the worker is not done (`working`, or `idle` with such a report), send it nothing and ask the owner whether to keep waiting, restart the task or do it yourself; a worker waiting for an approval shows up this way too. `stopped`: someone stopped it; ask the owner. `failed`: its run failed; handle it as a BB failure. Before you restart a task or do it yourself, run `bb thread stop <id>` and archive the old worker, so it never writes into the files later.

4. When the worker finishes, publish in this parent chat: a short header naming the model (`claude-code/claude-opus-5-5?reasoning=high`) and thread id (`<id>`), then the worker's complete report, and its exact final `aif-gate-result` fenced JSON block as the very last block in this parent chat (nothing after the gate fence!), then archive the worker with `bb thread archive <id>`.

5. If `spawn-checker` fails (non-zero exit) or `wait-worker` returns `failed`, report the error and run `/aif-verify` yourself; do not repeat the same error. Use no `node` commands in this flow. In PowerShell the BB variables are `$env:BB_PROJECT_ID`, `$env:BB_THREAD_ID` and `$env:BB_ENVIRONMENT_ID`, not `$BB_PROJECT_ID`.
<!-- bb-aif-helper:verify:end -->
