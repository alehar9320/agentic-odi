import { describe, expect, it } from "vitest";

import { shareUrlFor, shareableOrigin } from "./shareUrl";

describe("shareableOrigin", () => {
  it("returns null for Tauri's non-HTTP origin", () => {
    expect(shareableOrigin("tauri://localhost")).toBeNull();
  });

  it("returns null for http://tauri.localhost", () => {
    expect(shareableOrigin("http://tauri.localhost")).toBeNull();
  });

  it("returns the origin for http", () => {
    expect(shareableOrigin("http://localhost:3000")).toBe("http://localhost:3000");
  });

  it("returns the origin for https", () => {
    expect(shareableOrigin("https://agentic-odi.alehar.workers.dev")).toBe(
      "https://agentic-odi.alehar.workers.dev",
    );
  });

  it("returns null for an unparseable string", () => {
    expect(shareableOrigin("not a url")).toBeNull();
  });
});

describe("shareUrlFor", () => {
  it("appends the path to a shareable origin", () => {
    expect(shareUrlFor("https://x.test", "/shared/abc")).toBe(
      "https://x.test/shared/abc",
    );
  });

  it("returns null for Tauri origins", () => {
    expect(shareUrlFor("tauri://localhost", "/shared/abc")).toBeNull();
    expect(shareUrlFor("http://tauri.localhost", "/shared/abc")).toBeNull();
  });

  it("returns null for an unparseable origin", () => {
    expect(shareUrlFor("not a url", "/shared/abc")).toBeNull();
  });
});
