import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { changeContact, createBooking } from "../src/bookings.js";
import type { Channel, ConfirmationMessage } from "../src/channel.js";
import { Dispatcher, type DispatcherOptions, retryDelay } from "../src/dispatcher.js";
import { MemoryStore } from "../src/store/memory-store.js";
import { email, sms } from "./stores.js";

describe("retryDelay", () => {
  afterEach(() => vi.restoreAllMocks());
  const range = (attempt: number) =>
    [0, 1].map((random) => {
      vi.spyOn(Math, "random").mockReturnValue(random);
      return retryDelay(attempt, 1_000, 60_000);
    });

  test("doubles up to the cap, and never waits less than half of it [R8]", () => {
    expect(range(1)).toEqual([500, 1_000]);
    expect(range(2)).toEqual([1_000, 2_000]);
    expect(range(3)).toEqual([2_000, 4_000]);
    expect(range(7)).toEqual([30_000, 60_000]);
    expect(range(5_000)).toEqual([30_000, 60_000]);
  });
});

describe("Dispatcher", () => {
  let store: MemoryStore;
  let sent: { at: number; message: ConfirmationMessage }[];
  let dispatchers: Dispatcher[];

  beforeEach(() => {
    vi.useFakeTimers({ now: 0 });
    vi.spyOn(Math, "random").mockReturnValue(1); // the longest delay: 1 s, 2 s, 4 s...
    store = new MemoryStore();
    sent = [];
    dispatchers = [];
  });
  afterEach(async () => {
    const stopped = Promise.all(dispatchers.map((d) => d.stop()));
    await vi.advanceTimersByTimeAsync(60_000); // lets hanging sends time out
    await stopped;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  /** Starts a dispatcher that records each send and then does what `respond` says. */
  function start(respond: Channel["send"], options?: Partial<DispatcherOptions>): Dispatcher {
    const channel: Channel = {
      send: (message, signal) => {
        sent.push({ at: Date.now(), message });
        return respond(message, signal);
      },
    };
    const dispatcher = new Dispatcher(store, channel, options);
    dispatchers.push(dispatcher);
    dispatcher.start();
    return dispatcher;
  }
  const accept = async () => {};
  const offline = async () => {
    throw new Error("offline");
  };
  const hang: Channel["send"] = (_message, signal) =>
    new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));

  async function book(reservationId = "R1") {
    const result = await createBooking(store, { reservationId, guest: email("ana@example.com") });
    if (result.outcome !== "created") throw new Error(result.outcome);
    return result.record.delivery;
  }
  const times = () => sent.map((s) => s.at);

  test("sends the code, the reservation and what the device needs to ack [R6]", async () => {
    const delivery = await book();
    start(accept);
    await vi.advanceTimersByTimeAsync(0);
    expect(sent.map((s) => s.message)).toEqual([
      {
        channel: "email",
        to: "ana@example.com",
        confirmationCode: delivery.code,
        reservationId: "R1",
        deliveryId: delivery.id,
        ackToken: delivery.ackToken,
      },
    ]);
  });

  test("keeps retrying an offline device on the backoff schedule [R8]", async () => {
    const { id } = await book();
    start(offline);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(times()).toEqual([0, 1_000, 3_000, 7_000, 15_000]);
    expect(await store.findDelivery(id)).toMatchObject({ status: "PENDING", lastError: "offline" });
  });

  test("a send that was accepted but not acknowledged is retried too [R7]", async () => {
    const { id } = await book();
    start(accept);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(times()).toEqual([0, 1_000, 3_000]);
    expect(await store.findDelivery(id)).toMatchObject({ status: "PENDING", lastError: null });
  });

  test("stops after the ack [R7, R9]", async () => {
    const { id, ackToken } = await book();
    start(accept);
    await vi.advanceTimersByTimeAsync(1_200);
    await store.markDelivered(id, ackToken, Date.now());
    await vi.advanceTimersByTimeAsync(600_000);
    expect(times()).toEqual([0, 1_000]);
  });

  test("an ack that lands while the delivery is being claimed cancels the send [R9]", async () => {
    const claimDue = store.claimDue.bind(store);
    vi.spyOn(store, "claimDue").mockImplementation(async (...args) => {
      const claimed = await claimDue(...args);
      for (const d of claimed) await store.markDelivered(d.id, d.ackToken, Date.now());
      return claimed;
    });
    await book();
    start(accept);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sent).toEqual([]);
  });

  test("is flagged stuck after N attempts but never given up [R8]", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { id } = await book();
    start(offline, { stuckAfter: 3 });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await store.findDelivery(id)).toMatchObject({ attempts: 2, stuck: false });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await store.findDelivery(id)).toMatchObject({ attempts: 3, stuck: true });

    await vi.advanceTimersByTimeAsync(24 * 60 * 60_000);
    expect(sent.length).toBeGreaterThan(1_000); // about one a minute for a day
    expect(warn).toHaveBeenCalledTimes(1);
  });

  test("a hanging device is not sent to twice at once, and does not delay others [R8, R9]", async () => {
    const slow = await book("slow");
    start((message, signal) =>
      message.reservationId === "slow" ? hang(message, signal) : accept(),
    );
    await vi.advanceTimersByTimeAsync(600);
    await book("fast");
    await vi.advanceTimersByTimeAsync(4_300);
    expect(sent.filter((s) => s.message.reservationId === "slow")).toHaveLength(1);
    expect(sent.filter((s) => s.message.reservationId === "fast")[0]?.at).toBe(1_000);

    await vi.advanceTimersByTimeAsync(200);
    expect(await store.findDelivery(slow.id)).toMatchObject({ lastError: "no answer in 5000 ms" });
  });

  test("two dispatchers on one store send each attempt once [R9]", async () => {
    await book();
    start(offline);
    start(offline);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(times()).toEqual([0, 1_000, 3_000]);
  });

  describe("contact changes", () => {
    const bob = sms("+525512345678");
    const change = () => changeContact(store, "R1", bob);
    const sentTo = (to: string) => sent.filter((s) => s.message.to === to).map((s) => s.at);

    test("a change between the claim and the send: nothing goes to the old contact [R18]", async () => {
      const claimDue = store.claimDue.bind(store);
      vi.spyOn(store, "claimDue").mockImplementationOnce(async (...args) => {
        const claimed = await claimDue(...args);
        await change();
        return claimed;
      });
      await book();
      start(accept);
      await vi.advanceTimersByTimeAsync(600);

      const { ackToken } = (await store.findDelivery(store.records()[0]!.delivery.id))!;
      expect(sent).toEqual([{ at: 500, message: expect.objectContaining({ channel: "sms", to: bob.to, ackToken }) }]);
    });

    test("the backoff starts again for the new contact, and the old one gets nothing more [R18]", async () => {
      await book();
      start(offline);
      await vi.advanceTimersByTimeAsync(20_000);
      await change();
      await vi.advanceTimersByTimeAsync(4_000);

      expect(sentTo("ana@example.com")).toEqual([0, 1_000, 3_000, 7_000, 15_000]);
      expect(sentTo(bob.to)).toEqual([20_500, 21_500, 23_500]);
      expect(store.records()[0]!.delivery).toMatchObject({ attempts: 8, contactAttempts: 3 });
    });

    test("an attempt in flight to the old contact doesn't hold up or reschedule the new one [R18, R20]", async () => {
      await book();
      start((message, signal) => (message.to === bob.to ? accept() : hang(message, signal)));
      await vi.advanceTimersByTimeAsync(100); // the attempt to ana hangs
      await change();
      await vi.advanceTimersByTimeAsync(8_000); // ana's attempt times out at 5 s; its result is ignored

      expect(sentTo("ana@example.com")).toEqual([0]);
      expect(sentTo(bob.to)).toEqual([500, 1_500, 3_500, 7_500]);
    });
  });

  test("a storage error does not end the loop [R8]", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await book();
    vi.spyOn(store, "claimDue").mockRejectedValueOnce(new Error("disk full"));
    start(accept);
    await vi.advanceTimersByTimeAsync(500);
    expect(times()).toEqual([500]);
  });

  test("an attempt that cannot be recorded is retried once its lease expires [R8]", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await book();
    vi.spyOn(store, "finishAttempt").mockRejectedValueOnce(new Error("disk full"));
    start(accept);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(times()).toEqual([0, 15_000]);
  });

  test("respects the limit of sends in flight", async () => {
    for (const r of ["R1", "R2", "R3"]) await book(r);
    start(hang, { maxInFlight: 2 });
    await vi.advanceTimersByTimeAsync(4_000);
    expect(sent).toHaveLength(2);
  });

  test("stop waits for the current send and starts no more", async () => {
    await book();
    const dispatcher = start(hang);
    await vi.advanceTimersByTimeAsync(100);
    let stopped = false;
    void dispatcher.stop().then(() => (stopped = true));
    await vi.advanceTimersByTimeAsync(4_800);
    expect(stopped).toBe(false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(stopped).toBe(true);
    expect(sent).toHaveLength(1);
  });

  test("refuses a lease shorter than the send timeout [R9]", () => {
    expect(() => new Dispatcher(store, { send: accept }, { leaseMs: 1_000 })).toThrow(/leaseMs/);
  });
});
