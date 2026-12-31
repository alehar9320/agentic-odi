import { openDB, type IDBPDatabase } from "idb";

import {
  DB_NAME,
  DB_VERSION,
  migrationSteps,
  type StudioDb,
} from "../store/migrations";

/**
 * A secret the browser can hold for this device (#1285). `remember: false` keeps
 * it in memory for the session only; `true` persists ciphertext in IndexedDB.
 */
export interface SecretStore {
  get(name: string): Promise<string | null>;
  set(name: string, value: string, opts: { remember: boolean }): Promise<void>;
  clear(name: string): Promise<void>;
  status(name: string): Promise<{ configured: boolean; set_at?: string }>;
  isRemembered?(name: string): Promise<boolean>;
}

/** `meta` key holding the non-extractable AES-GCM wrapping key. */
export const SECRET_WRAP_KEY = "secret-wrap-key";

interface SessionSecret {
  value: string;
  set_at: string;
}

/**
 * Secrets kept in the browser's own IndexedDB, encrypted with AES-GCM under a
 * non-extractable `CryptoKey`. The plaintext never touches a persisted record,
 * an export, `localStorage`, or a log.
 */
export class BrowserSecretStore implements SecretStore {
  private readonly db: IDBPDatabase<StudioDb>;
  private readonly session = new Map<string, SessionSecret>();
  private readonly onClose?: () => void;
  private closed = false;
  private writeQueue: Promise<void> = Promise.resolve();

  private constructor(db: IDBPDatabase<StudioDb>, onClose?: () => void) {
    this.db = db;
    this.onClose = onClose;
    // Another tab upgrading to a newer schema needs this handle out of the way
    // immediately so its upgrade does not stall on `blocked`.
    db.addEventListener("versionchange", () => {
      this.close();
    });
    db.addEventListener("close", () => {
      this.handleClose();
    });
  }

  static async open(onClose?: () => void): Promise<BrowserSecretStore> {
    const db = await openDB<StudioDb>(DB_NAME, DB_VERSION, {
      upgrade(database, oldVersion, newVersion) {
        for (const step of migrationSteps(oldVersion, newVersion ?? DB_VERSION)) {
          step(database);
        }
      },
    });
    return new BrowserSecretStore(db, onClose);
  }

  private handleClose(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.onClose?.();
  }

  private enqueueWrite<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.writeQueue.then(fn, fn);
    this.writeQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async key(): Promise<CryptoKey> {
    // Read `meta` every time instead of holding an in-memory copy: `clearAll`
    // deletes `meta` on a separate store handle, and a stale cached key would
    // encrypt records a reload can never decrypt.
    const stored = (await this.db.get("meta", SECRET_WRAP_KEY))?.value;
    if (stored instanceof CryptoKey) {
      return stored;
    }
    // Generate the candidate outside the transaction so no WebCrypto `await`
    // runs inside IndexedDB's auto-committing tx, then insert only if `meta`
    // still has no wrapping key so concurrent first-time saves share one key.
    // Non-extractable: the key can encrypt and decrypt here, but its bytes can
    // never be read back out, so a copy of the database is useless elsewhere.
    const candidate = await crypto.subtle.generateKey(
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"],
    );
    const tx = this.db.transaction("meta", "readwrite");
    const existing = (await tx.store.get(SECRET_WRAP_KEY))?.value;
    if (existing instanceof CryptoKey) {
      await tx.done;
      return existing;
    }
    await tx.store.put({ key: SECRET_WRAP_KEY, value: candidate });
    await tx.done;
    return candidate;
  }

  async set(name: string, value: string, opts: { remember: boolean }): Promise<void> {
    return this.enqueueWrite(async () => {
      const set_at = new Date().toISOString();
      if (!opts.remember) {
        this.session.set(name, { value, set_at });
        // A session-only write replaces any persisted copy, so a reload cannot
        // resurrect a key the person chose not to remember.
        await this.db.delete("secrets", name);
        return;
      }
      const key = await this.key();
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const ciphertext = await crypto.subtle.encrypt(
        { name: "AES-GCM", iv },
        key,
        new TextEncoder().encode(value),
      );
      await this.db.put("secrets", { name, ciphertext, iv, set_at });
      this.session.delete(name);
    });
  }

  async get(name: string): Promise<string | null> {
    const inSession = this.session.get(name);
    if (inSession) {
      return inSession.value;
    }
    const record = await this.db.get("secrets", name);
    if (!record) {
      return null;
    }
    const key = await this.key();
    const plaintext = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: new Uint8Array(record.iv) },
      key,
      record.ciphertext,
    );
    return new TextDecoder().decode(plaintext);
  }

  async clear(name: string): Promise<void> {
    return this.enqueueWrite(async () => {
      this.session.delete(name);
      await this.db.delete("secrets", name);
    });
  }

  async isRemembered(name: string): Promise<boolean> {
    return (await this.db.get("secrets", name)) !== undefined;
  }

  async status(name: string): Promise<{ configured: boolean; set_at?: string }> {
    const inSession = this.session.get(name);
    if (inSession) {
      return { configured: true, set_at: inSession.set_at };
    }
    const record = await this.db.get("secrets", name);
    return record
      ? { configured: true, set_at: record.set_at }
      : { configured: false };
  }

  close(): void {
    if (!this.closed) {
      this.handleClose();
      this.db.close();
    }
  }
}
