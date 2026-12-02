import { BrowserSecretStore } from "./browserSecretStore";

let instance: Promise<BrowserSecretStore> | null = null;

/** The one browser secret store for this page, opened on first use. */
export function openBrowserSecretStore(): Promise<BrowserSecretStore> {
  instance ??= BrowserSecretStore.open();
  return instance;
}

export { BrowserSecretStore } from "./browserSecretStore";
export type { SecretStore } from "./browserSecretStore";
