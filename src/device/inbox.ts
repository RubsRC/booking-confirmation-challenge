import { readJsonList, serialQueue, writeJsonList } from "../json-file.js";

export interface InboxItem {
  confirmationCode: string;
  reservationId: string;
}

/** The confirmations this device has received, kept in a file so a restart doesn't forget them. */
export class Inbox {
  private readonly inOrder = serialQueue();

  private constructor(
    private readonly path: string,
    private items: InboxItem[],
  ) {}

  static async open(path: string): Promise<Inbox> {
    const items = await readJsonList<InboxItem>(path, (i) => typeof i?.confirmationCode === "string");
    return new Inbox(path, items);
  }

  /**
   * Returns true if the confirmation is new, once it is saved. Runs one at a time,
   * so two copies arriving together can't both count as new.
   */
  add(item: InboxItem): Promise<boolean> {
    return this.inOrder(async () => {
      if (this.items.some((i) => i.confirmationCode === item.confirmationCode)) return false;
      const items = [...this.items, item];
      await writeJsonList(this.path, items);
      this.items = items;
      return true;
    });
  }
}
