# Booking Confirmation Delivery: Plan

Plan for a 4-hour time-box. Requirements in my own words, with IDs, live in [`REQUIREMENTS.md`](./REQUIREMENTS.md). How AI was used is in [`AI_LOG.md`](../AI_LOG.md); time in [`TIME_LOG.md`](../TIME_LOG.md).

## Goal
`POST /bookings` creates a booking with a unique 5-character code. The confirmation reaches the guest **out of band**, is **retried until the guest's device acknowledges it**, survives the device being offline, and the guest **never sees it twice**. `GET /:code` returns the booking.

## The key decision: delivery semantics
"Retry until acknowledged" and "never receive it twice" can't both hold at the network level: if the device receives the message and the ack is lost, the server must retry, and the device receives it again. Exactly-once *delivery* isn't achievable over an unreliable channel; exactly-once *effect* is.

**So:** the server delivers **at least once**, and the guest's device is an **idempotent receiver**: it remembers the codes it has already received, re-acks a repeat, and never shows it again. On top of that, the server closes every duplicate it can on its own side:

| Source of a duplicate | Guard |
|---|---|
| Client retries `POST /bookings` for the same reservation | POST is idempotent on `reservationId`: same code, no second delivery |
| Two send attempts for the same delivery at once | A lease (`leasedUntil`) allows one attempt in flight per delivery |
| Ack arrives while a retry is being prepared | Status re-read right before each send; ack is idempotent |
| Server restarts mid-retry | Delivery state is persisted; the worker resumes, it doesn't restart from scratch |
| Ack lost after the device received it | Device de-duplicates by code and re-acks |

## Design

```
 client ──POST /bookings──▶ API ──(one write)──▶ Store: booking + delivery (PENDING)
                                                     ▲
 client ──GET /:code─────▶ API ──────read────────────┘
                                                     │
                     Dispatcher (loop) ──due & not leased──▶ Channel (webhook)
                                                              │
                                                   Simulated guest device
                                                   (may be offline / lose acks)
                                                              │
 API ◀──POST /deliveries/:id/ack {token}───────────────────────┘
```

- **Store**: an interface where every method is `async`. Two implementations: in-memory and a JSON file (writes serialized through a queue, written atomically via temp file + rename). No database, per the brief.
- **Code generator**: 5 characters from `a-z0-9` (36^5 ≈ 60.5M), `crypto.randomInt`. Uniqueness is enforced by the store's atomic `createBooking` (the code check and the save are one serialized write), with a bounded retry on collision.
- **Outbox**: the booking and its delivery record are written together, so neither can exist without the other.
- **Dispatcher**: polls for due `PENDING` deliveries, takes a lease (first attempts before retries, so devices that hang don't delay new guests), sends, and schedules the next attempt with exponential backoff (base 1 s, cap 60 s, configurable) and jitter between half and all of it, so there is always time for an ack before a resend. It never gives up; after N attempts it flags the delivery as `stuck` for alerting and keeps trying.
- **Channel**: an interface; the implementation is a webhook to the simulated device. A 2xx means "transport accepted", not "delivered". Only the ack marks a delivery `DELIVERED`.
- **Ack**: `POST /deliveries/:id/ack` with a per-delivery random token, so an ack can't be forged by guessing an id.
- **Simulated device**: a separate small server with switches for being offline for N seconds, dropping messages, losing acks, and latency. It saves received confirmations to a small inbox file, so it still recognizes repeats after a restart, and logs `DISPLAYED` once per code.

### API
| Method & path | Behavior |
|---|---|
| `POST /bookings` `{ reservationId, guest }` | 201 with `{ reservationId, status: "PENDING_DELIVERY" }` (no code in the response). Same reservation and guest again → 200, same booking. Same reservation, different guest → 409. |
| `GET /:code` | Code must match `^[a-z0-9]{5}$` (case-insensitive). 200 with booking details (guest contact masked) and delivery status; 404 if unknown; 429 after 20 unknown codes in a minute from one address (extra). |
| `POST /deliveries/:id/ack` `{ token }` | 204; idempotent; 401 on a wrong token. |
| `GET /health` | Liveness plus delivery counts, attempts and time to delivery (extra). |

### Data
- **Booking**: `code`, `reservationId`, `guest`, `createdAt`
- **Delivery**: `id`, `code`, `reservationId`, `target`, `status` (`PENDING` / `DELIVERED`), `attempts`, `nextAttemptAt`, `leasedUntil`, `ackToken`, `stuck`, `lastError`, `createdAt`, `deliveredAt`

## Milestones (time budget)
| # | Block | Budget | Done when |
|---|---|---|---|
| 1 | Scaffold, `REQUIREMENTS.md` from the brief, README skeleton, logs | 15 min | `npm test` runs |
| 2 | Store (memory + file), code generator, `POST` + `GET` | 45 min | Create and look up a booking with curl; collision test passes |
| 3 | Delivery record, dispatcher, backoff, lease, ack, simulated device | 75 min | Device offline 10 s → back online → shown once, marked `DELIVERED` |
| 4 | Tests | 45 min | All green (see test plan) |
| 5 | Extras (in priority order, as time allows) | 30 min | Each one documented |
| 6 | README, run from a fresh clone | 30 min | `npm i && npm run demo` works |

**Cut rule:** if block 3 isn't done at 2:30 elapsed, extras are dropped and the time goes to tests and the README. Work stops at 4:00; anything unfinished goes to NOT BUILT.

## Test plan
- Code generator: format, alphabet, and a forced collision that must retry.
- Store: 100 concurrent `POST`s → 100 distinct codes; file store reloads its state.
- Idempotent POST: same reservation twice → one booking, one delivery.
- Dispatcher (fake clock): retries follow the backoff schedule; no two attempts in flight; stops after ack.
- End to end: device offline, then online → displayed exactly once; ack lost → redelivered, re-acked, **not** displayed again.
- `GET /:code`: found, not found, invalid format.

## Scope
- **Must:** everything in `REQUIREMENTS.md`.
- **Should:** file store with restart recovery; delivery status in `GET /:code`.
- **Could:** `/health` and simple metrics (pending count, attempts, time to delivery); structured JSON logs; a scripted demo of the failure scenarios; rate limiting on `GET /:code` (moved here from Won't, as we were ahead of time).
- **Won't (this time-box):** real email/SMS/push, auth on `POST`, multi-instance coordination beyond the lease, code expiry, UI.

## Open questions and working assumptions
Both questions were sent on Dec 17. No answer arrived during the work, so the assumptions stand.

1. "Never receive the same confirmation twice": **assumed** to mean the guest's device shows it once (it de-duplicates), since a lost ack forces a retry.
2. Retried `POST` for the same reservation: **assumed** idempotent, returning the existing booking.

## Working agreement
- AI (Claude Code) does most of the typing; I own every line. Rules for the session are in [`CLAUDE.md`](../CLAUDE.md).
- One commit per finished task, with a test or a run behind it. History is never rewritten, so the git log matches `TIME_LOG.md`.

## Change 1: SMS or email, and contact changes
Built on branch `change-1`, not merged into `main`. Requirements R15–R20 and assumptions A8–A12 are in [`REQUIREMENTS.md`](./REQUIREMENTS.md#change-1-sms-or-email-and-contact-changes).

**What makes it hard:** a change can land while an attempt to the old contact is already in flight, and an ack can still arrive from the old contact. Both must be handled without breaking "new contact only" or "never twice". A change is often a correction, so the old contact may not be the guest: its ack must not count, or a stranger could stop delivery to the real guest.

### Approach
1. A contact is `{ channel: "sms" | "email", to }`, inferred from the `guest` string (E.164 phone or email), and `PUT /bookings/:reservationId/contact` changes it; a repeated POST with the original or current contact is a retry (200, no change), any other contact is 409.
2. A change is one atomic store step on a pending delivery: new target, `contactVersion + 1`, a fresh ack token, the per-contact attempt count back to 0, the lease cleared and the next attempt due now. The same contact again is a no-op; a change after the ack is 409.
3. Each attempt is matched by its total attempt number (which never repeats) and its contact version, so an attempt to the old contact that finishes late changes nothing, and one that hasn't sent yet is dropped by the re-read before sending.
4. The ack token is checked in the same store step that marks the delivery delivered, so an ack carrying the old contact's token is refused (401) even if it races the change.
5. Each simulated inbox (one per phone or email) still de-duplicates by code, so each contact shows the confirmation at most once, even after A → B → A; a copy already in flight to the old contact when the change lands can't be recalled.

### How in-flight attempts are matched
Today `finishAttempt` matches on `attempts`, and a contact change doesn't touch it. A late attempt to the old contact, finishing after the change but before the next claim, would push the new contact's first send back by the old backoff and record the old contact's error.

- `attempts` stays the **total**, never reset: it is the history and the attempt's number.
- `contactAttempts` counts attempts to the current contact. It is reset by a change and drives the backoff and the `stuck` flag, so the new contact starts at a 1 s retry and isn't flagged at once.
- `finishAttempt(id, attempt, contactVersion, result)` applies only if the delivery is `PENDING`, its `attempts` equals `attempt` and its `contactVersion` matches. Matching on `contactAttempts` would be wrong: after the change, the new contact's count reaches the old attempt's number again. A test covers exactly that.
- The dispatcher's re-read before sending also compares `contactVersion`: if the contact changed since the claim, it sends nothing. The change already made the next attempt due now.
- A first attempt to a changed contact is claimed with the same priority as a new booking's, ahead of retries.
- Clearing the lease lets the first attempt to the new contact start while the old one is still in flight. They go to different contacts, and the old one's result is ignored.

### Data, API, channel
- **Booking:** `guest` becomes a `Contact` and keeps the contact given at creation (for POST retries).
- **Delivery:** `target` becomes the current `Contact`; new `contactVersion` (starts at 1) and `contactAttempts`.
- **Store:** new `changeContact(reservationId, contact, now)` → `changed` / `unchanged` / `delivered` / `not_found`. `markDelivered(id, token, now)` → `delivered` / `already_delivered` / `wrong_token` / `not_found`.
- **API:** `PUT /bookings/:reservationId/contact` `{ guest }` → 200 `{ reservationId, status }` (no code, no contact), 400, 404, 409. `GET /:code` shows the current contact, masked: emails as before, phones keep the `+`, the first two and the last two digits.
- **Channel:** the message gains `channel`. One `WebhookChannel` posts to `<DEVICE_URL>/<channel>/<to>`; no separate SMS and email classes, as both are simulated the same way. `DEVICE_URL` becomes the device's base URL.
- **Device:** one process with `POST /sms/:to` and `POST /email/:to`. The inbox is keyed by contact and code, and faults can be set per contact, so one contact can be offline while another is online.
- **Data file:** records from `main` store the contact as text. The file store's shape check is tightened so it refuses them; this branch needs a fresh data file.

### Steps (one commit each)
1. Docs: R15–R20, A8–A12, this section.
2. Contact model, validation and masking; `changeContact`; the ack token checked inside `markDelivered`; per-contact count and attempt matching in the stores. Store tests on both stores.
3. `PUT /bookings/:reservationId/contact` and the POST retry rules. App tests.
4. Dispatcher re-read by contact version, the channel path, the device's per-contact inboxes and faults. Dispatcher and end-to-end tests.
5. Demo scenario 5, README "CHANGE-1", AI log entries.
