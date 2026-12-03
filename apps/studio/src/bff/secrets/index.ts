import { BrowserSecretStore } from "./browserSecretStore";

let instance: Promise<BrowserSecretStore> | null = null;

/**
 * The one browser secret store for this page, opened on first use.
 *
 * A failure to open is not cached: IndexedDB can refuse an open once (a blocked
 * upgrade, a private window that grants storage later) and a memoized rejection
 * would make every later read fail for the life of the page.
 */
export function openBrowserSecretStore(): Promise<BrowserSecretStore> {
  instance ??= BrowserSecretStore.open().catch((error: unknown) => {
    instance = null;
    throw error;
  });
  return instance;
}

export { BrowserSecretStore } from "./browserSecretStore";
export type { SecretStore } from "./browserSecretStore";

/** Drop the cached connection so a test can start from an empty database. */
export async function resetBrowserSecretStoreForTests(): Promise<void> {
  const current = instance;
  instance = null;
  if (!current) {
    return;
  }
  try {
    (await current).close();
  } catch {
    /* already closed */
  }
}
