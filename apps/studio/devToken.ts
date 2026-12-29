import { readFileSync } from "node:fs";
import { homedir as osHomedir } from "node:os";
import { join } from "node:path";

/**
 * The sidecar token file for the Vite dev server.
 *
 * Mirrors `sidecar_token_path()`: the env override wins, then
 * `XDG_CONFIG_HOME/agentic-odi/studio-token`, then
 * `<home>/.config/agentic-odi/studio-token`.
 */
export function devTokenPath(
  env: NodeJS.ProcessEnv = process.env,
  homedir: string = osHomedir(),
): string {
  const configured = env.AGENTIC_ODI_STUDIO_TOKEN;
  if (configured) {
    return configured;
  }
  const xdg = env.XDG_CONFIG_HOME;
  if (xdg) {
    return join(xdg, "agentic-odi", "studio-token");
  }
  return join(homedir, ".config", "agentic-odi", "studio-token");
}

/** The trimmed token, or `null` when it is absent or unreadable. */
export function readDevToken(): string | null {
  try {
    const token = readFileSync(devTokenPath(), "utf8").trim();
    return token.length > 0 ? token : null;
  } catch {
    return null;
  }
}