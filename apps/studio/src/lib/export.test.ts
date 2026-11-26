import { describe, expect, it, vi } from "vitest";

import type { ChatMessage } from "../types";
import type { DecisionBrief } from "./brief";
import { catalogManifest } from "../ui/catalog";
import { parseUiSpec, type UiNode } from "../ui/protocol";
import {
  briefFilename,
  briefToMarkdown,
  conversationToMarkdown,
  downloadJson,
  exportFilename,
  messageFilename,
  messageToMarkdown,
  workspaceExportFilename,
} from "./export";

const exportedAt = new Date("2026-10-24T12:00:00Z");

function surfaceCard(): UiNode {
  const parsed = parseUiSpec(
    {
      type: "outcome-card",
      props: {
        id: "O-1",
        statement: "Minimize the time it takes to propagate secrets",
        importance: 9,
        satisfaction: 3,
      },
    },
    catalogManifest(),
  );
  if (!parsed.ok) {
    throw new Error(parsed.reason);
  }
  return parsed.node;
}

describe("conversationToMarkdown", () => {
  it("labels every speaker", () => {
    const messages: ChatMessage[] = [
      {
        id: "m-1",
        parentId: null,
        role: "user",
        content: "Show me the top outcomes.",
      },
      {
        id: "m-2",
        parentId: "m-1",
        role: "assistant",
        content: "Here they are.",
      },
      {
        id: "m-3",
        parentId: "m-2",
        role: "notice",
        content: "Local guidance only.",
      },
    ];

    const markdown = conversationToMarkdown(messages, exportedAt);

    expect(markdown).toContain("## User");
    expect(markdown).toContain("## Assistant");
    expect(markdown).toContain("## Notice");
    expect(markdown).toContain("Show me the top outcomes.");
    expect(markdown).toContain("Local guidance only.");
  });

  it("keeps an inline surface as a fenced JSON block", () => {
    const messages: ChatMessage[] = [
      {
        id: "m-1",
        parentId: null,
        role: "assistant",
        content: "",
        parts: [
          { kind: "text", text: "Here is the card." },
          { kind: "ui", id: "ui-1", node: surfaceCard() },
        ],
      },
    ];

    const markdown = conversationToMarkdown(messages, exportedAt);

    expect(markdown).toContain("```json");
    expect(markdown).toContain('"type": "outcome-card"');
    expect(markdown).toContain(
      "Minimize the time it takes to propagate secrets",
    );
  });

  it("uses the combined prose when a turn has no parts", () => {
    const messages: ChatMessage[] = [
      {
        id: "m-1",
        parentId: null,
        role: "assistant",
        content: "Plain **answer**.",
      },
    ];

    expect(conversationToMarkdown(messages, exportedAt)).toContain(
      "Plain **answer**.",
    );
  });

  it("keeps the prose of a claims part that sits beside a surface", () => {
    const messages: ChatMessage[] = [
      {
        id: "m-1",
        parentId: null,
        role: "assistant",
        content:
          "Secret rotation takes a week. [[ev:e1]] That is the bottleneck.",
        parts: [
          {
            kind: "claims",
            content:
              "Secret rotation takes a week. [[ev:e1]] That is the bottleneck.",
            claims: [
              {
                index: 0,
                text: "Secret rotation takes a week.",
                status: "cited",
                evidence: [
                  { id: "e1", name: "Call with Acme", source_name: "Gong" },
                ],
              },
            ],
          },
          { kind: "ui", id: "ui-1", node: surfaceCard() },
        ],
      },
    ];

    const markdown = conversationToMarkdown(messages, exportedAt);

    expect(markdown).toContain("Secret rotation takes a week.");
    expect(markdown).not.toContain("[[ev:e1]]");
    expect(markdown).toContain('"type": "outcome-card"');
    expect(markdown.indexOf("Secret rotation takes a week.")).toBeLessThan(
      markdown.indexOf("**Surface:"),
    );
  });

  it("labels every claim the way the transcript does", () => {
    const messages: ChatMessage[] = [
      {
        id: "m-1",
        parentId: null,
        role: "assistant",
        content: "",
        parts: [
          {
            kind: "claims",
            content: [
              "Rotation costs two engineer-days. [[ev:e1]]",
              "Nobody has measured the wait. [[hypothesis]]",
              "The team wants it fixed.",
            ].join(" "),
            claims: [
              {
                index: 0,
                text: "Rotation costs two engineer-days.",
                status: "cited",
                evidence: [
                  { id: "e1", name: "Call with Acme", source_name: "Gong" },
                ],
              },
              {
                index: 1,
                text: "Nobody has measured the wait.",
                status: "hypothesis",
                evidence: [],
              },
              {
                index: 2,
                text: "The team wants it fixed.",
                status: "uncited",
                evidence: [],
              },
            ],
          },
        ],
      },
    ];

    const markdown = conversationToMarkdown(messages, exportedAt);

    expect(markdown).toContain(
      "Rotation costs two engineer-days. (per Gong · Call with Acme, record e1)",
    );
    expect(markdown).toContain("Nobody has measured the wait. (Hypothesis)");
    expect(markdown).toContain("The team wants it fixed. (Uncited)");
    expect(markdown).not.toContain("[[ev:");
    expect(markdown).not.toContain("[[hypothesis]]");
  });

  it("names only the record fields the reply carries", () => {
    const messages: ChatMessage[] = [
      {
        id: "m-1",
        parentId: null,
        role: "assistant",
        content: "",
        parts: [
          {
            kind: "claims",
            content: [
              "One sentence is named by record only. [[ev:e2]]",
              "Another carries no name at all. [[ev:e3]]",
              "A third cites nothing. [[ev:e4]]",
            ].join(" "),
            claims: [
              {
                index: 0,
                text: "One sentence is named by record only.",
                status: "cited",
                evidence: [
                  { id: "e2", name: "Support ticket 812", source_name: "" },
                ],
              },
              {
                index: 1,
                text: "Another carries no name at all.",
                status: "cited",
                evidence: [{ id: "e3", name: "", source_name: "" }],
              },
              {
                index: 2,
                text: "A third cites nothing.",
                status: "cited",
                evidence: [],
              },
            ],
          },
        ],
      },
    ];

    const markdown = conversationToMarkdown(messages, exportedAt);

    expect(markdown).toContain(
      "One sentence is named by record only. (per Support ticket 812, record e2)",
    );
    expect(markdown).toContain(
      "Another carries no name at all. (per record e3)",
    );
    expect(markdown).toContain(
      "A third cites nothing. (cited, no record named)",
    );
  });

  it("keeps a marker inside a code fence literal", () => {
    const messages: ChatMessage[] = [
      {
        id: "m-1",
        parentId: null,
        role: "assistant",
        content: "",
        parts: [
          {
            kind: "claims",
            content: [
              "The marker looks like this:",
              "```",
              "[[ev:e1]]",
              "```",
              "and this sentence is cited. [[ev:e1]]",
            ].join("\n"),
            claims: [
              {
                index: 0,
                text: "and this sentence is cited.",
                status: "cited",
                evidence: [
                  { id: "e1", name: "Call with Acme", source_name: "Gong" },
                ],
              },
            ],
          },
        ],
      },
    ];

    const markdown = conversationToMarkdown(messages, exportedAt);

    expect(markdown).toContain("```\n[[ev:e1]]\n```");
    expect(markdown).toContain(
      "and this sentence is cited. (per Gong · Call with Acme, record e1)",
    );
  });

  it("prints a claim whose sentence is not in the prose", () => {
    const messages: ChatMessage[] = [
      {
        id: "m-1",
        parentId: null,
        role: "assistant",
        content: "",
        parts: [
          {
            kind: "claims",
            content: "The prose moved on without it.",
            claims: [
              {
                index: 0,
                text: "A sentence the validator kept separately.",
                status: "hypothesis",
                evidence: [],
              },
            ],
          },
        ],
      },
    ];

    const markdown = conversationToMarkdown(messages, exportedAt);

    expect(markdown).toContain("The prose moved on without it.");
    expect(markdown).toContain(
      "A sentence the validator kept separately. (Hypothesis)",
    );
  });

  it("says once what a citation labels when claims are exported", () => {
    const messages: ChatMessage[] = [
      {
        id: "m-1",
        parentId: null,
        role: "assistant",
        content: "",
        parts: [
          {
            kind: "claims",
            content: "Rotation costs two engineer-days. [[ev:e1]]",
            claims: [
              {
                index: 0,
                text: "Rotation costs two engineer-days.",
                status: "cited",
                evidence: [
                  { id: "e1", name: "Call with Acme", source_name: "Gong" },
                ],
              },
            ],
          },
        ],
      },
    ];

    const withClaims = conversationToMarkdown(messages, exportedAt);
    expect(withClaims).toContain("as it stood when the reply was written");

    const withoutClaims = conversationToMarkdown(
      [
        {
          id: "m-2",
          parentId: null,
          role: "assistant",
          content: "Plain answer.",
        },
      ],
      exportedAt,
    );
    expect(withoutClaims).not.toContain(
      "as it stood when the reply was written",
    );
  });

  it("hides claim markers in a plain text part", () => {
    const messages: ChatMessage[] = [
      {
        id: "m-1",
        parentId: null,
        role: "assistant",
        content: "",
        parts: [
          {
            kind: "text",
            text: "A streamed sentence [[ev:e1]] that never got validated.",
          },
        ],
      },
    ];

    const markdown = conversationToMarkdown(messages, exportedAt);

    expect(markdown).toContain(
      "A streamed sentence  that never got validated.",
    );
    expect(markdown).not.toContain("[[ev:e1]]");
  });

  it("exports a duplicated prose once when a turn carries both parts", () => {
    const prose = "Rotation costs two engineer-days. [[ev:e1]]";
    const messages: ChatMessage[] = [
      {
        id: "m-1",
        parentId: null,
        role: "assistant",
        content: prose,
        parts: [
          { kind: "text", text: prose },
          {
            kind: "claims",
            content: prose,
            claims: [
              {
                index: 0,
                text: "Rotation costs two engineer-days.",
                status: "cited",
                evidence: [
                  { id: "e1", name: "Call with Acme", source_name: "Gong" },
                ],
              },
            ],
          },
        ],
      },
    ];

    const markdown = conversationToMarkdown(messages, exportedAt);

    expect(markdown.match(/Rotation costs two engineer-days\./g)).toHaveLength(
      1,
    );
  });

  it("prints a near-miss sentence once, even when its label will not attach", () => {
    const messages: ChatMessage[] = [
      {
        id: "m-1",
        parentId: null,
        role: "assistant",
        content: "",
        parts: [
          {
            kind: "claims",
            // The list item lost its terminal punctuation, so the claim cannot be
            // matched to it. The sentence was still shown, so it was still exported.
            content: "- Ticket 812 backs it up [[ev:e2]]",
            claims: [
              {
                index: 0,
                text: "Ticket 812 backs it up.",
                status: "cited",
                evidence: [
                  { id: "e2", name: "Ticket 812", source_name: "Zendesk" },
                ],
              },
            ],
          },
        ],
      },
    ];

    const markdown = conversationToMarkdown(messages, exportedAt);

    expect(markdown.match(/Ticket 812 backs it up/g)).toHaveLength(1);
  });

  it("prints a claim that is a prefix of another printed sentence", () => {
    const messages: ChatMessage[] = [
      {
        id: "m-1",
        parentId: null,
        role: "assistant",
        content: "",
        parts: [
          {
            kind: "claims",
            content: "Rotation costs two engineer-days and a review. [[ev:e1]]",
            claims: [
              {
                index: 0,
                text: "Rotation costs two engineer-days and a review.",
                status: "cited",
                evidence: [
                  { id: "e1", name: "Call with Acme", source_name: "Gong" },
                ],
              },
              {
                index: 1,
                text: "Rotation costs",
                status: "uncited",
                evidence: [],
              },
            ],
          },
        ],
      },
    ];

    const markdown = conversationToMarkdown(messages, exportedAt);

    // Both the full sentence and the prefix claim should appear
    expect(markdown).toContain(
      "Rotation costs two engineer-days and a review. (per Gong · Call with Acme, record e1)",
    );
    expect(markdown).toContain("Rotation costs (Uncited)");
    expect(markdown.match(/Rotation costs/g)).toHaveLength(2);
  });

  it("does not reprint an uncited claim already printed without its full stop", () => {
    const messages: ChatMessage[] = [
      {
        id: "m-1",
        parentId: null,
        role: "assistant",
        content: "",
        parts: [
          {
            kind: "claims",
            content: "Rotation costs. We should act. [[ev:e1]]",
            claims: [
              {
                index: 0,
                text: "We should act.",
                status: "cited",
                evidence: [
                  { id: "e1", name: "Call with Acme", source_name: "Gong" },
                ],
              },
              {
                index: 1,
                text: "Rotation costs",
                status: "uncited",
                evidence: [],
              },
            ],
          },
        ],
      },
    ];

    const markdown = conversationToMarkdown(messages, exportedAt);

    // "Rotation costs. " renders as a plain segment that ends in a space, so a
    // trailing-punctuation match that ran before trimming left the full stop in
    // place and the claim was printed a second time.
    expect(markdown).not.toContain("Rotation costs (Uncited)");
    expect(markdown.match(/Rotation costs/g)).toHaveLength(1);
  });

  it("dates the export in the filename", () => {
    expect(exportFilename(exportedAt)).toBe(
      "agentic-odi-conversation-2026-10-24.md",
    );
  });

  it("names the workspace export by the day it was taken", () => {
    expect(workspaceExportFilename(exportedAt)).toBe(
      "agentic-odi-workspace-2026-10-24.json",
    );
  });

  it("hands the workspace JSON to the browser's save dialog", async () => {
    const anchor = document.createElement("a");
    const click = vi.spyOn(anchor, "click").mockImplementation(() => {});
    const createElement = vi
      .spyOn(document, "createElement")
      .mockReturnValue(anchor);
    const createObjectURL = vi.fn(() => "blob:workspace");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", { createObjectURL, revokeObjectURL });

    downloadJson('{"version":1}', "agentic-odi-workspace-2026-10-24.json");

    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(anchor.download).toBe("agentic-odi-workspace-2026-10-24.json");
    expect(click).toHaveBeenCalledTimes(1);
    // The shared download helper releases the blob one macrotask after the
    // click, so Firefox and Safari do not cancel the save.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:workspace");

    click.mockRestore();
    createElement.mockRestore();
    vi.unstubAllGlobals();
  });
  describe("briefToMarkdown", () => {
    const minimalBrief: DecisionBrief = {
      schema_version: 1,
      generated_at: "2026-10-24T12:00:00Z",
      product_name: "Test Product",
      vision: "Test vision",
      decision: null,
      opportunities: [],
      evidence: [],
      unlinked_evidence_count: 0,
      dissent: [],
      next_evidence: null,
      provenance: {
        kind: "live",
        source: "local",
        cached: false,
        sample: false,
        excluded_sample_rows: { outcomes: 0, evidence: 0 },
        counted_rows: { outcomes: 1, evidence: 2 },
        record_counts: null,
        canvas_generated_at: null,
      },
    };

    it("dates the brief in the reader's locale", () => {
      const markdown = briefToMarkdown(minimalBrief);

      // Should contain day number (24) and year (2026)
      expect(markdown).toMatch(/_Decision brief — .*24.*2026/);
      // Should not assert a specific month word order (locale-dependent)
      // The test passes in any locale if it contains the day and year
    });

    it("keeps ISO dates in filenames", () => {
      expect(briefFilename(new Date("2026-10-24T12:00:00Z"))).toBe(
        "agentic-odi-decision-brief-2026-10-24.md",
      );
    });
  });
});

function decisionBrief(generatedAt: string): DecisionBrief {
  return {
    schema_version: 1,
    generated_at: generatedAt,
    product_name: "Acme Platform",
    vision: null,
    decision: null,
    opportunities: [],
    evidence: [],
    unlinked_evidence_count: 0,
    dissent: [],
    next_evidence: null,
    provenance: {
      kind: "live",
      source: "mcp",
      cached: false,
      sample: false,
      excluded_sample_rows: { outcomes: 0, evidence: 0 },
      counted_rows: { outcomes: 0, evidence: 0 },
      record_counts: null,
      canvas_generated_at: null,
    },
  };
}

describe("brief document", () => {
  it("dates the brief in the reader's locale", () => {
    const markdown = briefToMarkdown(decisionBrief("2026-11-17T12:00:00Z"));
    const line = markdown
      .split("\n")
      .find((candidate) => candidate.startsWith("_Decision brief — "));

    expect(line).toBeDefined();
    // Computed with the same reader locale the brief uses, so the assertion holds
    // in any locale while still failing if the format locks to a fixed one.
    const expected = new Intl.DateTimeFormat(undefined, {
      day: "numeric",
      month: "long",
      year: "numeric",
    }).format(new Date("2026-11-17T12:00:00Z"));
    expect(line).toBe(`_Decision brief — ${expected}_`);
    expect(line).toContain("2026");
  });

  it("keeps ISO dates in filenames", () => {
    expect(briefFilename(exportedAt)).toBe(
      "agentic-odi-decision-brief-2026-10-24.md",
    );
  });
});

describe("messageToMarkdown", () => {
  it("exports a single assistant reply with claims, stripped markers, and surfaces", () => {
    const markdown = messageToMarkdown(
      {
        id: "a-1",
        parentId: "u-1",
        role: "assistant",
        content: "Rotation costs two engineer-days.",
        parts: [
          {
            kind: "claims",
            content: "Rotation costs two engineer-days. [[ev:e1]]",
            claims: [
              {
                index: 0,
                text: "Rotation costs two engineer-days.",
                status: "cited",
                evidence: [{ id: "e1", name: "Call with Acme", source_name: "Gong" }],
              },
            ],
          },
          { kind: "ui", id: "ui-1", node: surfaceCard() },
        ],
      },
      exportedAt,
    );

    expect(markdown).toContain("# Agentic ODI reply");
    expect(markdown).toContain("_Exported 2026-10-24._");
    expect(markdown).toContain("_Citation labels name the record as it stood when the reply was written._");
    expect(markdown).toContain(
      "Rotation costs two engineer-days. (per Gong · Call with Acme, record e1)",
    );
    expect(markdown).not.toContain("[[ev:e1]]");
    expect(markdown).toContain('"type": "outcome-card"');
  });

  it("formats reply filenames using ISO dates", () => {
    expect(messageFilename(exportedAt)).toBe("agentic-odi-reply-2026-10-24.md");
  });
});
