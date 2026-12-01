import { describe, expect, it } from "vitest";

import { canPreload, hostOf, safeBackgroundImage, safeHref } from "./href";

describe("href security utilities", () => {
  it("allows https, http, mailto, and relative links while blocking script/data schemes", () => {
    expect(safeHref("https://example.com/a")).toBe("https://example.com/a");
    expect(safeHref("/docs/guide")).toBe("/docs/guide");
    expect(safeHref("javascript:alert(1)")).toBeUndefined();
    expect(safeHref("data:text/html,<script>")).toBeUndefined();
    expect(safeHref("vbscript:msgbox")).toBeUndefined();
    expect(hostOf("https://www.strategyn.com/odi")).toBe("strategyn.com");
    expect(hostOf("javascript:alert(1)")).toBeUndefined();
  });

  it("restricts remote preloads to listed origins and rejects indirect CSS", () => {
    expect(canPreload("data:image/png;base64,AAA", undefined)).toBe(true);
    expect(canPreload("https://cdn.example.com/a.png", ["https://cdn.example.com"])).toBe(true);
    expect(canPreload("https://evil.example/a.png", ["https://cdn.example.com"])).toBe(false);
    expect(safeBackgroundImage('url("/img/bg.png")', undefined)).toBe('url("/img/bg.png")');
    expect(safeBackgroundImage("var(--x)", undefined)).toBeUndefined();
  });
});
