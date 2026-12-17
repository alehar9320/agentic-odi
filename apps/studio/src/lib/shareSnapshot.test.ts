import { describe, expect, it } from "vitest";

import type { SharedArtifactPayload } from "../types";
import { sharedSnapshotFromLocation } from "./share";
import {
  MAX_FRAGMENT,
  SNAPSHOT_VERSION,
  decodeSnapshot,
  encodeSnapshot,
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
      statement: "When a PM finishes an interview, they want the quotes filed, so they can score the outcome.",
    },
  ],
  outcomes: [
    { id: "out-1", statement: "File a quote without leaving the call", importance: 9, satisfaction: 3 },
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
});

describe("snapshotPayload", () => {
  it("leaves evidence out unless the sender opts in", () => {
    expect(snapshotPayload(PAYLOAD).evidence).toBeUndefined();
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
