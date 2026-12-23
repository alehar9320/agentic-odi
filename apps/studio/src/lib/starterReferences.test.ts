import { describe, expect, it } from "vitest";

import snapshot from "../data/yc-rfs.snapshot.json";
import { MAX_VALUE_LENGTH, hasIntroAnswers } from "./intro";
import {
  STARTER_REFERENCES,
  featuredStarterReferences,
  moreStarterReferences,
  starterReferenceById,
} from "./starterReferences";

describe("starter references", () => {
  it("keeps a curated catalog of six items within the three-to-seven cap", () => {
    expect(STARTER_REFERENCES.length).toBe(6);
    expect(STARTER_REFERENCES.length).toBeGreaterThanOrEqual(3);
    expect(STARTER_REFERENCES.length).toBeLessThanOrEqual(7);
  });

  it("features exactly three references", () => {
    expect(featuredStarterReferences()).toHaveLength(3);
    expect(moreStarterReferences()).toHaveLength(STARTER_REFERENCES.length - 3);
    expect(featuredStarterReferences().every((item) => item.featured)).toBe(true);
    expect(moreStarterReferences().every((item) => !item.featured)).toBe(true);
  });

  it("partitions the catalog with no overlap", () => {
    const ids = [
      ...featuredStarterReferences().map((r) => r.id),
      ...moreStarterReferences().map((r) => r.id),
    ];
    expect(new Set(ids).size).toBe(STARTER_REFERENCES.length);
  });

  it("attributes every reference to the committed snapshot and published source", () => {
    const bySlug = new Map(snapshot.items.map((item) => [item.slug, item]));

    for (const reference of STARTER_REFERENCES) {
      const snapshotItem = bySlug.get(reference.slug);
      expect(snapshotItem).toBeDefined();
      expect(reference.title).toBe(snapshotItem?.title);
      expect(reference.tagline.length).toBeGreaterThan(0);
      expect(reference.source.url).toBe(snapshot.source_url);
      expect(reference.source.label).toBe("YC Requests for Startups");
      expect(reference.source.batch).toBe(snapshot.batch);
      expect(reference.source.author).toBe(snapshotItem?.author);
      expect(reference.id.startsWith("REF-")).toBe(true);
    }
  });

  it("pre-fills every turn within the stored answer cap", () => {
    for (const reference of STARTER_REFERENCES) {
      expect(hasIntroAnswers(reference.introAnswers)).toBe(true);
      for (const value of Object.values(reference.introAnswers)) {
        expect(value).toBeTruthy();
        expect(value!.length).toBeLessThanOrEqual(MAX_VALUE_LENGTH);
      }
      expect(Object.keys(reference.introAnswers).sort()).toEqual([
        "customer",
        "evidence",
        "friction",
        "role",
        "win",
      ]);
    }
  });

  it("resolves a reference by id and returns null for unknown or empty ids", () => {
    const first = STARTER_REFERENCES[0];
    expect(starterReferenceById(first.id)?.title).toBe(first.title);
    expect(starterReferenceById("REF-nope")).toBeNull();
    expect(starterReferenceById(null)).toBeNull();
    expect(starterReferenceById(undefined)).toBeNull();
  });
});
