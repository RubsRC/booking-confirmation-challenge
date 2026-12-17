# AI Log

## How I used AI
- **Planning (before the clock):** Claude (chat) to read the brief, surface the at-least-once vs "never twice" conflict, and draft `docs/PLAN.md`. I chose the design and the scope; time is listed in `TIME_SPENT`.
- **Building:** Claude Code in the terminal, working from `docs/PLAN.md` and `CLAUDE.md` (the rules I gave it: small steps, run before claiming done, failure paths, commit per task).
- **What I didn't delegate:** design decisions, deciding what "done" means for each requirement, and running and reading the tests myself.

## Summary (written at the end)
- Accepted as proposed after review:
- Changed or rejected, and why:
- Bugs or wrong claims from the AI, and how I caught them:
- Checks I ran myself:

## Entries
Format: **time · milestone · task**. Asked / Produced / Verified / Corrected.

### 0 · pre-clock · planning
- **Asked:** analyze the brief and propose a plan for a 4-hour box.
- **Produced:** the delivery-semantics analysis and a draft plan.
- **Verified:** read against the brief requirement by requirement.
- **Corrected / decided:**

### 13:26 · 1 · scaffold, README skeleton, requirements (draft)
- **Asked:** requirements in our own words with IDs and acceptance checks, a TypeScript + Express + Vitest scaffold, and a README with the five required headings.
- **Produced:** `docs/REQUIREMENTS.md` (R1–R14, ambiguities A1–A7), the scaffold with one smoke test, and the README skeleton.
- **Verified:** `npm run typecheck` and `npm test` pass. `npm run dev` answered real requests, and a port already in use stops it with a clear error.
- **Corrected / decided:** the AI suggested Node's built-in HTTP server and test runner; I chose Express and Vitest. A malformed JSON body returns Express's HTML error page with a stack trace; to fix with `POST /bookings` [R1].
