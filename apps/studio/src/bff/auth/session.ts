import { newId } from "../id";

/** Who a local write is attributed to. */
export interface Actor {
  id: string;
  displayName: string;
}

/**
 * The seam every local write goes through so records carry an owner today and
 * can be adopted by a real account later (#1294). Adding OIDC becomes a new
 * implementation of this interface, not a data migration.
 */
export interface AuthSession {
  readonly kind: "local-anonymous";
  /** Stable per browser profile: one workspace per profile until accounts exist. */
  workspaceId(): Promise<string>;
  /** The person making the change; the display name comes from settings. */
  actor(): Promise<Actor>;
  headers(target: "sidecar" | "remote"): HeadersInit;
}

export const WORKSPACE_ID_KEY = "studio.workspace.id";
export const DISPLAY_NAME_KEY = "studio.displayName";
export const STUDIO_TOKEN_KEY = "studio.token";

/** The single actor a profile has today. A real account replaces this id. */
export const LOCAL_ACTOR_ID = "local";

function profileStorage(): Storage | null {
  return typeof localStorage === "undefined" ? null : localStorage;
}

export class LocalAnonymousSession implements AuthSession {
  readonly kind = "local-anonymous" as const;
  private cachedWorkspaceId: string | null = null;

  async workspaceId(): Promise<string> {
    if (this.cachedWorkspaceId) {
      return this.cachedWorkspaceId;
    }
    const storage = profileStorage();
    const existing = storage?.getItem(WORKSPACE_ID_KEY);
    if (existing) {
      this.cachedWorkspaceId = existing;
      return existing;
    }
    const created = newId();
    storage?.setItem(WORKSPACE_ID_KEY, created);
    this.cachedWorkspaceId = created;
    return created;
  }

  async actor(): Promise<Actor> {
    const name = profileStorage()?.getItem(DISPLAY_NAME_KEY)?.trim();
    return { id: LOCAL_ACTOR_ID, displayName: name || "You" };
  }

  headers(target: "sidecar" | "remote"): HeadersInit {
    if (target === "remote") {
      return {};
    }
    const token = profileStorage()?.getItem(STUDIO_TOKEN_KEY);
    return token ? { Authorization: `Bearer ${token}` } : {};
  }
}
