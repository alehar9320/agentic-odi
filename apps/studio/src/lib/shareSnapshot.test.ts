import { describe, expect, it } from "vitest";

import type { SharedArtifactPayload } from "../types";
import { sharedSnapshotFromLocation } from "./share";
import {
  MAX_FRAGMENT,
  SNAPSHOT_VERSION,
  decodeSnapshot,
  encodeSnapshot,
  snapshotFilename,
  snapshotHtmlDocument,
  snapshotPayload,
} from "./shareSnapshot";

const PAYLOAD: SharedArtifactPayload = {
  kind: "landscape",
  expires_at: "2027-01-01T00:00:00+00:00",
  generated_at: "2026-12-17T00:00:00+00:00",
  source: "local",
  jobs: [
    {
      id: "job-1",
      name: "File quotes after an interview",
      description: "When a PM finishes an interview, they want the quotes filed, so they can score the outcome.",
    },
  ],
  outcomes: [
    { id: "out-1", statement: "File a quote without leaving the call", importance: 9, satisfaction: 3, opportunity_score: 15 },
  ],
  evidence: [
    { id: "ev-1", content: "I retype everything at night.", source_name: "Interview 4" },
  ],
};

describe("encodeSnapshot", () => {
  it("round-trips a payload through the fragment", async () => {
    const encoded = await encodeSnapshot(PAYLOAD, { includeEvidence: true });
    expect(encoded.tooLarge).toBe(false);
    if (encoded.tooLarge) {
      return;
    }
    expect(await decodeSnapshot(encoded.fragment)).toEqual(PAYLOAD);
  });

  it("round-trips a browser-local payload honestly", async () => {
    const browserPayload: SharedArtifactPayload = { ...PAYLOAD, source: "browser" };
    const encoded = await encodeSnapshot(browserPayload);
    expect(encoded.tooLarge).toBe(false);
    if (encoded.tooLarge) {
      return;
    }
    const decoded = await decodeSnapshot(encoded.fragment);
    expect(decoded?.source).toBe("browser");
  });

  it("emits a versioned base64url string", async () => {
    const encoded = await encodeSnapshot(PAYLOAD);
    expect(encoded.tooLarge).toBe(false);
    if (encoded.tooLarge) {
      return;
    }
    expect(encoded.fragment.startsWith(SNAPSHOT_VERSION)).toBe(true);
    expect(encoded.fragment.slice(SNAPSHOT_VERSION.length)).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it("reports a payload that does not fit a link", async () => {
    // Incompressible text, so the encoded length is a real bound rather than a
    // measurement of how well the fixture repeats itself.
    let seed = 7;
    const noise = (length: number) => {
      let text = "";
      for (let i = 0; i < length; i += 1) {
        seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
        text += String.fromCharCode(33 + (seed % 90));
      }
      return text;
    };
    const huge: SharedArtifactPayload = {
      ...PAYLOAD,
      outcomes: Array.from({ length: 400 }, (_, index) => ({
        id: `out-${index}`,
        statement: noise(60),
        importance: 5,
        satisfaction: 5,
      })),
    };
    const encoded = await encodeSnapshot(huge);
    expect(encoded.tooLarge).toBe(true);
    if (encoded.tooLarge) {
      expect(encoded.length).toBeGreaterThan(MAX_FRAGMENT);
    }
  });
});

describe("decodeSnapshot", () => {
  it("returns null for garbage without throwing", async () => {
    expect(await decodeSnapshot("garbage")).toBeNull();
    expect(await decodeSnapshot("")).toBeNull();
    expect(await decodeSnapshot(`${SNAPSHOT_VERSION}not!base64`)).toBeNull();
    expect(await decodeSnapshot(`${SNAPSHOT_VERSION}aGVsbG8`)).toBeNull();
  });

  it("returns null when decoded array fields are not arrays of objects", async () => {
    const stream = new CompressionStream("deflate-raw");
    const writer = stream.writable.getWriter();
    const badJson = JSON.stringify({
      kind: "landscape",
      expires_at: "",
      generated_at: "2026-12-17T00:00:00+00:00",
      source: "browser",
      outcomes: "not-an-array",
    });
    void writer.write(new TextEncoder().encode(badJson)).then(() => writer.close());
    const reader = stream.readable.getReader();
    const chunks: Uint8Array[] = [];
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
    }
    const merged = new Uint8Array(chunks.reduce((sum, c) => sum + c.length, 0));
    let offset = 0;
    for (const c of chunks) {
      merged.set(c, offset);
      offset += c.length;
    }
    let bin = "";
    for (const b of merged) bin += String.fromCharCode(b);
    const encoded = SNAPSHOT_VERSION + btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    expect(await decodeSnapshot(encoded)).toBeNull();
  });
});

describe("snapshotPayload", () => {
  it("leaves evidence out unless the sender opts in", () => {
    const withOutcomeEvidence: SharedArtifactPayload = {
      ...PAYLOAD,
      outcomes: [{ ...PAYLOAD.outcomes![0], evidence: "Customer quote on outcome" }],
    };
    const stripped = snapshotPayload(withOutcomeEvidence);
    expect(stripped.evidence).toBeUndefined();
    expect(stripped.outcomes?.[0].evidence).toBeUndefined();
    expect(snapshotPayload(PAYLOAD, { includeEvidence: true }).evidence).toEqual(PAYLOAD.evidence);
  });

  it("keeps the scores and the job context", () => {
    const snapshot = snapshotPayload(PAYLOAD);
    expect(snapshot.outcomes).toEqual(PAYLOAD.outcomes);
    expect(snapshot.jobs).toEqual(PAYLOAD.jobs);
  });
});

describe("sharedSnapshotFromLocation", () => {
  it("reads the fragment without asking the server for anything", () => {
    expect(sharedSnapshotFromLocation({ hash: "#s=v1.abc" })).toBe("v1.abc");
  });

  it("returns null for a hash that carries no snapshot", () => {
    expect(sharedSnapshotFromLocation({ hash: "" })).toBeNull();
    expect(sharedSnapshotFromLocation({ hash: "#" })).toBeNull();
    expect(sharedSnapshotFromLocation({ hash: "#other=1" })).toBeNull();
  });
});

describe("snapshotHtmlDocument", () => {
  it("renders a self-contained escaped HTML copy with no scripts", () => {
    const html = snapshotHtmlDocument(
      snapshotPayload({
        ...PAYLOAD,
        source: "seed",
        outcomes: [
          {
            id: "O-<1>",
            statement: "Avoid <script>alert(1)</script> injection",
            importance: 9,
            satisfaction: 3,
            opportunity_score: 15,
          },
        ],
      }),
    );

    expect(html).toContain("This is a copy of the landscape. It won't update when the sender edits.");
    expect(html).toContain("Sample data.");
    expect(html).toContain("Avoid &lt;script&gt;alert(1)&lt;/script&gt; injection");
    expect(html).not.toContain("<script>");
    expect(html).toContain("No evidence was shared.");
    expect(snapshotFilename(PAYLOAD)).toBe("agentic-odi-landscape-2026-12-17.html");
  });
});
