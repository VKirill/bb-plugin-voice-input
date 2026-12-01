<!-- bb-aif-helper:plan:start -->
## Task hints for parallel execution (managed by BB AIF Helper)

The project runs independent plan tasks in parallel. Keep AI Factory's task format and make it complete:
- end each task line with `(depends on 1, 2)` when it needs earlier tasks; tasks of one phase without it run side by side;
- give every task a `Files:` hint with the files it creates or changes;
- tasks that change the same file depend on each other or are merged into one; commit and deploy tasks stay last.
<!-- bb-aif-helper:plan:end -->
