// Tests for the vendored href URL helpers: safe links and host extraction.
import { describe, expect, it } from "vitest";

import { hostOf, safeHref } from "./href";

describe("href security utilities", () => {
  it("allows https, http, mailto, and relative links while blocking script, data, and vbscript schemes", () => {
    expect(safeHref("https://example.com/a")).toBe("https://example.com/a");
    expect(safeHref("http://example.com/a")).toBe("http://example.com/a");
    expect(safeHref("mailto:person@example.com")).toBe("mailto:person@example.com");
    expect(safeHref("/docs/guide")).toBe("/docs/guide");
    expect(safeHref(" javascript:alert(1) ")).toBeUndefined();
    expect(safeHref("javascript:alert(1)")).toBeUndefined();
    expect(safeHref("data:text/html,<script>")).toBeUndefined();
    expect(safeHref("vbscript:msgbox")).toBeUndefined();
  });

  it("returns the host without www and rejects unsafe, relative, and missing URLs", () => {
    expect(hostOf("https://www.strategyn.com/odi")).toBe("strategyn.com");
    expect(hostOf("https://docs.example.com/path")).toBe("docs.example.com");
    expect(hostOf("/docs/guide")).toBeUndefined();
    expect(hostOf("javascript:alert(1)")).toBeUndefined();
    expect(hostOf(undefined)).toBeUndefined();
  });
});
