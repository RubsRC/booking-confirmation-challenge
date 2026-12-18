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

## Change 1: SMS or email, and contact changes
From the final step's requirement change: *"Guests can now receive the code by SMS or by email. If a guest changes their contact before they acknowledge, the code must go to the new contact only, and the guest must still never receive the same confirmation twice."* Design in [`PLAN.md`](./PLAN.md#change-1-sms-or-email-and-contact-changes).

| ID | Requirement | Acceptance check | Covered by |
|---|---|---|---|
| R15 | A guest contact is a phone number for SMS or an email address, and the confirmation goes over that channel. | An email address reaches that address's inbox on the simulated device, and a phone in E.164 format (`+525512345678`) reaches that phone's SMS inbox. Anything else returns 400 and stores nothing. `GET /:code` masks both kinds. | `contact.test.ts`: formats and masking. `app.test.ts`: bad contacts, masked phone. `channel.test.ts`: the path per channel. `e2e.test.ts`: email and SMS inboxes |
| R16 | A repeated POST is a client retry. | The same reservation with its original or its current contact returns 200 and changes nothing: no contact change, no extra send. Any other contact returns 409; contacts change only through R17. | `app.test.ts`: retries with the original and the current contact, another contact |
| R17 | The contact can be changed until the guest acknowledges. | `PUT /bookings/:reservationId/contact` with a new contact returns 200. The same contact again returns 200 and sends nothing extra, also after the ack. A different contact after the ack returns 409; an unknown reservation 404; a bad contact 400. | `deliveries.test.ts`: change, same contact, after the ack, unknown reservation. `file-store.test.ts`: restart. `app.test.ts`: the endpoint, its answers and bad input |
| R18 | After a change, the confirmation goes to the new contact only. | No attempt that starts after the change goes to the old contact. An old contact that is offline at the change gets nothing when it comes back. The new contact gets it without waiting for the old contact's backoff. | `deliveries.test.ts`: due at once, backoff count reset, history kept, first-attempt priority. `dispatcher.test.ts`: a change between claim and send, the backoff after a change, an attempt in flight. `e2e.test.ts`: a change before the first attempt, the old contact offline and back |
| R19 | An ack from an earlier contact doesn't count. | An ack with the token sent to the old contact returns 401 and the delivery stays `PENDING`, also when it arrives while the change is being saved. The token is checked in the same store step that marks the delivery `DELIVERED`. | `deliveries.test.ts`: old token, an ack racing the change. `app.test.ts`: wrong and missing tokens, the old contact's token after a change. `e2e.test.ts`: the old contact's ack refused while the new one delivers |
| R20 | The guest still never receives the same confirmation twice on a contact (see A9). | The new contact shows it once. A change A → B → A shows it once on A. An attempt to the old contact that finishes late, even after the new contact's attempt count has reached the same number, changes nothing. Two changes at once: the last one wins, and there is still one delivery. | `deliveries.test.ts`: late attempts, A → B → A tokens, two changes at once. `inbox.test.ts`: one inbox per contact. `e2e.test.ts`: A → B → A shown once on A, a copy in flight, two changes at once |

## Ambiguities
A1 and A2 were sent as [open questions 1 and 2](./PLAN.md#open-questions-and-working-assumptions) and got no answer during the work. The rest are our own readings.

| ID | What is unclear | Working assumption | Affects |
|---|---|---|---|
| A1 | "Keep trying until acknowledged" conflicts with "never receive it twice": when an ack is lost, the server has to send again. | Open question 1. "Receive" means what the guest sees: the device may get a repeat, but it displays the confirmation once. | R8, R9 |
| A2 | The brief doesn't say what a repeated POST for the same reservation does. | Open question 2. It returns the existing booking and starts no second delivery. The same reservation with a different guest returns 409. | R1, R9 |
| A3 | "Letters and numbers" doesn't say upper or lower case. | Lowercase, as in the brief's example `a2b34`. Lookups ignore case. | R2, R5 |
| A4 | "Keep trying" has no time limit. | There is none. After N attempts the delivery is flagged `stuck` for alerting, and retries continue. | R8 |
| A5 | "Booking details" isn't defined, and anyone who guesses a code can read them. | Return the reservation, delivery status and timestamps, with the guest contact masked. | R5 |
| A6 | Memory-only storage is allowed, but a restart would then lose confirmations that R8 says to keep. | The file store is the default when running the server. The in-memory store is for tests. | R4, R8 |
| A7 | The guest contact's format isn't defined; the example is an email address. | Any non-empty string is accepted, since the channel is simulated. **Replaced by A8 on `change-1`.** | R1 |
| A8 | How a contact says which channel it uses. | `guest` stays a string. A phone in E.164 format (`+` and 8 to 15 digits) means SMS; text with one `@`, a name before it and a dot in the domain means email; anything else is refused. Contacts are compared exactly, as before. | R15, R16 |
| A9 | "Never twice" when the contact changes: a copy may already be in flight to the old contact, and a sent message can't be recalled. | "Never twice" holds per contact: each contact shows the confirmation at most once. A guest who owns both the old and the new contact may see it once on each if the old copy was already on its way. | R20 |
| A10 | A change is often a correction (a typo), so the old contact may not be the guest. | Nothing more goes to the old contact, and its ack doesn't count, or a stranger could stop delivery to the real guest. | R18, R19 |
| A11 | The brief doesn't say what a change after the ack means. | Refused (409). The requirement covers changes before the ack only. | R17 |
| A12 | Who may change the contact. | The same caller as `POST /bookings` (the booking system), with no auth, as in the original scope. Limit: anyone who knows a reservation ID can redirect the confirmation. | R17 |
