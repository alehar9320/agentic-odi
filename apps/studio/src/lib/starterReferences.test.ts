import { describe, expect, it } from "vitest";

import snapshot from "../data/yc-rfs.snapshot.json";
import { INTRO_TURNS, MAX_VALUE_LENGTH, hasIntroAnswers } from "./intro";
import {
  STARTER_REFERENCES,
  featuredStarterReferences,
  moreStarterReferences,
  starterReferenceById,
} from "./starterReferences";

const SNAPSHOT_SLUGS = new Set(snapshot.items.map((item) => item.slug));

describe("the starter reference catalog", () => {
  it("offers three featured references and three alternatives", () => {
    expect(featuredStarterReferences()).toHaveLength(3);
    expect(moreStarterReferences()).toHaveLength(3);
    expect(STARTER_REFERENCES).toHaveLength(6);
  });

  it("keeps the total between three and seven, with unique record ids", () => {
    expect(STARTER_REFERENCES.length).toBeGreaterThanOrEqual(3);
    expect(STARTER_REFERENCES.length).toBeLessThanOrEqual(7);
    const ids = STARTER_REFERENCES.map((reference) => reference.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) {
      expect(id).toMatch(/^REF-[a-z0-9]+(?:-[a-z0-9]+)*$/);
    }
  });

  it("cross-references every curated slug against the committed snapshot", () => {
    for (const reference of STARTER_REFERENCES) {
      expect(SNAPSHOT_SLUGS.has(reference.slug)).toBe(true);
      const item = snapshot.items.find((candidate) => candidate.slug === reference.slug);
      expect(reference.title).toBe(item?.title);
      expect(reference.source.author).toBe(item?.author);
      expect(reference.source.url).toBe(`${snapshot.source_url}#${reference.slug}`);
      expect(reference.source.batch).toBe(snapshot.batch);
    }
  });

  it("answers every intro turn within the stored length cap", () => {
    for (const reference of STARTER_REFERENCES) {
      expect(hasIntroAnswers(reference.introAnswers)).toBe(true);
      for (const turn of INTRO_TURNS) {
        const answer = reference.introAnswers[turn.id];
        expect(answer, `${reference.id} is missing ${turn.id}`).toBeTruthy();
        expect(answer!.length).toBeLessThanOrEqual(MAX_VALUE_LENGTH);
      }
    }
  });

  it("resolves a reference by record id or by slug", () => {
    const [first] = STARTER_REFERENCES;
    expect(starterReferenceById(first.id)).toBe(first);
    expect(starterReferenceById(first.slug)).toBe(first);
    expect(starterReferenceById("REF-not-a-real-entry")).toBeUndefined();
  });
});
