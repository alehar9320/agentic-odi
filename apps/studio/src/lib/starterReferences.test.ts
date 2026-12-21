import { describe, expect, it } from "vitest";

import {
  STARTER_REFERENCES,
  featuredStarterReferences,
  moreStarterReferences,
  starterReferenceById,
} from "./starterReferences";

describe("starter references", () => {
  it("keeps a curated catalog between three and seven items", () => {
    expect(STARTER_REFERENCES.length).toBeGreaterThanOrEqual(3);
    expect(STARTER_REFERENCES.length).toBeLessThanOrEqual(7);
  });

  it("features exactly three references", () => {
    expect(featuredStarterReferences()).toHaveLength(3);
    expect(moreStarterReferences()).toHaveLength(STARTER_REFERENCES.length - 3);
  });

  it("partitions the catalog with no overlap", () => {
    const ids = [
      ...featuredStarterReferences().map((r) => r.id),
      ...moreStarterReferences().map((r) => r.id),
    ];
    expect(new Set(ids).size).toBe(STARTER_REFERENCES.length);
  });

  it("attributes every reference to the published source", () => {
    for (const reference of STARTER_REFERENCES) {
      expect(reference.title.length).toBeGreaterThan(0);
      expect(reference.tagline.length).toBeGreaterThan(0);
      expect(reference.source.url).toBe("https://www.ycombinator.com/rfs");
      expect(reference.source.label).toBe("YC Requests for Startups");
      expect(reference.source.batch.length).toBeGreaterThan(0);
      expect(reference.source.author.length).toBeGreaterThan(0);
      expect(reference.id.startsWith("REF-")).toBe(true);
    }
  });

  it("resolves a reference by id and refuses an unknown one", () => {
    const first = STARTER_REFERENCES[0];
    expect(starterReferenceById(first.id)?.title).toBe(first.title);
    expect(starterReferenceById("REF-nope")).toBeNull();
    expect(starterReferenceById(null)).toBeNull();
    expect(starterReferenceById(undefined)).toBeNull();
  });
});
