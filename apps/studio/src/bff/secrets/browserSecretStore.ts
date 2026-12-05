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
  private wrapKey: CryptoKey | null = null;

  private constructor(db: IDBPDatabase<StudioDb>) {
    this.db = db;
  }

  static async open(): Promise<BrowserSecretStore> {
    const db = await openDB<StudioDb>(DB_NAME, DB_VERSION, {
      upgrade(database, oldVersion, newVersion) {
        for (const step of migrationSteps(oldVersion, newVersion ?? DB_VERSION)) {
          step(database);
        }
      },
    });
    return new BrowserSecretStore(db);
  }

  private async key(): Promise<CryptoKey> {
    if (this.wrapKey) {
      return this.wrapKey;
    }
    const stored = (await this.db.get("meta", SECRET_WRAP_KEY))?.value;
    if (stored instanceof CryptoKey) {
      this.wrapKey = stored;
      return stored;
    }
    // Non-extractable: the key can encrypt and decrypt here, but its bytes can
    // never be read back out, so a copy of the database is useless elsewhere.
    const key = await crypto.subtle.generateKey(
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"],
    );
    await this.db.put("meta", { key: SECRET_WRAP_KEY, value: key });
    this.wrapKey = key;
    return key;
  }

  async set(name: string, value: string, opts: { remember: boolean }): Promise<void> {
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
    this.session.delete(name);
    await this.db.delete("secrets", name);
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
    this.db.close();
  }
}
