import { beforeEach, describe, expect, it } from "vitest";

import {
  DISPLAY_NAME_KEY,
  LOCAL_ACTOR_ID,
  LocalAnonymousSession,
  STUDIO_TOKEN_KEY,
  WORKSPACE_ID_KEY,
} from "./session";

describe("LocalAnonymousSession", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("keeps one stable workspace id across instances over the same profile", async () => {
    const first = await new LocalAnonymousSession().workspaceId();
    const second = await new LocalAnonymousSession().workspaceId();

    expect(first).toBeTruthy();
    expect(second).toBe(first);
    expect(localStorage.getItem(WORKSPACE_ID_KEY)).toBe(first);
  });

  it("reuses a workspace id the profile already holds", async () => {
    localStorage.setItem(WORKSPACE_ID_KEY, "existing-workspace");
    expect(await new LocalAnonymousSession().workspaceId()).toBe("existing-workspace");
  });

  it("names the actor from settings, defaulting to You", async () => {
    const session = new LocalAnonymousSession();
    expect(await session.actor()).toEqual({ id: LOCAL_ACTOR_ID, displayName: "You" });

    localStorage.setItem(DISPLAY_NAME_KEY, "  Ada  ");
    expect(await session.actor()).toEqual({ id: LOCAL_ACTOR_ID, displayName: "Ada" });
  });

  it("sends the sidecar token only to the sidecar", () => {
    localStorage.setItem(STUDIO_TOKEN_KEY, "token-123");
    const session = new LocalAnonymousSession();

    expect(session.headers("sidecar")).toEqual({ Authorization: "Bearer token-123" });
    expect(session.headers("remote")).toEqual({});
  });

  it("sends no Authorization header when the profile has no token", () => {
    expect(new LocalAnonymousSession().headers("sidecar")).toEqual({});
  });
});
