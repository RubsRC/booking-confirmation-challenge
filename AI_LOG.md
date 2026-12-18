# AI Log

## How I used AI
- **Planning (before the clock):** Claude (chat) to read the brief, surface the at-least-once vs "never twice" conflict, and draft `docs/PLAN.md`. I chose the design and the scope; time is listed in `TIME_SPENT`.
- **Building:** Claude Code in the terminal, working from `docs/PLAN.md` and `CLAUDE.md` (the rules I gave it: small steps, run before claiming done, failure paths, commit per task).
- **What I didn't delegate:** design decisions, deciding what "done" means for each requirement, and running and reading the tests myself.

## Summary (written at the end)
- Accepted as proposed after review:
  - The atomic file store, the store methods for leases and acks, and the two endpoints.
  - Two changes to my plan that the AI suggested: one atomic `createBooking` instead of a separate `reserveCode`, so a failure can't leave a code reserved with no booking; and a minimum wait before each retry, so an ack has time to arrive.
  - Rate limiting on `GET /:code`, which my plan had under "Won't". The AI suggested adding it because we were ahead of time.
- Changed or rejected, and why:
  - Express and Vitest instead of the AI's suggestion of Node's built-in server and test runner.
  - The device saves its inbox to a file instead of memory, so a restart can't show a code twice.
  - I asked for a test where the file save fails, to prove no booking or delivery is left behind.
- Bugs or wrong claims from the AI, and how they were caught:
  - Malformed JSON returned an HTML page with a stack trace. Caught by sending a real request.
  - Nothing tested two copies reaching the device at the same moment. Caught by removing that protection on purpose and seeing every test still pass.
  - A new test wrote to the live server's data file, which the design forbids. Caught by rereading it before the commit.
  - Hundreds of hanging devices could delay new guests, though a code comment said they couldn't, and a lease could expire before it was saved. Caught by the full code review I asked for, with measurements.
- Checks I ran myself:
  - Read the code.
  - Ran the API and the device in separate terminals, before the demo existed, to try them by hand.
  - Ran the tests and the demo.

## Entries
Format: **time · milestone · task**. Asked / Produced / Verified / Corrected.

### 0 · pre-clock · planning
- **Asked:** analyze the brief and propose a plan for a 4-hour box.
- **Produced:** the delivery-semantics analysis and a draft plan.
- **Verified:** read against the brief requirement by requirement.

### 13:26 · 1 · scaffold, README skeleton, requirements
- **Asked:** requirements in our own words with IDs and acceptance checks, a TypeScript + Express + Vitest scaffold, and a README with the five required headings.
- **Produced:** `docs/REQUIREMENTS.md` (R1–R14, ambiguities A1–A7), the scaffold with one smoke test, and the README skeleton.
- **Verified:** `npm run typecheck` and `npm test` pass. `npm run dev` answered real requests, and a port already in use stops it with a clear error.
- **Corrected / decided:** the AI suggested Node's built-in HTTP server and test runner; I chose Express and Vitest. A malformed JSON body returns Express's HTML error page with a stack trace; to fix with `POST /bookings` [R1].

### 13:37 · 2 · store and code generator
- **Asked:** start milestone 2 with the store.
- **Produced:** the async `Store` interface, `MemoryStore`, the code generator, and `createBooking` with a bounded retry on collision.
- **Verified:** `npm run typecheck` and `npm test` pass (9 tests), including 100 concurrent bookings with forced collisions. Removing the uniqueness check from the store makes 3 tests fail, so they do cover it.
- **Corrected / decided:** `PLAN.md` had a separate `reserveCode` step. The AI proposed merging it into one atomic `createBooking`, so a failure can't leave a code reserved with no booking. I approved it and the plan was updated.

### 13:41 · 2 · file store
- **Asked:** tests for a generator forced to repeat a code, and for a failed file save that must leave no booking or delivery behind.
- **Produced:** `FileStore` (queued writes, temp file + rename, reload on start). The booking tests, which already had the forced-repeat case, now run on both stores. New tests make the save fail with real file system errors.
- **Verified:** `npm run typecheck` and `npm test` pass (23 tests). Two bugs added on purpose, updating memory before the save and removing the write queue, both make tests fail.
- **Corrected / decided:** I asked for the failed-save test. A corrupt data file stops the server from starting, because starting empty would lose pending confirmations.

### 13:43 · 2 · POST /bookings and GET /:code
- **Asked:** go ahead with the two endpoints as proposed.
- **Produced:** both endpoints, JSON errors for every failure, and the server running on the file store.
- **Verified:** `npm run typecheck` and `npm test` pass (43 tests). With curl on the real server: 201, 200 on a repeat, 409 and 400, then the booking was still there after `kill -9` and a restart.
- **Corrected / decided:** fixed the HTML error page with a stack trace that malformed JSON returned in the scaffold. A badly formatted code gets the same 404 as an unknown one.

### 13:52 · 3 · store methods for lease, retry and ack
- **Asked:** start milestone 3, beginning with the store methods.
- **Produced:** `claimDue`, `finishAttempt`, `markDelivered` and `findDelivery` on both stores, tested by one shared suite.
- **Verified:** `npm run typecheck` and `npm test` pass (62 tests). Removing the lease check, the attempt check or the ack check makes tests fail.
- **Corrected / decided:** the attempt number guards the lease, so a slow worker whose lease expired can't release the lease of a newer attempt.

### 13:55 · 3 · dispatcher and webhook channel
- **Asked:** build the dispatcher and change the jitter in `PLAN.md`.
- **Produced:** `Dispatcher` (claim, re-read status, send with a timeout, schedule the retry), `WebhookChannel`, and the server wiring with a clean shutdown.
- **Verified:** `npm run typecheck` and `npm test` pass (80 tests), most of the dispatcher ones on a fake clock. On the real server, retries continued while the device was down and reached it once it came up. Removing the status re-read, the send timeout or the loop's error handling makes tests fail.
- **Corrected / decided:** the plan's full jitter could resend almost immediately, before an ack had time to arrive. The AI pointed it out and I approved waiting between half and all of the backoff.

### 13:59 · 3 · ack endpoint and simulated device
- **Asked:** build the ack endpoint and the device, and save the device's received codes to a file instead of keeping them in memory.
- **Produced:** `POST /deliveries/:id/ack`, `npm run device` with offline, drop, ack-loss and latency options, a saved inbox, and end-to-end tests over real HTTP.
- **Verified:** `npm run typecheck` and `npm test` pass (94 tests), and 11 repeated runs of the suite were stable, 3 of them under CPU load. Real run: device offline 10 s, then the code was shown once and marked `DELIVERED` on attempt 5.
- **Corrected / decided:** the AI suggested in-memory storage and pointed out that a device restart could then show a code twice; I chose the file. One test failed at first because a previous test's slow device wrote to its log; the test setup was fixed. A bug added on purpose, removing the inbox queue, was not caught, so a test was added for it.

### 14:10 · 4 · requirement coverage check
- **Asked:** check every requirement against its tests, fill the gaps, and add a "Covered by" column to `REQUIREMENTS.md`.
- **Produced:** the column, plus two end-to-end tests: repeated POSTs send nothing more, and 100 bookings at once with 30% dropped messages and 30% lost acks are each shown exactly once.
- **Verified:** `npm run typecheck` and `npm test` pass (96 tests). The 100-booking test ran more than 100 times without a failure.
- **Corrected / decided:** the AI's first version of that test opened a second store on the live server's file and wrote to it, which the design forbids; it now only reads the file. Measured the file store: about 2 ms per write with 100 bookings and 21 ms with 2,000, because each write saves the whole file.

### 14:22 · 5 · demo
- **Asked:** start the extras with the demo.
- **Produced:** `npm run demo`, which runs the real server and device as separate processes through four failure scenarios and checks each result.
- **Verified:** it passes in about 25 s and leaves no processes or files behind, also after Ctrl+C. With a device that forgets its inbox it fails with "R3 was shown 2 times", so its checks work.
- **Corrected / decided:** the typecheck caught an untyped response in the first version.

### 14:24 · 5 · health endpoint
- **Asked:** `/health` with simple metrics.
- **Produced:** `GET /health` with pending, stuck and delivered counts, total attempts, and median and maximum time to delivery.
- **Verified:** `npm run typecheck` and `npm test` pass (99 tests), and a real request with the device down shows the pending delivery and its attempts.
- **Corrected / decided:** nothing to correct.

### 14:25 · 5 · rate limit on GET /:code
- **Asked:** include the rate limit that `PLAN.md` had under "Won't", since we were ahead of time.
- **Produced:** a limit of 20 unknown codes per minute per address, then 429 with `Retry-After`. No new dependency.
- **Verified:** `npm run typecheck`, `npm test` (103 tests) and `npm run demo` pass. With curl, the 21st unknown code got a 429. 50 parallel guesses can't slip past the limit.
- **Corrected / decided:** only lookups that find nothing count, so guests opening their own booking aren't limited. It slows one address down; it does not stop guesses spread over many addresses.

### 14:36 · 6 · README and fresh clone
- **Asked:** start milestone 6.
- **Produced:** the README: how it works, how to run it, assumptions, and what wasn't built and how it could be.
- **Verified:** from a fresh `git clone`: `npm install`, `npm run demo`, `npm run typecheck` and `npm test` (103 tests) pass, and the manual commands in the README work as written.
- **Corrected / decided:** the README said Node 22, but Vitest needs 22.12 or later, so the README and `package.json` now say so.

### 14:41 · 6 · extra task: code review and fixes
- **Asked:** a critical review of the whole codebase, findings first. Then I approved the fixes and asked for this extra task to be logged.
- **Produced:** seven findings. Fixed with tests: devices that hang could delay new guests, a lease could expire before it was saved, one-letter names weren't masked, and data files of the wrong shape gave an unclear error. Fixed without a test: a power cut could undo the last save. Documented in the README: slow bursts, and guest contacts compared exactly.
- **Verified:** `npm run typecheck`, `npm test` (116 tests) and `npm run demo` pass. With 1,000 hanging devices, a new guest's first send went from 98 s to about 2 s. The tests for the two delivery fixes fail against the old code.
- **Corrected / decided:** both delivery problems were in code the AI wrote earlier, and one of its comments claimed a slow device couldn't hold up the rest. The extra flush made writes slower, so the README numbers were measured again.

## Change 1 (final step, part 2, branch `change-1`)

### 11:06 · change-1 · step 1: plan and requirements (draft)
- **Asked:** read my prep notes for the requirement change and discuss them against the code before changing anything; then write the requirements and the design.
- **Produced:** a review of the notes against the code, with gaps the notes missed: the ack route checks the token and marks the delivery in two separate steps, so an old-contact ack could race a change; a late attempt to the old contact could overwrite the new contact's schedule; the new contact would inherit the old backoff; a retried original POST would get 409 after a change; stricter contact checks break A7, test fixtures and data files from `main`. Then R15–R20, A8–A12 and a "Change 1" section in `docs/PLAN.md`.
- **Verified:** read against the change's wording and the code. Typecheck and the 116 existing tests pass on the new branch (docs only).
- **Corrected / decided:** I decided that a repeated POST with the original or the current contact is a retry (200, no change) and any other contact is 409, with changes going only through `PUT /contact`. On the backoff, I asked to keep the attempt history and to check how in-flight attempts are matched, with a test where an old attempt finishes late after the new contact's count reaches the same number; the design keeps `attempts` as the total and adds a per-contact count. I had the plan's wording rewritten before the commit.

### 11:22 · change-1 · step 2: contact model and store (draft)
- **Asked:** go ahead with step 2: contacts with a channel, contact changes in the store, the ack token checked inside the store, and attempts matched so a late one to an old contact changes nothing.
- **Produced:** `src/contact.ts` (format check, masking, exact compare); `changeContact` and `markDelivered(id, token, now)` on both stores; `contactVersion` and a per-contact attempt count beside the total; the ack route reduced to one store call; the dispatcher's backoff and `stuck` counting attempts to the current contact; the file store refusing data files from `main`. Tests: `contact.test.ts`, eleven contact-change tests on both stores, two file store tests, and fixtures moved to real contacts.
- **Verified:** typecheck and 161 tests pass. Broke the store on purpose three times: without the contact-version check, the "right after the change" test fails; matching on the per-contact count fails the "late attempt after the count reaches its number" test; without the token check, the three old-token tests fail. Real requests to a running server: email and phone bookings (201), `"ana"` (400), repeat (200), masked phone, ack wrong token (401), right token twice (204), unknown (404).
- **Corrected / decided:** the AI also gave a changed contact's first attempt the priority of a new booking, and returns 200 for the same contact after the ack (R17 reworded). One test failed only on the file store because it claimed before the second booking was due; the test was fixed, not the store. During the manual check the AI left a server running after stopping `npx` only, so the next run hit the old server; caught by the "port in use" error, stopped, and run again with `node --import tsx`.

### 11:26 · change-1 · step 3: the contact endpoint and POST retries (draft)
- **Asked:** step 3: `PUT /bookings/:reservationId/contact`, and POST treating the original or the current contact as a retry.
- **Produced:** the endpoint (200 with reservation and status, 400, 404, 409 after the ack, 500 without details); a `changeContact` service that issues the new ack token; POST accepting the current contact as a retry, and its 409 now pointing to the PUT. The store's `changeContact` now returns an object, so an unchanged contact can report whether it was already delivered. Fourteen app tests.
- **Verified:** typecheck and 175 tests pass. Put back the old POST rule (original contact only) on purpose: the "retry with the current contact" test fails. Real requests to a running server: change (200, contact version 2, attempts kept at 2 with the per-contact count at 0), same again (200), bad contact (400), unknown reservation (404), POST with the original and the current contact (200) and another (409), old token (401), new token (204), a different contact after the ack (409), the same contact after the ack (200, `DELIVERED`). The server was stopped and its port checked free.
- **Corrected / decided:** the store's result type from step 2 had to change, because the PUT answer needs the status and "unchanged" didn't carry it.

### 11:37 · change-1 · step 4: dispatcher, channel and device (draft)
- **Asked:** step 4: the dispatcher's re-read by contact version, the channel route per contact, and per-contact inboxes on the simulated device, with dispatcher and end-to-end tests.
- **Produced:** the message carries the channel and goes to `<DEVICE_URL>/sms/<phone>` or `/email/<address>`; the dispatcher sends nothing if the contact changed since the claim; the device has one inbox per contact and a set of unreachable contacts (`--unreachable` on the command line); device log lines name the contact. Three dispatcher tests, five end-to-end tests (a change before the first attempt, the old contact offline and back, a copy in flight with its ack refused, A → B → A, two changes at once), and inbox and channel tests.
- **Verified:** typecheck and 186 tests pass, three full runs and ten runs of the end-to-end file with no failure. Broke the dispatcher on purpose: without the version check before sending, the "change between claim and send" test fails; with the backoff counted from the total, the two backoff tests fail. `npm run demo` passes all four scenarios. Ran the real server and device by hand with the email unreachable: two misses, then the phone showed it once and the ack made it `DELIVERED`.
- **Corrected / decided:** the AI's change to the device's log lines broke the demo, which waited for the old text; the tests didn't catch it because they match on shorter text. Caught by running the demo, and fixed in the demo. End-to-end cases that depend on order stop the dispatcher while the requests go in, so they don't depend on timing.

### 11:45 · change-1 · step 5: demo, README, logs (draft)
- **Asked:** step 5: demo scenario 5, a "CHANGE-1" section in the README, and the logs.
- **Produced:** demo scenario 5 (a mistyped, unreachable email, then a change to SMS: the phone shows it once, the mailbox gets nothing after it starts working); the README section with the approach, assumptions and limits, how to try it, and the time; fixes to README lines the change made wrong (the contact format, `DEVICE_URL`, the NOT BUILT item for contact changes, the demo length).
- **Verified:** typecheck and 186 tests pass; `npm run demo` passes all five scenarios in 42 s and leaves nothing running; the README's commands, run against the server and device on their default ports, behave as described (two misses, shown once on the phone, `DELIVERED`, `/health` with 3 attempts).
- **Corrected / decided:** the demo's first "nothing reached the mailbox" check matched the device's own startup line, which names the unreachable address; it now looks only at lines after the restart. That check, like the end-to-end "offline and back" test, runs after the delivery is acknowledged, so it shows the behaviour rather than proving it; the proof is the dispatcher test that fails without the version check. A run of the README commands that wrote to the repo's `data/` folder and stopped processes by name was blocked by the permission check; they were run with scratch files and stopped by process id instead.

### Summary for change-1 (draft)
- **Decided by me:** a repeated POST with the original or current contact is a retry, any other is 409; the attempt history is kept, with a test for an old attempt finishing late after the new contact's count reaches the same number; the plan's wording.
- **Found by the AI in review, before coding:** the ack route checked the token and marked the delivery in two steps, which an old-contact ack could race; a late attempt could overwrite the new contact's schedule; the new contact would inherit the old backoff; a retried POST would get 409 after a change.
- **AI mistakes, and how they were caught:** a server left running after stopping only `npx` (port in use on the next run); device log changes that broke the demo (running the demo); a demo check that matched the device's startup line (running the demo).
- **Checks:** each new protection was removed on purpose to see its test fail; the demo and real requests ran after each step.
