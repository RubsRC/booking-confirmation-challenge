# Requirements

The brief in our own words. Each requirement ends up with a test, or a documented reason it has none. The design that meets them is in [`PLAN.md`](./PLAN.md).

## Bookings and codes
| ID | Requirement | Acceptance check | Covered by |
|---|---|---|---|
| R1 | `POST /bookings` accepts a booking with a `reservationId` and a guest contact. | The brief's example body returns 201. A missing or empty field, or malformed JSON, returns 400 and stores nothing. | `app.test.ts`: example body, repeats, conflict, and nine kinds of bad input |
| R2 | Each booking gets a random confirmation code of 5 letters and numbers. | Every generated code matches `^[a-z0-9]{5}$` and comes from a cryptographic random source. | `code.test.ts`: format and full alphabet. Random source: no test; `src/code.ts` uses `crypto.randomInt`, checked by reading |
| R3 | No two bookings share a code. | A generator forced to repeat a code makes the server pick another one. 100 concurrent POSTs produce 100 distinct codes. | `bookings.test.ts`: forced repeats and 100 concurrent bookings, on both stores. `e2e.test.ts`: 100 bookings over HTTP |
| R4 | The code is linked to its booking and saved. | After a POST, the store resolves the code to that booking. With the file store, it still does after a restart. | `bookings.test.ts`, `file-store.test.ts`: restart, failed saves, crash leftovers. `e2e.test.ts`: server restart |
| R5 | `GET /:code` returns the booking details as JSON. | A known code returns 200 with its `reservationId`. An unknown code returns 404. | `app.test.ts`: found, not found, bad format, upper case, masked contact |

## Delivery
| ID | Requirement | Acceptance check | Covered by |
|---|---|---|---|
| R6 | The confirmation reaches the guest through a separate channel, never through the POST response. | No POST response contains the code, including the response to a repeated POST. The device receives `confirmationCode` and `reservationId`. | `app.test.ts`: exact POST responses. `dispatcher.test.ts`, `channel.test.ts`: what the device receives |
| R7 | The guest's device acknowledges receipt, and only that counts as delivered. | If the channel accepts the message but no ack arrives, the delivery stays `PENDING`. A valid ack makes it `DELIVERED`, and no more attempts are made. | `dispatcher.test.ts`: accepted but not acked, stop after ack. `app.test.ts`: ack endpoint and tokens. `e2e.test.ts`: lost acks |
| R8 | The server keeps the confirmation and keeps trying until it is acknowledged, even if the device is offline or unreachable. | With the device offline for several attempts, the delivery stays `PENDING` and retries continue. When the device returns, it is delivered with no manual step. | `dispatcher.test.ts`: backoff, a full day offline, storage errors. `e2e.test.ts`: offline then online, restarts |
| R9 | A guest never receives the same confirmation twice (see A1). | With the first ack lost, the server sends again, and the device acks again but displays the confirmation once. Repeated POSTs and overlapping dispatcher runs cause no extra sends. | `e2e.test.ts`: lost ack, repeated POST, device restart, overlapping copies. `deliveries.test.ts`: leases. `inbox.test.ts`: simultaneous copies |

## Constraints
| ID | Requirement | Acceptance check | Covered by |
|---|---|---|---|
| R10 | No database. Storage is in memory or a file, and reads and writes are asynchronous. | Every `Store` method returns a promise. `package.json` has no database, Redis or queue library. | No test. The `Store` interface makes the compiler require promises, and Express is the only runtime dependency in `package.json` |
| R11 | The guest and the channel are simulated. Nothing is sent to a real service. | The only delivery target is the local simulated device. `package.json` has no email, SMS or push library. | No test. The default `DEVICE_URL` is local, and Express is the only runtime dependency in `package.json` |

## Submission
These are checked by reading the repo, not by automated tests.

| ID | Requirement | Acceptance check |
|---|---|---|
| R12 | A reader can easily understand what was built and why, including the assumptions. | The README has the five required sections, and its run steps work from a fresh clone. |
| R13 | At most 4 hours of work, reported honestly. | `TIME_LOG.md` shows every start, pause and end, and its total matches the README. |
| R14 | AI is used, and the author owns and can defend the result. | `AI_LOG.md` records what was asked, verified and corrected. |

Extras are optional in the brief. They are listed under "Could" in [`PLAN.md`](./PLAN.md#scope).

## Ambiguities
A1 and A2 were sent to Pentice as [open questions 1 and 2](./PLAN.md#open-questions-sent-to-pentice-dec-17-and-working-assumptions). The rest are our own readings.

| ID | What is unclear | Working assumption | Affects |
|---|---|---|---|
| A1 | "Keep trying until acknowledged" conflicts with "never receive it twice": when an ack is lost, the server has to send again. | Open question 1. "Receive" means what the guest sees: the device may get a repeat, but it displays the confirmation once. | R8, R9 |
| A2 | The brief doesn't say what a repeated POST for the same reservation does. | Open question 2. It returns the existing booking and starts no second delivery. The same reservation with a different guest returns 409. | R1, R9 |
| A3 | "Letters and numbers" doesn't say upper or lower case. | Lowercase, as in the brief's example `a2b34`. Lookups ignore case. | R2, R5 |
| A4 | "Keep trying" has no time limit. | There is none. After N attempts the delivery is flagged `stuck` for alerting, and retries continue. | R8 |
| A5 | "Booking details" isn't defined, and anyone who guesses a code can read them. | Return the reservation, delivery status and timestamps, with the guest contact masked. | R5 |
| A6 | Memory-only storage is allowed, but a restart would then lose confirmations that R8 says to keep. | The file store is the default when running the server. The in-memory store is for tests. | R4, R8 |
| A7 | The guest contact's format isn't defined; the example is an email address. | Any non-empty string is accepted, since the channel is simulated. | R1 |
