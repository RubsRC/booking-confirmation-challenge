import { readJsonList, serialQueue, writeJsonList } from "../json-file.js";

export interface InboxItem {
  channel: "sms" | "email";
  /** The phone or address it arrived at: each contact is its own inbox. */
  to: string;
  confirmationCode: string;
  reservationId: string;
}

/**
 * The confirmations received, per contact, kept in a file so a restart doesn't forget
 * them. One file stands for every phone and mailbox of the simulated guests.
 */
export class Inbox {
  private readonly inOrder = serialQueue();

  private constructor(
    private readonly path: string,
    private items: InboxItem[],
  ) {}

  static async open(path: string): Promise<Inbox> {
    // Files from before contacts had a channel are refused, not misread.
    const items = await readJsonList<InboxItem>(
      path,
      (i) => typeof i?.confirmationCode === "string" && typeof i.to === "string" && typeof i.channel === "string",
    );
    return new Inbox(path, items);
  }

  /**
   * Returns true if the confirmation is new to this contact, once it is saved. Runs one
   * at a time, so two copies arriving together can't both count as new.
   */
  add(item: InboxItem): Promise<boolean> {
    const same = (i: InboxItem) =>
      i.confirmationCode === item.confirmationCode && i.channel === item.channel && i.to === item.to;
    return this.inOrder(async () => {
      if (this.items.some(same)) return false;
      const items = [...this.items, item];
      await writeJsonList(this.path, items);
      this.items = items;
      return true;
    });
  }
}
