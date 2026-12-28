/// <reference types="node" />
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  MIN_MEANINGFUL_N,
  confidenceClass,
  confidenceLadder,
  confidenceWeightedInputs,
  crossedThreshold,
  existingSolutionLabel,
  formatBand,
  formatBandProvenance,
  confidencePill,
  formatMemberMean,
  formatOpportunityScore,
  formatSample,
  hasScore,
  isOnlyWorkaround,
  isUnderserved,
  isUnderservedPoint,
  nAdvisory,
  opportunityPill,
  opportunityScore,
  scoreConfidence,
  scoreMismatch,
  scoredAverage,
  segmentBasisLine,
  summarizeMemberScores,
  underservedBoundaryImportance,
  UNDERSERVED_THRESHOLD,
  UNSCORED_LABEL,
  type ScoreConfidence,
  type ScoreConfidenceLevel,
} from "./odi";

// The fixture is the contract between the Python service and the TypeScript
// client. It lives in `packages/core/tests/fixtures/opportunity-score.json` and
// is read by both languages; neither side may re-derive its expected values.
const FIXTURE_PATH = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../packages/core/tests/fixtures/opportunity-score.json",
);

function loadScoreFixture() {
  return JSON.parse(readFileSync(FIXTURE_PATH, "utf8")) as {
    formula: string;
    cases: Array<{
      id: string;
      importance: number | null;
      satisfaction: number | null;
      score: number | null;
    }>;
  };
}

describe("the shared scoring fixture", () => {
  it("is valid JSON with the documented formula and no comments", () => {
    const fixture = loadScoreFixture();
    expect(fixture.formula).toBe("importance + max(importance - satisfaction, 0)");
    expect(Array.isArray(fixture.cases)).toBe(true);
    expect(fixture.cases.length).toBeGreaterThan(0);
    // A comment would make the file invalid JSON, so parsing it is the check.
    expect(() => JSON.parse(readFileSync(FIXTURE_PATH, "utf8"))).not.toThrow();
  });

  it("covers importance 0-20, satisfaction above, equal and below, plus a null pair", () => {
    const fixture = loadScoreFixture();
    const importances = fixture.cases
      .map((c) => c.importance)
      .filter((v): v is number => v !== null);
    expect(Math.min(...importances)).toBe(0);
    expect(Math.max(...importances)).toBe(20);
    expect(fixture.cases.some((c) => c.importance === null && c.satisfaction === null)).toBe(true);
    expect(fixture.cases.some((c) => c.importance! > c.satisfaction!)).toBe(true);
    expect(fixture.cases.some((c) => c.importance! < c.satisfaction!)).toBe(true);
    expect(fixture.cases.some((c) => c.importance! === c.satisfaction!)).toBe(true);
  });

  it("agrees with the shared function on every scored case", () => {
    const fixture = loadScoreFixture();
    for (const c of fixture.cases) {
      if (c.importance === null || c.satisfaction === null) {
        expect(c.score).toBeNull();
        continue;
      }
      expect(opportunityScore(c.importance, c.satisfaction)).toBeCloseTo(c.score ?? 0, 5);
    }
  });

  it("fails when the fixture's expected value drifts from the function", () => {
    // The fixture is the contract: editing a case's `score` must break this
    // assertion, so the two sides cannot drift apart while each keeps passing.
    const fixture = loadScoreFixture();
    const drifted = {
      ...fixture,
      cases: fixture.cases.map((c) =>
        c.importance !== null && c.satisfaction !== null && c.score !== null
          ? { ...c, score: c.score + 1 }
          : c,
      ),
    };
    expect(() => {
      for (const c of drifted.cases) {
        if (c.importance === null || c.satisfaction === null || c.score === null) continue;
        expect(opportunityScore(c.importance, c.satisfaction)).toBeCloseTo(c.score, 5);
      }
    }).toThrow();
  });
});
interface OpportunityScoreRow {
  importance: number;
  satisfaction: number;
  score: number;
  underserved: boolean;
}

// Vitest runs with the studio package as its working directory.
const SHARED_FIXTURE = join(
  process.cwd(),
  "../../packages/core/tests/fixtures/opportunity_scores.json",
);
const SHARED_ROWS = JSON.parse(readFileSync(SHARED_FIXTURE, "utf8")) as OpportunityScoreRow[];

describe("opportunityScore", () => {
  it("computes importance + max(importance - satisfaction, 0)", () => {
    expect(opportunityScore(9.2, 3.1)).toBeCloseTo(15.3, 5);
  });

  it("never subtracts when satisfaction exceeds importance", () => {
    expect(opportunityScore(4, 9)).toBeCloseTo(4, 5);
    expect(opportunityScore(8, 8)).toBeCloseTo(8, 5);
  });
});

describe("scoreMismatch", () => {
  it("flags a stored score that no longer matches its inputs", () => {
    // 8.6 / 4.9 produce 12.3, not the 14.0 the record holds.
    expect(scoreMismatch(14, 8.6, 4.9)).toBe(true);
  });

  it("tolerates a rounding difference within a twentieth", () => {
    // 8.6 / 4.9 produce 12.3; four hundredths away is a rounding difference.
    expect(scoreMismatch(12.34, 8.6, 4.9)).toBe(false);
    // A tenth away is a real disagreement.
    expect(scoreMismatch(12.4, 8.6, 4.9)).toBe(true);
  });

  it("agrees at half a twentieth and disagrees just beyond it", () => {
    // 5 / 5 produce 5 exactly, so there is no floating-point noise in the
    // recomputed score. Half a twentieth (0.05) is still a rounding difference;
    // anything past it is a real disagreement.
    expect(scoreMismatch(5.05, 5, 5)).toBe(false);
    expect(scoreMismatch(5.049, 5, 5)).toBe(false);
    expect(scoreMismatch(5.051, 5, 5)).toBe(true);
  });

  it("never mismatches an unscored outcome", () => {
    expect(scoreMismatch(null, 8.6, 4.9)).toBe(false);
    expect(scoreMismatch(undefined, 8.6, 4.9)).toBe(false);
  });
});

describe("opportunityScore against packages/core's fixture", () => {
  it("explains every committed row the same way Python does", () => {
    expect(SHARED_ROWS).toHaveLength(5);
    for (const row of SHARED_ROWS) {
      const score = opportunityScore(row.importance, row.satisfaction);
      expect(score, `${row.importance}/${row.satisfaction}`).toBeCloseTo(row.score, 5);
      expect(isUnderserved(score), `${row.importance}/${row.satisfaction}`).toBe(row.underserved);
    }
  });
});

describe("isUnderserved", () => {
  it("is true only when the score is strictly greater than 10", () => {
    expect(isUnderserved(15.3)).toBe(true);
    expect(isUnderserved(10)).toBe(false);
    expect(isUnderserved(9.9)).toBe(false);
  });

  it("treats nullish scores as served", () => {
    expect(isUnderserved(null)).toBe(false);
    expect(isUnderserved(undefined)).toBe(false);
  });

  it("sits on the exported constant, not on a literal at the call site", () => {
    expect(UNDERSERVED_THRESHOLD).toBe(10);
    expect(isUnderserved(UNDERSERVED_THRESHOLD)).toBe(false);
    expect(isUnderserved(UNDERSERVED_THRESHOLD + 0.1)).toBe(true);
  });
});

describe("crossedThreshold", () => {
  it("is true when a save moves a stored score from not-underserved to above 10", () => {
    expect(crossedThreshold(10, 10.8)).toBe(true);
    expect(crossedThreshold(9, 11)).toBe(true);
    expect(crossedThreshold(null, 12)).toBe(true);
    expect(crossedThreshold(undefined, 15.3)).toBe(true);
    expect(crossedThreshold(8.9, 10.1)).toBe(true);
  });

  it("is false when nothing crosses: at, above, or below the line", () => {
    expect(crossedThreshold(10, 10)).toBe(false);
    expect(crossedThreshold(9, 10)).toBe(false); // exactly 10 is not underserved
    expect(crossedThreshold(12, 15)).toBe(false); // already underserved before
    expect(crossedThreshold(15, 9)).toBe(false); // a downward move is not a crossing
    expect(crossedThreshold(null, null)).toBe(false);
    expect(crossedThreshold(8, 8)).toBe(false);
    expect(crossedThreshold(undefined, undefined)).toBe(false);
  });
});

describe("hasScore", () => {
  it("is true only for a finite number", () => {
    expect(hasScore(12.5)).toBe(true);
    expect(hasScore(0)).toBe(true); // a real score of zero is scored
    expect(hasScore(null)).toBe(false);
    expect(hasScore(undefined)).toBe(false);
    expect(hasScore(NaN)).toBe(false);
    expect(hasScore(Infinity)).toBe(false);
    expect(hasScore("12.5")).toBe(false);
  });
});

describe("formatOpportunityScore (regression: crash when opp is None)", () => {
  it("renders the shared label for nullish scores", () => {
    expect(formatOpportunityScore(null)).toBe(UNSCORED_LABEL);
    expect(formatOpportunityScore(undefined)).toBe(UNSCORED_LABEL);
  });

  it("formats real scores to one decimal", () => {
    expect(formatOpportunityScore(15.3)).toBe("15.3");
    expect(formatOpportunityScore(8)).toBe("8.0");
  });
});

describe("opportunityPill", () => {
  it("marks underserved outcomes with the amber badge", () => {
    expect(opportunityPill(15.3)).toEqual({
      label: "🔥 Underserved (Opp: 15.3)",
      variant: "amber",
    });
  });

  it("marks served outcomes green", () => {
    expect(opportunityPill(8)).toEqual({
      label: "✓ Served (Opp: 8.0)",
      variant: "green",
    });
  });

  // A missing score is not a verdict. The pill must not read "Served", and it
  // must not print "N/A" inside a sentence that claims something about the outcome.
  it("returns a neutral Not scored descriptor for a missing score", () => {
    expect(opportunityPill(null)).toEqual({ label: UNSCORED_LABEL, variant: "blue" });
    expect(opportunityPill(undefined)).toEqual({ label: UNSCORED_LABEL, variant: "blue" });
    expect(opportunityPill(null).label).not.toContain("Served");
    expect(opportunityPill(null).label).not.toContain("N/A");
  });
});

describe("the underserved boundary", () => {
  it("solves 2·importance − satisfaction = 10 for importance", () => {
    expect(underservedBoundaryImportance(0)).toBe(5);
    expect(underservedBoundaryImportance(4.9)).toBeCloseTo(7.45, 5);
    expect(underservedBoundaryImportance(10)).toBe(10);
  });

  it("agrees with isUnderserved at and around the boundary", () => {
    // At satisfaction 8 the boundary importance is (10 + 8) / 2 = 9, and the
    // values are exactly representable so the two rules cannot diverge on
    // floating-point noise rather than on the boundary itself.
    const cases: Array<[number, number, boolean]> = [
      [4, 8, false], // score 4 -> served
      [9, 8, false], // score 10 -> on the line, not underserved
      [9.5, 8, true], // score 11 -> underserved
      [5.5, 0, true], // score 11 -> underserved
    ];
    for (const [importance, satisfaction, expected] of cases) {
      expect(isUnderservedPoint(importance, satisfaction)).toBe(expected);
      expect(isUnderserved(opportunityScore(importance, satisfaction))).toBe(expected);
    }
  });
});

describe("formatSample", () => {
  it("reads as est. when the counts are unknown", () => {
    expect(formatSample({})).toBe("est.");
    expect(formatSample({ score_method: "estimate" })).toBe("est.");
  });

  it("never fabricates an n for an estimate with no counts", () => {
    expect(formatSample({ score_method: "estimate", importance_n: null, satisfaction_n: null })).toBe(
      "est.",
    );
  });

  it("shows one shared n and the method when the counts agree", () => {
    expect(formatSample({ score_method: "survey", importance_n: 40, satisfaction_n: 40 })).toBe(
      "n=40 (survey)",
    );
  });

  it("shows both counts when the dimensions differ", () => {
    expect(formatSample({ score_method: "survey", importance_n: 40, satisfaction_n: 12 })).toBe(
      "n=40/12 (survey)",
    );
  });

  it("marks a missing dimension with ? rather than inventing a count", () => {
    expect(formatSample({ score_method: "import", importance_n: 40, satisfaction_n: null })).toBe(
      "n=40/? (import)",
    );
  });

  it("falls back to est. when the method is absent but no counts exist", () => {
    expect(formatSample({ importance_n: null, satisfaction_n: null })).toBe("est.");
  });
});

describe("formatBand", () => {
  it("reads an estimate as no band, never a tight one", () => {
    expect(formatBand({ score_method: "estimate" })).toBe("no band");
  });

  it("renders a survey band as a range", () => {
    expect(
      formatBand({ score_method: "survey", opportunity_low: 8.5, opportunity_high: 10.5 }),
    ).toBe("8.5–10.5");
  });

  it("marks a zero-width survey band so it is not read as certainty", () => {
    expect(
      formatBand({ score_method: "survey", opportunity_low: 10, opportunity_high: 10 }),
    ).toBe("±0 (n=1)");
  });

  it("reads a missing band as no band", () => {
    expect(formatBand({ score_method: "survey" })).toBe("no band");
  });
});

describe("confidenceClass", () => {
  it("calls a large survey measured", () => {
    expect(confidenceClass({ score_method: "survey", importance_n: 40, satisfaction_n: 40 })).toBe(
      "measured",
    );
  });

  it("calls a small survey thin", () => {
    expect(confidenceClass({ score_method: "survey", importance_n: 3, satisfaction_n: 3 })).toBe(
      "thin",
    );
  });

  it("never treats a method label alone as evidence", () => {
    expect(confidenceClass({ score_method: "survey" })).toBe("none");
  });

  it("lets the weakest dimension bound the class", () => {
    expect(confidenceClass({ score_method: "survey", importance_n: 40, satisfaction_n: 2 })).toBe(
      "thin",
    );
  });

  it("calls a pair with one unknown count none whichever side is missing", () => {
    expect(confidenceClass({ score_method: "survey", importance_n: 40 })).toBe("none");
    expect(confidenceClass({ score_method: "survey", satisfaction_n: 40 })).toBe("none");
    expect(confidenceClass({ score_method: "survey", importance_n: 2 })).toBe("none");
  });
});

describe("formatBandProvenance", () => {
  it("says plainly when a score carries no band", () => {
    expect(formatBandProvenance(null)).toBe("no band");
    expect(formatBandProvenance({ outcome_id: "O-1", band: null })).toBe("no band");
  });

  it("names the sample, confidence and seed behind a stored band", () => {
    expect(
      formatBandProvenance({
        outcome_id: "O-1",
        band: {
          low: 14,
          high: 18,
          n: 40,
          confidence_level: 0.95,
          seed: 7,
          method: "survey",
          computed_at: "2026-01-01T00:00:00+00:00",
          stale: false,
        },
      }),
    ).toBe("n=40 · 95% · seed 7");
  });

  it("marks a stale band and an unrecorded seed rather than faking either", () => {
    expect(
      formatBandProvenance({
        outcome_id: "O-1",
        band: {
          low: 14,
          high: 18,
          n: 40,
          confidence_level: 0.95,
          seed: null,
          method: "survey",
          computed_at: "2026-01-01T00:00:00+00:00",
          stale: true,
        },
      }),
    ).toBe("n=40 · 95% · seed unrecorded · stale");
  });
});

describe("nAdvisory (M2-14)", () => {
  it("uses the documented threshold of 20", () => {
    expect(MIN_MEANINGFUL_N).toBe(20);
  });

  it("advises a four-response sample and names the number and threshold", () => {
    const advisory = nAdvisory({
      score_method: "survey",
      importance_n: 4,
      satisfaction_n: 4,
      opportunity_score: 12,
    });
    expect(advisory).not.toBeNull();
    expect(advisory?.n).toBe(4);
    expect(advisory?.threshold).toBe(20);
    expect(advisory?.dimension).toBe("both");
    expect(advisory?.message).toContain("4");
    expect(advisory?.message).toContain("20");
    expect(advisory?.message).toContain("below the advisory threshold");
  });

  it("does not advise a sample at or above the threshold", () => {
    expect(
      nAdvisory({ score_method: "survey", importance_n: 25, satisfaction_n: 25, opportunity_score: 12 }),
    ).toBeNull();
  });

  it("pins the boundary strictly below twenty", () => {
    expect(
      nAdvisory({ score_method: "survey", importance_n: 19, satisfaction_n: 19, opportunity_score: 12 }),
    ).not.toBeNull();
    expect(
      nAdvisory({ score_method: "survey", importance_n: 20, satisfaction_n: 20, opportunity_score: 12 }),
    ).toBeNull();
  });

  it("names the smaller dimension when the two differ", () => {
    const advisory = nAdvisory({
      score_method: "survey",
      importance_n: 40,
      satisfaction_n: 12,
      opportunity_score: 12,
    });
    expect(advisory?.n).toBe(12);
    expect(advisory?.dimension).toBe("satisfaction");
  });

  it("never advises an estimate or an unknown count at a fabricated zero", () => {
    expect(
      nAdvisory({ score_method: "estimate", opportunity_score: 12 }),
    ).toBeNull();
    expect(
      nAdvisory({ score_method: "survey", importance_n: null, satisfaction_n: null, opportunity_score: 12 }),
    ).toBeNull();
  });

  it("never advises an unscored outcome", () => {
    expect(
      nAdvisory({ score_method: "survey", importance_n: 3, satisfaction_n: 3, opportunity_score: null }),
    ).toBeNull();
  });
});

describe("isOnlyWorkaround", () => {
  const link = (kind: string) => ({
    outcome_id: "O-1",
    alternative: { id: "A-1", job_id: "JOB-1", name: "Thing", kind },
    link: { outcome_id: "O-1", alternative_id: "A-1", adequacy: 5, usage_n: null, note: null },
  });

  it("is true when the only recorded solution is a workaround", () => {
    expect(isOnlyWorkaround([link("workaround")] as never)).toBe(true);
  });

  it("is false when a non-workaround solution is also recorded", () => {
    expect(isOnlyWorkaround([link("workaround"), link("product")] as never)).toBe(false);
  });

  it("is false for a nothing row", () => {
    expect(isOnlyWorkaround([link("nothing")] as never)).toBe(false);
  });

  it("is false for an un-inventoried outcome", () => {
    expect(isOnlyWorkaround([])).toBe(false);
  });
});

describe("existingSolutionLabel", () => {
  it("words the two no states differently and records a solution only for yes", () => {
    const yes = existingSolutionLabel("yes");
    const nothing = existingSolutionLabel("no_linked_nothing");
    const unknown = existingSolutionLabel("no_link_at_all");

    expect(new Set([yes, nothing, unknown]).size).toBe(3);
    expect(unknown).toContain("not yet inventoried");

  });
});

describe("summarizeMemberScores", () => {
  it("averages only the members that carry a stored score", () => {
    const summary = summarizeMemberScores([16, 12, null]);
    expect(summary.mean).toBeCloseTo(14, 5);
    expect(summary.scored).toBe(2);
    expect(summary.unscored).toBe(1);
  });

  it("reports no mean rather than a zero when nothing is scored", () => {
    const summary = summarizeMemberScores([null, undefined]);
    expect(summary.mean).toBeNull();
    expect(summary.scored).toBe(0);
    expect(summary.unscored).toBe(2);
  });

  it("treats a missing score as missing, never as zero", () => {
    // A mean that counted the missing score as 0 would read 6.0, not 12.0.
    expect(summarizeMemberScores([12, null]).mean).toBeCloseTo(12, 5);
  });
});

describe("scoredAverage", () => {
  function outcome(score: number | null | undefined) {
    return { id: "O-1", opportunity_score: score } as never;
  }

  it("averages the stored scores only, never counting a missing score as zero", () => {
    const summary = scoredAverage([outcome(12), outcome(null)]);
    expect(summary.mean).toBeCloseTo(12, 5);
    expect(summary.scored).toBe(1);
    expect(summary.unscored).toBe(1);
  });

  it("reports no mean at all when nothing is scored", () => {
    const summary = scoredAverage([outcome(null), outcome(undefined)]);
    expect(summary.mean).toBeNull();
    expect(summary.scored).toBe(0);
    expect(summary.unscored).toBe(2);
  });

  it("averages the stored values, not the pre-rounded ones", () => {
    expect(scoredAverage([outcome(11.44), outcome(11.44)]).mean).toBeCloseTo(11.44, 5);
  });

  it("has no mean for an empty board rather than a zero", () => {
    const summary = scoredAverage([]);
    expect(summary.mean).toBeNull();
    expect(summary.scored).toBe(0);
    expect(summary.unscored).toBe(0);
  });
});

describe("formatMemberMean", () => {
  it("names the mean, the scored count, and the unscored count", () => {
    expect(formatMemberMean(summarizeMemberScores([12, null]))).toBe(
      "Mean opportunity 12.0 across 1 scored · 1 not scored",
    );
  });

  it("omits the unscored clause when every member is scored", () => {
    expect(formatMemberMean(summarizeMemberScores([12, 16]))).toBe(
      "Mean opportunity 14.0 across 2 scored",
    );
  });

  it("renders Not scored instead of a fake zero, NaN, or dash", () => {
    expect(formatMemberMean(summarizeMemberScores([null, undefined]))).toBe(UNSCORED_LABEL);
  });
});

describe("segmentBasisLine", () => {
  it("calls an inferred group a candidate, not a researched market", () => {
    expect(segmentBasisLine("job_step_inference", true)).toBe(
      "Candidate segment — grouped by the job it serves, not by researched people.",
    );
  });

  it("never calls a supplied group researched before its outcomes are evidenced", () => {
    // A `people` string the user typed is not evidence; the old line claimed it
    // came from their evidence, which the store cannot know.
    expect(segmentBasisLine("job_step_inference", false)).toBe(
      "Candidate segment — the people are named by you, but not every outcome is backed by evidence yet.",
    );
  });

  it("reads an absent basis as the candidate default", () => {
    expect(segmentBasisLine(undefined, true)).toMatch(/^Candidate segment/);
  });

  it("says supported by evidence only for the researched basis", () => {
    expect(segmentBasisLine("research_evidence", false)).toBe(
      "Supported by evidence: every outcome in this group has a stored evidence record.",
    );
  });
});

describe("scoreConfidence", () => {
  const base = {
    id: "O-101",
    statement: "Minimize the time to sync secrets when a deployment starts.",
    importance: 9,
    satisfaction: 2,
    opportunity_score: 16,
  };

  const quote = (id: string, source_name?: string) => ({
    id,
    outcome_id: "O-101",
    content: `A customer quote ${id}`,
    source_name,
  });

  it("reads a fully answered, verified check as verified", () => {
    const outcome = {
      ...base,
      claim_check: {
        asked: ["How often?", "What today?"],
        answers: ["Every week.", "A script."],
        skips: [],
        verified: true,
      },
    };
    const result = scoreConfidence(outcome, [quote("E-1", "Linear")]);

    expect(result.level).toBe("verified");
    expect(result.label).toBe("Verified");
    expect(result.basis).toContain("2 of 2 answered");
    expect(result.quotes).toBe(1);
    expect(result.sources).toEqual(["Linear"]);
  });

  it("reads a verified check with a skipped question as partly verified", () => {
    const outcome = {
      ...base,
      claim_check: {
        asked: ["How often?", "What today?", "What does it cost?"],
        answers: ["Every week.", "A script."],
        skips: [{ question: "What does it cost?", reason: "never measured" }],
        verified: true,
      },
    };
    const result = scoreConfidence(outcome, []);

    expect(result.level).toBe("partial");
    expect(result.label).toBe("Partly verified");
    expect(result.basis).toContain("2 of 3 answered");
    expect(result.basis).toContain("1 skipped");
  });

  it("reads a score with no check as a hypothesis, never a midpoint", () => {
    const result = scoreConfidence(base, []);

    expect(result.level).toBe("hypothesis");
    expect(result.label).toBe("Hypothesis");
    expect(result.basis).toBe("nothing backs this yet");
    expect(result.quotes).toBe(0);
    expect(result.sources).toEqual([]);
  });

  it("reads a check with no answers as a hypothesis", () => {
    const outcome = {
      ...base,
      claim_check: { asked: ["How often?"], answers: [], skips: [], verified: false },
    };
    const result = scoreConfidence(outcome, []);

    expect(result.level).toBe("hypothesis");
    expect(result.basis).toContain("0 of 1 answered");
    expect(result.basis).toContain("no quotes linked");
  });

  it("counts quotes even when the check itself is unverified", () => {
    const outcome = {
      ...base,
      claim_check: { asked: ["How often?"], answers: [], skips: [], verified: false },
    };
    const result = scoreConfidence(outcome, [quote("E-1", "Zendesk"), quote("E-2", "Zendesk")]);

    expect(result.level).toBe("hypothesis");
    expect(result.quotes).toBe(2);
    // A repeated source counts once.
    expect(result.sources).toEqual(["Zendesk"]);
    expect(result.basis).toContain("2 quotes from Zendesk");
  });

  it("names several distinct sources, ignoring blanks", () => {
    const outcome = {
      ...base,
      claim_check: {
        asked: ["How often?"],
        answers: ["Every week."],
        skips: [],
        verified: true,
      },
    };
    const result = scoreConfidence(outcome, [
      quote("E-1", "Linear"),
      quote("E-2", "Zendesk"),
      quote("E-3", "  "),
      quote("E-4"),
    ]);

    expect(result.level).toBe("verified");
    expect(result.quotes).toBe(4);
    expect(result.sources).toEqual(["Linear", "Zendesk"]);
    expect(result.basis).toContain("4 quotes from Linear, Zendesk");
  });

  it("says quotes were captured by hand when none names a source", () => {
    const outcome = {
      ...base,
      claim_check: {
        asked: ["How often?"],
        answers: ["Every week."],
        skips: [],
        verified: true,
      },
    };
    const result = scoreConfidence(outcome, [quote("E-1")]);

    expect(result.basis).toContain("1 quote captured by hand");
  });
});

describe("confidencePill", () => {
  it("reads verified as settled, partial as caution, and hypothesis as neutral", () => {
    expect(
      confidencePill({
        level: "verified",
        label: "Verified",
        basis: "",
        quotes: 0,
        sources: [],
        asked: 3,
        answered: 3,
        skipped: 0,
      }).variant,
    ).toBe("green");
    expect(
      confidencePill({
        level: "partial",
        label: "Partly verified",
        basis: "",
        quotes: 0,
        sources: [],
        asked: 3,
        answered: 2,
        skipped: 0,
      }).variant,
    ).toBe("amber");
    expect(
      confidencePill({
        level: "hypothesis",
        label: "Hypothesis",
        basis: "",
        quotes: 0,
        sources: [],
        asked: 0,
        answered: 0,
        skipped: 0,
      }).variant,
    ).toBe("blue");
  });
});

describe("confidenceLadder", () => {
  const ladderConfidence = (
    level: ScoreConfidenceLevel,
    asked: number,
    answered: number,
    skipped: number,
  ): ScoreConfidence => ({
    level,
    label:
      level === "verified" ? "Verified" : level === "partial" ? "Partly verified" : "Hypothesis",
    basis: "",
    quotes: 0,
    sources: [],
    asked,
    answered,
    skipped,
  });

  it("fills all three rungs for a verified score and offers no next step", () => {
    expect(confidenceLadder(ladderConfidence("verified", 3, 3, 0))).toEqual({
      steps: 3,
      filled: 3,
      nextStep: null,
    });
  });

  it("fills two rungs for a partial score and names the real counts and skips", () => {
    expect(confidenceLadder(ladderConfidence("partial", 3, 1, 1))).toEqual({
      steps: 3,
      filled: 2,
      nextStep:
        "1 of 3 answered · 1 skipped. Answer the rest and verify to reach Verified.",
    });
  });

  it("omits the skipped clause when no question was skipped", () => {
    expect(confidenceLadder(ladderConfidence("partial", 3, 2, 0)).nextStep).toBe(
      "2 of 3 answered. Answer the rest and verify to reach Verified.",
    );
  });

  it("fills one rung for a hypothesis when no answers are recorded", () => {
    expect(confidenceLadder(ladderConfidence("hypothesis", 0, 0, 0))).toEqual({
      steps: 3,
      filled: 1,
      nextStep: "No customer answers are recorded yet — this score is a hypothesis.",
    });
  });
});

describe("PR outcome score honesty", () => {
  it("flags a stored score that no longer matches its inputs", () => {
    // 8.6 / 4.9 produce 12.3, not the 14.0 the record holds.
    expect(scoreMismatch(14, 8.6, 4.9)).toBe(true);
  });
  it("tolerates a rounding difference within a twentieth", () => {
    // 8.6 / 4.9 produce 12.3; four hundredths away is a rounding difference.
    expect(scoreMismatch(12.34, 8.6, 4.9)).toBe(false);
    // A tenth away is a real disagreement.
    expect(scoreMismatch(12.4, 8.6, 4.9)).toBe(true);
  });
  it("agrees at half a twentieth and disagrees just beyond it", () => {
    // 5 / 5 produce 5 exactly, so there is no floating-point noise in the
    // recomputed score. Half a twentieth (0.05) is still a rounding difference;
    // anything past it is a real disagreement.
    expect(scoreMismatch(5.05, 5, 5)).toBe(false);
    expect(scoreMismatch(5.049, 5, 5)).toBe(false);
    expect(scoreMismatch(5.051, 5, 5)).toBe(true);
  });
  it("never mismatches an unscored outcome", () => {
    expect(scoreMismatch(null, 8.6, 4.9)).toBe(false);
    expect(scoreMismatch(undefined, 8.6, 4.9)).toBe(false);
  });
  it("renders the shared label for nullish scores", () => {
    expect(formatOpportunityScore(null)).toBe(UNSCORED_LABEL);
    expect(formatOpportunityScore(undefined)).toBe(UNSCORED_LABEL);
  });
});

describe("confidenceWeightedInputs", () => {
  it("keeps verified inputs whole and halves claimed, nullish, or unknown inputs", () => {
    expect(confidenceWeightedInputs(8, 4, "verified")).toEqual({ importance: 8, satisfaction: 4 });
    expect(confidenceWeightedInputs(8, 4, "claimed")).toEqual({ importance: 4, satisfaction: 2 });
    expect(confidenceWeightedInputs(8, 4, null)).toEqual({ importance: 4, satisfaction: 2 });
    expect(confidenceWeightedInputs(8, 4, undefined)).toEqual({ importance: 4, satisfaction: 2 });
    expect(confidenceWeightedInputs(8, 4, "rumor")).toEqual({ importance: 4, satisfaction: 2 });
  });

  it("clamps weighted inputs at OUTCOME_INPUT_MIN", () => {
    expect(confidenceWeightedInputs(1, 1, "claimed")).toEqual({ importance: 1, satisfaction: 1 });
  });

  it("ignores inherited Object.prototype keys and falls back to claimed", () => {
    expect(confidenceWeightedInputs(8, 4, "constructor")).toEqual({ importance: 4, satisfaction: 2 });
    expect(confidenceWeightedInputs(8, 4, "toString")).toEqual({ importance: 4, satisfaction: 2 });
  });
});

describe("explainOpportunityScore mirrors the core algebra (#499)", () => {
  it("explains the underserved regime with the core's keys", async () => {
    const { explainOpportunityScore } = await import("./odi");
    const explained = explainOpportunityScore(8.6, 4.9);
    expect(explained.gap).toBeCloseTo(3.7, 4);
    expect(explained.score).toBeCloseTo(12.3, 4);
    expect(explained.threshold).toBe(10);
    expect(explained.underserved).toBe(true);
    expect(explained.min_score).toBe(1);
    expect(explained.max_score).toBe(19);
  });

  it("reports absent inputs instead of inventing zeros", async () => {
    const { explainOpportunityScore } = await import("./odi");
    const explained = explainOpportunityScore(null, 4.9);
    expect(explained.gap).toBeNull();
    expect(explained.score).toBeNull();
    expect(explained.underserved).toBe(false);
  });

  it("gives the served regime a zero gap and the importance as the score", async () => {
    const { explainOpportunityScore } = await import("./odi");
    const explained = explainOpportunityScore(8, 9);
    expect(explained.gap).toBe(0);
    expect(explained.score).toBe(8);
    expect(explained.underserved).toBe(false);
  });

  it("computes both threshold crossings", async () => {
    const { importanceForThreshold, satisfactionAtThreshold } = await import("./odi");
    expect(satisfactionAtThreshold(8.6)).toBeCloseTo(7.2, 4);
    expect(importanceForThreshold(4.9)).toBeCloseTo(7.45, 4);
  });

  it("puts the crossing at the threshold once satisfaction is above it", async () => {
    const { importanceForThreshold, opportunityScore } = await import("./odi");
    // Satisfaction 12 already serves the outcome: the score is the importance,
    // so it crosses 10 at importance 10 — not at the gap-regime midpoint 11.
    expect(importanceForThreshold(12)).toBe(10);
    expect(opportunityScore(9.9, 12)).toBeLessThanOrEqual(10);
    expect(opportunityScore(10.1, 12)).toBeGreaterThan(10);
  });

  it("classifies underserved from the unrounded score before rounding", async () => {
    const { explainOpportunityScore } = await import("./odi");
    // 2 * 7.50001 - 5 = 10.00002 -> rounds to 10 at 4dp, but unrounded is > 10.
    const explained = explainOpportunityScore(7.50001, 5);
    expect(explained.score).toBe(10);
    expect(explained.underserved).toBe(true);
  });
});
