import {
  isHttpsOrLoopbackUrl,
  isSidecarProxy,
  PLACEHOLDER_API_KEY,
} from "../../lib/modelEndpoint";
import { BrowserSecretStore } from "./browserSecretStore";

let instance: Promise<BrowserSecretStore> | null = null;

/**
 * The one browser secret store for this page, opened on first use.
 *
 * A failure to open is not cached: IndexedDB can refuse an open once (a blocked
 * upgrade, a private window that grants storage later) and a memoized rejection
 * would make every later read fail for the life of the page. Closing the handle
 * (including on `versionchange`) also drops the cache so callers never hold a
 * dead connection.
 */
export function openBrowserSecretStore(): Promise<BrowserSecretStore> {
  if (!instance) {
    const created = BrowserSecretStore.open(() => {
      if (instance === created) {
        instance = null;
      }
    }).catch((error: unknown) => {
      if (instance === created) {
        instance = null;
      }
      throw error;
    });
    instance = created;
  }
  return instance;
}

export { BrowserSecretStore } from "./browserSecretStore";
export type { SecretStore } from "./browserSecretStore";

/**
 * The key a chat turn should send.
 *
 * Persisted settings never carry the model key, so a page loaded after a reload
 * arrives with the shipped placeholder. When the endpoint is one this browser
 * calls directly over HTTPS or loopback, the key kept here (#1285) fills that
 * gap; a sidecar-proxy address or cleartext non-loopback URL keeps whatever its
 * request carried.
 */
export async function modelKeyFor(request: {
  base_url: string;
  api_key: string;
  model: string;
}): Promise<string> {
  const baseUrl = request.base_url.trim();
  const placeholder =
    !request.api_key.trim() || request.api_key === PLACEHOLDER_API_KEY;
  if (
    !placeholder ||
    !baseUrl ||
    !request.model.trim() ||
    isSidecarProxy(baseUrl) ||
    !isHttpsOrLoopbackUrl(baseUrl)
  ) {
    return request.api_key;
  }
  const store = await openBrowserSecretStore();
  return (await store.get("model-key")) ?? request.api_key;
}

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
