# Booking Confirmation Delivery

`POST /bookings` creates a booking with a unique 5-character code. The server then sends the confirmation to the guest's device, not in the POST response, and keeps retrying until the device acknowledges it. `GET /:code` returns the booking.

**How it works**
1. The booking and its pending delivery are saved in one write, so neither can exist without the other.
2. A dispatcher looks for due deliveries every 500 ms. It leases each one, so only one attempt runs at a time, and posts it to the device.
3. The next attempt is always scheduled, with growing waits (1 s up to 60 s). Only an ack from the device ends the retries.
4. The device saves each confirmation to its inbox, shows it once, and acks every copy it gets.

**Extras:** the scripted demo, `GET /health` with delivery metrics, a limit on guessing codes, restart recovery, and fault switches on the simulated device.

**More detail:** [requirements and the tests that cover them](docs/REQUIREMENTS.md) · [design and plan](docs/PLAN.md)

## HOW TO RUN
Needs Node 22.12 or later (or 24).

```sh
npm install
npm run demo   # about 25 s: offline device, lost acks, device restart, server killed mid-delivery
npm test       # also: npm run typecheck
```

To try it by hand, run the server and the simulated guest device in two terminals:

```sh
npm run dev                                       # API on http://localhost:3000
npm run device -- --offline 10 --ack-loss 0.3     # also --drop 0.3 and --latency 200 (ms)
```

```sh
curl -X POST http://localhost:3000/bookings -H 'content-type: application/json' \
  -d '{"reservationId": "R123", "guest": "ana@example.com"}'
curl http://localhost:3000/a2b34                  # use the code the device displayed
curl http://localhost:3000/health                 # pending, stuck and delivered counts, time to delivery
```

Data is saved in `data/`; delete that folder to start clean. The server reads `PORT`, `DATA_FILE`, `DEVICE_URL`, `RETRY_BASE_MS` and `RETRY_MAX_MS` from the environment. The device reads `API_URL` and `INBOX_FILE`.

## ASSUMPTIONS
**"Never receive it twice" means the guest sees it once.** The brief also says to retry until acknowledged, and over a network both can't hold for the raw message: if the device gets it but the ack is lost, the server can't tell and must send again. So the server delivers at least once, and the device recognizes a repeat, acks it and doesn't show it again. The server still avoids every repeat it can: repeated POSTs, overlapping attempts, and acks that arrive just before a resend.

- **Repeated POST:** the same reservation and guest returns the existing booking (200) and sends nothing new. The same reservation with a different guest is refused (409).
- **Codes:** lowercase letters and digits, as in the brief's example. Lookups ignore case.
- **Retries never stop.** After 10 attempts a delivery is flagged `stuck` in the log and in `/health`, and retries continue.
- **A 2xx from the device isn't a delivery.** Only the ack is, and it must carry the delivery's secret token.
- **`GET /:code` shows little.** Anyone can guess a 5-character code, so the guest contact is masked. After 20 unknown codes in a minute, an address gets a 429.
- **Guest contact:** any non-empty text is accepted, because the channel is simulated. It is compared exactly, so repeating a booking with `Ana@example.com` instead of `ana@example.com` counts as a different guest (409).
- **Storage:** one JSON file, used by one server process. If the file is damaged the server refuses to start, because starting empty would lose pending confirmations.
- **The device saves before it shows.** If it crashes in between, the code isn't announced again, but it is in the inbox. The other order could show it twice.

## NOT BUILT
- **Real channels (email, SMS, push) and fallback between them:** each would implement the `Channel` interface, and a delivery would hold a list of channels to try.
- **More than one server:** leases already stop two workers from sending the same delivery, but the JSON file can't be shared. It needs a `Store` backed by a database.
- **Large volumes:** every change rewrites the whole file, at about 5 ms per write with 100 bookings and 25 ms with 2,000. With 1,000 bookings posted at once, the slowest response took 8 s and the last delivery 38 s; none was lost or sent twice. An append-only log or a database would fix it.
- **Authentication on `POST /bookings` and `/health`:** an API key or service token, checked before the routes.
- **Stronger protection against guessing:** the limit is per address, so guesses spread over many addresses get through. Asking for a second detail, such as the guest's email, would fix it. Behind a proxy, Express must also be told to trust it.
- **Cancelling or expiring a delivery:** a `CANCELLED` or `EXPIRED` status, checked where the dispatcher already re-reads the status before sending.
- **Changing the guest contact while retrying:** update the delivery's `target`; the next attempt would use it.
- **Structured logs and real alerts:** logs are plain text, and `stuck` only reaches the log and `/health`.
- **Encryption of saved data:** guest contacts and codes are stored as plain text.
- **UI:** the brief makes it optional.

## AI LOG
I planned with Claude and built with Claude Code, which wrote most of the code in small steps that I approved. Each step was run and tested before its commit. [`AI_LOG.md`](AI_LOG.md) has every step: what I asked for, how it was checked, and what was corrected.

## TIME SPENT
**1 h 46 min** of the 4 hours, plus 30 minutes before the clock started, spent reading the brief and planning.

| Block | Budget | Actual |
|---|---|---|
| 1. Scaffold and requirements | 15 min | 9 min |
| 2. Stores, codes, `POST` and `GET` | 45 min | 15 min |
| 3. Dispatcher, retries, ack, device | 75 min | 18 min |
| 4. Tests and coverage check | 45 min | 12 min |
| 5. Extras | 30 min | 14 min |
| 6. README, code review and fixes | 30 min | 36 min |

[`TIME_LOG.md`](TIME_LOG.md) has every start and end in Monterrey time (UTC-6), and the git history matches it. Two early commits show the same times in UTC, 6 hours ahead.
