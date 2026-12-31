import { nowIso } from "../id";
import type { LocalStore, OutboxEntity, StoredReceipt } from "../store/types";
import { onBoot, type ReceiptState } from "../../lib/receipts";

/**
 * The durable side of a write receipt: one row per record, so a failed save is
 * recoverable after the toast that announced it has gone. The words and the
 * boot rule live in `lib/receipts.ts`; this only stores them.
 */
export class ReceiptService {
  constructor(private readonly store: LocalStore) {}

  /** Write or replace the receipt for a record. `seq` keeps read order stable. */
  async record(
    recordId: string,
    kind: OutboxEntity,
    state: ReceiptState,
    error: string | null = null,
  ): Promise<StoredReceipt> {
    return this.store.writeTransaction(async (tx) => {
      const existing = await tx.getReceipt(recordId);
      const attempts =
        state === "pending" ? (existing?.attempts ?? 0) + 1 : existing?.attempts ?? 0;
      const receipt: StoredReceipt = {
        recordId,
        kind,
        state,
        attempts,
        error,
        at: nowIso(),
        seq: existing?.seq ?? (await tx.nextSeq()),
      };
      await tx.putReceipt(receipt);
      return receipt;
    });
  }

  /**
   * Reconcile interrupted writes on startup: any receipt still `pending` from
   * a previous session never settled, so persist it as `failed` once at boot.
   * Subsequent `get()` and `list()` reads then agree on `failed` while active
   * `pending` writes in the current session remain `pending`.
   */
  async recoverOnBoot(): Promise<void> {
    const current = await this.store.listReceipts();
    if (!current.some((receipt) => receipt.state === "pending")) {
      return;
    }
    await this.store.writeTransaction(async (tx) => {
      const receipts = await tx.listReceipts();
      for (const receipt of receipts) {
        if (receipt.state === "pending") {
          await tx.putReceipt(onBoot(receipt));
        }
      }
    });
  }

  /** The current receipt for a record, so a transition can compare real states. */
  async get(recordId: string): Promise<StoredReceipt | undefined> {
    return this.store.getReceipt(recordId);
  }

  /** Every receipt, oldest first. */
  async list(): Promise<StoredReceipt[]> {
    return this.store.listReceipts();
  }

  async clear(recordId: string): Promise<void> {
    await this.store.deleteReceipt(recordId);
  }
}
