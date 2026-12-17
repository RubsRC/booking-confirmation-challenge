# Working agreement for this repo (Claude Code)

This is a time-boxed (4 h) code challenge. I own every line, so work in small steps I can review.

## Sources of truth
- `docs/PLAN.md`: design, milestones, cut rule, scope.
- `docs/REQUIREMENTS.md`: requirements with IDs (R1, R2…). Every requirement must end up with a test or a documented reason it isn't covered.
- The original brief PDF lives in `.local/` (gitignored). Read it, never commit it.

## How to work
1. Take one task at a time from the current milestone. Before coding, state the approach in 2–3 lines and which requirement IDs it covers. Wait for my OK on anything that changes the design in `PLAN.md`.
2. After coding, **run** it: `npm run typecheck`, `npm test`, and for endpoints a real request. Show the output. Never say "done" without having run it.
3. Look for the failure path, not just the happy path: dependency down, empty or zero input, duplicate or late messages, concurrent requests.
4. Don't add dependencies without asking. No database, no Redis, no queue libraries: the brief rules them out.
5. Keep it small and readable. The only planned abstractions are `Store` and `Channel`.

## After each task
- Commit with a conventional message (`feat:`, `test:`, `fix:`, `docs:`, `chore:`) and the requirement IDs, e.g. `feat(delivery): retry with backoff and jitter [R5, R6]`.
- Never amend, rebase, squash or force-push. The history is part of the submission.
- Append a **draft** entry to `AI_LOG.md` (format is in the file) with what I asked, what you produced, how it was verified, and anything you got wrong or I corrected. Mark it `(draft)`. I edit and remove the mark.

## Time tracking
- At the start and end of every milestone, and when I say "pause" or "resume", run `date "+%Y-%m-%d %H:%M"` and append a row to `TIME_LOG.md`.
- At each milestone end, report elapsed time against the budget in `PLAN.md` and say whether the cut rule applies.
- You can't see breaks I take without telling you; my pause/resume calls are the record.
