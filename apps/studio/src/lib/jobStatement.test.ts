/// <reference types="node" />
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  JOB_NAME_MAX_LENGTH,
  JOB_NAME_MIN_LENGTH,
  JOB_STATEMENT_EXAMPLE,
  JOB_STATEMENT_FORMAT,
  toJobStatement,
} from "./jobStatement";

// The fixture is the contract between the Python service and the TypeScript
// client: both massage job input the same way, and neither re-derives the
// expected value. It lives beside the core tests and is read by both languages.
const FIXTURE_PATH = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../packages/core/tests/fixtures/job-statements.json",
);

interface JobStatementCase {
  id: string;
  input: string;
  expected: string;
}

function loadFixture(): {
  format: string;
  example: string;
  cases: JobStatementCase[];
} {
  return JSON.parse(readFileSync(FIXTURE_PATH, "utf8")) as {
    format: string;
    example: string;
    cases: JobStatementCase[];
  };
}

describe("the shared job statement fixture", () => {
  it("states the format both languages share", () => {
    const fixture = loadFixture();
    expect(fixture.format).toBe(JOB_STATEMENT_FORMAT);
    expect(fixture.example).toBe(JOB_STATEMENT_EXAMPLE);
    expect(JOB_NAME_MIN_LENGTH).toBe(3);
    expect(JOB_NAME_MAX_LENGTH).toBe(64);
  });

  it("massages every case into the expected job statement", () => {
    for (const testCase of loadFixture().cases) {
      expect(toJobStatement(testCase.input), testCase.id).toBe(testCase.expected);
    }
  });

  it("is idempotent: massaging a statement again changes nothing", () => {
    for (const testCase of loadFixture().cases) {
      expect(toJobStatement(testCase.expected), testCase.id).toBe(testCase.expected);
    }
  });

  it("keeps every massaged statement inside the stored job-name bound", () => {
    for (const testCase of loadFixture().cases) {
      expect(testCase.expected.length, testCase.id).toBeLessThanOrEqual(JOB_NAME_MAX_LENGTH);
      expect(testCase.expected, testCase.id).toMatch(/^[A-Za-z0-9 _-]*$/);
    }
  });
});

describe("toJobStatement", () => {
  it("leaves clean job names alone", () => {
    for (const name of [
      "Onboard customers",
      "Ship it",
      "Job",
      "My real job",
      "Okay expenses before reimbursement",
      "I am responsible for supplier invoices",
    ]) {
      expect(toJobStatement(name)).toBe(name);
    }
  });

  it("stays idempotent even when punctuation cleanup exposes framing", () => {
    for (const raw of [
      "Please, help me plan a trip",
      "'Help me' plan a trip",
      "(I'm trying to) plan a trip",
      "Okay, I need to reconcile invoices",
      "I'm trying to ...",
      "Please, help me!",
      "Help me to ...",
      "I want to go",
      "\ufeff'I'm trying to reconcile invoices'\ufeff",
    ]) {
      const once = toJobStatement(raw);
      expect(toJobStatement(once), raw).toBe(once);
    }
  });

  it("strips repeated framing prefixes in linear time", () => {
    const raw = `${"I want to ".repeat(2000)}reconcile invoices`;
    const started = performance.now();
    const result = toJobStatement(raw);
    const elapsedMs = performance.now() - started;

    expect(result).toBe("Reconcile invoices");
    expect(elapsedMs).toBeLessThan(200);
  });

  it("returns an empty string for blank input rather than a placeholder", () => {
    expect(toJobStatement("   ")).toBe("");
  });
});
