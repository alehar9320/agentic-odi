import { describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { devTokenPath, readDevToken } from "../../../devToken";

describe("devToken", () => {
  it("prefers the env override", () => {
    expect(devTokenPath({ AGENTIC_ODI_STUDIO_TOKEN: "/tmp/override" })).toBe("/tmp/override");
  });

  it("uses XDG_CONFIG_HOME", () => {
    expect(devTokenPath({ XDG_CONFIG_HOME: "/xdg" })).toBe("/xdg/agentic-odi/studio-token");
  });

  it("falls back to the home config dir", () => {
    expect(devTokenPath({}, "/home/me")).toBe("/home/me/.config/agentic-odi/studio-token");
  });

  it("returns null when the token file is missing", () => {
    const dir = mkdtempSync(join(tmpdir(), "devtoken-"));
    const path = join(dir, "studio-token");
    const previous = process.env.AGENTIC_ODI_STUDIO_TOKEN;
    process.env.AGENTIC_ODI_STUDIO_TOKEN = path;
    try {
      expect(readDevToken()).toBeNull();
    } finally {
      if (previous === undefined) delete process.env.AGENTIC_ODI_STUDIO_TOKEN;
      else process.env.AGENTIC_ODI_STUDIO_TOKEN = previous;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reads and trims a written token", () => {
    const dir = mkdtempSync(join(tmpdir(), "devtoken-"));
    const path = join(dir, "studio-token");
    writeFileSync(path, "  secret-token  \n");
    const previous = process.env.AGENTIC_ODI_STUDIO_TOKEN;
    process.env.AGENTIC_ODI_STUDIO_TOKEN = path;
    try {
      expect(readDevToken()).toBe("secret-token");
    } finally {
      if (previous === undefined) delete process.env.AGENTIC_ODI_STUDIO_TOKEN;
      else process.env.AGENTIC_ODI_STUDIO_TOKEN = previous;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});