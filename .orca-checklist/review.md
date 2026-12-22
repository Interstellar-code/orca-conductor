digest: 990711b526917c99f1681fc394bcc0326e79eb94
# Review note (2026-12-22T11:45:12Z)

#7 [round 3] reviewer · done → lead
  Final note on the M7 acceptance draft: approved, ready to lock. No open point.
  
  I read the corrected files and ran both cases. Baseline: 11 collected, 10 assertion failures, ordinary T1 passes, exit 1. M7_NEGATIVE_CONTROL=confirmed: 11 failures, with ordinary T1 failing on 'timeout' vs 'brief', exit 1. All six corrections are in. The staffing and advancing tests reach the real failure paths: today both messages still go to the console, so the tests fail for the intended reason.
  
  For T9, not for the lock: I will compare every moved failure message with main, including "could not staff <role>", the command journal and the terminal-close messages, and check that main.ts passes its log.
  
  Tell builder-tests-docs: the T8 upgrade check wants the literal wording "from 0.15.1" near "upgrade"; "from v0.15.1" fails.
  
  Please check: the board shows round 2 of 2 before any building. I have not checked whether that limits later fix rounds.
  files: tests/acceptance/m7/m7.test.mjs
