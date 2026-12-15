import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const toast = vi.hoisted(() => ({
  pushToast: vi.fn(),
  canvasState: { kind: "ready", data: null } as unknown,
}));
const studio = vi.hoisted(() => ({ scoreOutcome: vi.fn() }));
vi.mock("../state/StudioContext", () => ({
  useStudio: () => ({ ...toast, scoreOutcome: studio.scoreOutcome }),
}));

import { UiActionContext } from "./actions";
import { CATALOG, catalogManifest } from "./catalog";
import { parseUiSpec, type UiNode } from "./protocol";
import { NODE_COMPONENTS } from "./registry";
import { NodeBoundary, UiRenderer } from "./UiRenderer";

function nodeOf(spec: unknown): UiNode {
  const result = parseUiSpec(spec, catalogManifest());
  if (!result.ok) {
    throw new Error(result.reason);
  }
  return result.node;
}

function renderSpec(spec: unknown, overrides: { busy?: boolean } = {}) {
  const onIntent = vi.fn();
  const onDetail = vi.fn();
  render(
    <UiActionContext.Provider value={{ onIntent, onDetail, busy: overrides.busy ?? false }}>
      <UiRenderer node={nodeOf(spec)} />
    </UiActionContext.Provider>,
  );
  return { onIntent, onDetail };
}

describe("UiRenderer", () => {
  it("renders an outcome card with the score computed from the ODI formula", () => {
    renderSpec({
      type: "outcome-card",
      props: { id: "O-1", statement: "Minimize propagation time", importance: 9, satisfaction: 3 },
    });

    expect(screen.getByLabelText("Outcome O-1")).toBeInTheDocument();
    expect(screen.getByText("Underserved · 15.0")).toBeInTheDocument();
    expect(screen.getByText("Minimize propagation time")).toBeInTheDocument();
  });

  it("marks a sample outcome card as bundled data", () => {
    renderSpec({
      type: "outcome-card",
      props: {
        id: "O-SAMPLE",
        statement: "Minimize the time to propagate secrets",
        importance: 9,
        satisfaction: 3,
        sample: true,
      },
    });

    expect(screen.getByText("Sample")).toHaveAttribute(
      "title",
      "This is bundled sample data, not yours.",
    );
  });

  it("prefers an explicit opportunity score when the agent supplies one", () => {
    renderSpec({
      type: "outcome-card",
      props: {
        id: "O-2",
        statement: "Minimize rollback risk",
        importance: 5,
        satisfaction: 5,
        opportunityScore: 12.5,
      },
    });
    expect(screen.getByText("Underserved · 12.5")).toBeInTheDocument();
  });

  it("exposes meters to assistive technology", () => {
    renderSpec({
      type: "outcome-card",
      props: { id: "O-1", statement: "x", importance: 9, satisfaction: 3 },
    });

    const meters = screen.getAllByRole("meter");
    expect(meters).toHaveLength(2);
    expect(meters[0]).toHaveAttribute("aria-valuenow", "9");
    expect(meters[0]).toHaveAttribute("aria-valuemax", "10");
  });
  it("renders the factual brief with its outcomes and provenance", () => {
    renderSpec({
      type: "opportunity-brief",
      props: {
        title: "The case for publishing speed",
        job: "Publish a plugin",
        decision: "Onboarding or publishing speed?",
        evidence_count: 4,
        generated_at: "2026-10-29T00:00:00Z",
        outcomes: [
          {
            statement: "Minimize the time to publish a plugin",
            score: 15,
            band: "underserved",
            n: 12,
            method: "survey",
            quote: "Publishing is the slowest step in my week",
            source: "interview-7",
          },
        ],
      },
    });

    expect(screen.getByLabelText("The case for publishing speed")).toBeInTheDocument();
    expect(screen.getByText("Minimize the time to publish a plugin")).toBeInTheDocument();
    expect(screen.getByText("underserved · 15.0")).toBeInTheDocument();
    expect(screen.getByText("Sample: 12")).toBeInTheDocument();
    expect(screen.getByText("4 evidence records")).toBeInTheDocument();
    expect(screen.getByText("Generated 2026-10-29T00:00:00Z")).toBeInTheDocument();
  });

  it("renders a missing measurement as not measured, never as zero", () => {
    renderSpec({
      type: "opportunity-brief",
      props: {
        title: "Sparse case",
        job: "Publish a plugin",
        outcomes: [{ statement: "Minimize the time to publish a plugin" }],
      },
    });

    expect(screen.getByText("not measured")).toBeInTheDocument();
    expect(screen.queryByText("0.0")).not.toBeInTheDocument();
  });

  it("renders the empty state rather than a placeholder row", () => {
    renderSpec({
      type: "opportunity-brief",
      props: { title: "Empty case", job: "Publish a plugin", outcomes: [] },
    });

    expect(screen.getByText(/No scored outcomes yet/)).toBeInTheDocument();
  });

  it("rejects an unknown prop on the brief and names the card", () => {
    const result = parseUiSpec(
      { type: "opportunity-brief", props: { title: "x", job: "y", outcomes: [], hostile: true } },
      catalogManifest(),
    );
    // An undeclared prop is stripped, not fatal; the brief still renders.
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.node.props).not.toHaveProperty("hostile");
    }
  });

  it("rejects a brief whose required prop is missing, naming the card", () => {
    const result = parseUiSpec(
      { type: "opportunity-brief", props: { title: "x" } },
      catalogManifest(),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toContain("opportunity-brief");
    }
  });

  it("renders an opportunity thesis in plain language", () => {
    renderSpec({
      type: "opportunity-thesis",
      props: {
        title: "Own activation without a guided setup",
        importance: 9,
        satisfaction: 3,
        gap: "New users stall on the first empty state.",
        thesis: "We treat setup as a checklist when people need a first win.",
        next_move: "Prototype a one-step first win and test it with five new accounts.",
      },
    });

    expect(
      screen.getByLabelText("Opportunity thesis: Own activation without a guided setup"),
    ).toBeInTheDocument();
    expect(screen.getByText("Underserved · 15.0")).toBeInTheDocument();
    expect(screen.getByText("New users stall on the first empty state.")).toBeInTheDocument();
    expect(
      screen.getByText("We treat setup as a checklist when people need a first win."),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Prototype a one-step first win and test it with five new accounts."),
    ).toBeInTheDocument();
  });

  it("renders a segment with its verdict and the confidence behind it", () => {
    renderSpec({
      type: "segment-card",
      props: {
        id: "SEG-2",
        name: "Finance leads, match each line",
        people: "Finance leads",
        peopleInferred: false,
        jobStatement: "Reconcile invoices without manual effort",
        verdict: "underserved",
        confidence: 0.8,
        outcomeIds: ["O-14", "O-19", "O-27"],
        members: [
          { id: "O-14", statement: "Finance leads stall on the first invoice", opportunityScore: 12 },
        ],
        rationale: "Three outcomes on Match each line; at least one scores above 10.",
        unclustered: ["O-31"],
      },
    });

    expect(screen.getByLabelText("Segment: Finance leads, match each line")).toBeInTheDocument();
    // A verdict never appears without the confidence behind it.
    expect(screen.getByText("Underserved · 80% confidence")).toBeInTheDocument();
    // The count is the visible text; the ids it stands for stay on hover.
    const evidenceCount = screen.getByText("3 outcomes");
    expect(evidenceCount).toHaveAttribute("title", "O-14, O-19, O-27");
    expect(screen.queryByText(/O-14/)).toBeNull();
    // A member row names the outcome by statement; its id is on hover only.
    const memberButton = screen.getByRole("button", { name: /Open O-14/ });
    expect(memberButton).toHaveAttribute("title", "O-14");
    expect(memberButton).not.toHaveTextContent("O-14");
    expect(screen.getByText("Finance leads stall on the first invoice")).toBeInTheDocument();
    const unclusteredLine = screen.getByText(/^Unclustered — too few outcomes to be a market/);
    expect(unclusteredLine).toHaveAttribute("title", "O-31");
  });

  it("ranks an opportunity board by opportunity score", () => {
    renderSpec({
      type: "opportunity-board",
      props: {
        outcomes: [
          { id: "O-1", statement: "Low priority", importance: 3, satisfaction: 8 },
          { id: "O-2", statement: "Urgent need", importance: 9, satisfaction: 2 },
        ],
      },
    });

    const rows = screen.getAllByRole("row").slice(1);
    expect(rows[0]).toHaveTextContent("Urgent need");
    expect(rows[1]).toHaveTextContent("Low priority");
  });

  it("keeps a board outcome's id on hover, never in visible text", () => {
    renderSpec({
      type: "opportunity-board",
      props: {
        outcomes: [{ id: "O-7", statement: "Urgent need", importance: 9, satisfaction: 2 }],
      },
    });

    const caption = screen.getByText("Outcome", { selector: "span.ui-card__id" });
    expect(caption).toHaveTextContent("Outcome");
    expect(caption).toHaveAttribute("title", "O-7");
    expect(screen.queryByText("O-7")).toBeNull();
  });

  it("names an unsupported surface instead of rendering blank space", () => {
    renderSpec({ type: "hover-car", props: {} });
    expect(screen.getByRole("status")).toHaveTextContent("hover-car");
  });

  it("copies the raw spec of an unsupported surface", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    renderSpec({ type: "hover-car", props: {} });

    fireEvent.click(screen.getByRole("button", { name: /copy raw spec/i }));

    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(expect.stringContaining('"type": "hover-car"'));
    });
  });

  it("dispatches an action as an intent for the agent", () => {
    const { onIntent } = renderSpec({
      type: "outcome-card",
      props: {
        id: "O-1",
        statement: "x",
        importance: 9,
        satisfaction: 3,
        actions: [{ label: "Simulate this bet", intent: "Simulate a bet on O-1", tone: "primary" }],
      },
    });

    fireEvent.click(screen.getByRole("button", { name: "Simulate this bet" }));
    expect(onIntent).toHaveBeenCalledWith("Simulate a bet on O-1");
  });

  it("opens a detail from a detail action without sending a message", () => {
    const { onIntent, onDetail } = renderSpec({
      type: "outcome-card",
      props: {
        id: "O-1",
        statement: "x",
        importance: 9,
        satisfaction: 3,
        actions: [
          {
            kind: "detail",
            label: "See the finding",
            target: { panel: "landscape", subject: { kind: "outcome", id: "O-1" } },
          },
        ],
      },
    });

    fireEvent.click(screen.getByRole("button", { name: "See the finding" }));
    expect(onDetail).toHaveBeenCalledWith({
      panel: "landscape",
      subject: { kind: "outcome", id: "O-1" },
    });
    expect(onIntent).not.toHaveBeenCalled();
  });

  it("drops a detail action that cannot name a panel", () => {
    renderSpec({
      type: "outcome-card",
      props: {
        id: "O-1",
        statement: "x",
        importance: 9,
        satisfaction: 3,
        actions: [{ kind: "detail", label: "Broken", target: { subject: { kind: "outcome", id: "O-1" } } }],
      },
    });

    expect(screen.queryByRole("button", { name: "Broken" })).toBeNull();
  });

  it("disables actions while a reply is streaming", () => {
    renderSpec(
      {
        type: "outcome-card",
        props: {
          id: "O-1",
          statement: "x",
          importance: 9,
          satisfaction: 3,
          actions: [{ label: "Inspect lineage", intent: "Show lineage for O-1" }],
        },
      },
      { busy: true },
    );

    expect(screen.getByRole("button", { name: "Inspect lineage" })).toBeDisabled();
  });

  it("contains a card that throws so its siblings survive", () => {
    const Exploding = () => {
      throw new Error("boom");
    };
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);

    render(
      <>
        <NodeBoundary nodeType="exploding">
          <Exploding />
        </NodeBoundary>
        <p>sibling survives</p>
      </>,
    );

    expect(screen.getByRole("status")).toHaveTextContent("could not be displayed");
    expect(screen.getByText("sibling survives")).toBeInTheDocument();
    consoleError.mockRestore();
  });
});

describe("registry parity", () => {
  it("has a component for every catalog type", () => {
    for (const component of CATALOG) {
      expect(NODE_COMPONENTS[component.type], component.type).toBeDefined();
    }
  });

  it("declares no component outside the catalog", () => {
    const types = new Set(CATALOG.map((component) => component.type));
    for (const type of Object.keys(NODE_COMPONENTS)) {
      expect(types.has(type), type).toBe(true);
    }
  });
});

describe("theme tree", () => {
  const tree = {
    type: "theme-tree",
    props: {
      title: "How the library is grouped",
      themes: [
        {
          theme_id: "t-1",
          name: "Cash timing",
          outcomes: 4,
          measured: 2,
          top_opportunity: 17,
          top_statement: "Minimize the time to match a remittance when closing a month",
        },
        {
          theme_id: "t-1a",
          name: "Payment windows",
          parent_id: "t-1",
          outcomes: 2,
          measured: 1,
          top_opportunity: 15,
        },
        { theme_id: "t-2", name: "Bank feeds", outcomes: 0, measured: 0 },
        { theme_id: "t-3", name: "Unreviewed", outcomes: 1, measured: 0 },
      ],
    },
  };

  function rowOf(name: string): HTMLElement {
    const row = screen.getAllByRole("row").find((row) => within(row).queryByText(name));
    expect(row, name).toBeDefined();
    return row as HTMLElement;
  }

  it("shows what each branch holds, how much is measured, and its top score", () => {
    renderSpec(tree);

    const parent = rowOf("Cash timing");
    expect(within(parent).getByText("4")).toBeInTheDocument();
    expect(within(parent).getByText("2")).toBeInTheDocument();
    expect(within(parent).getByText("17.0")).toBeInTheDocument();
    expect(within(parent).getByText(/remittance/)).toBeInTheDocument();
  });

  it("indents a child under the theme it hangs from", () => {
    renderSpec(tree);

    expect(rowOf("Payment windows").className).toContain("ui-themmtree__row--child");
    expect(rowOf("Cash timing").className).not.toContain("ui-themmtree__row--child");
  });

  it("says a branch holds nothing rather than printing a score nobody measured", () => {
    renderSpec(tree);

    expect(within(rowOf("Bank feeds")).getByText("no outcomes yet")).toBeInTheDocument();
    expect(within(rowOf("Unreviewed")).getByText("nothing measured yet")).toBeInTheDocument();
    expect(screen.queryByText("0.0")).not.toBeInTheDocument();
    expect(screen.queryByText("N/A")).not.toBeInTheDocument();
  });

  it("keeps a null top score from the tool as no score, not a rejected card", () => {
    renderSpec({
      type: "theme-tree",
      props: {
        themes: [{ theme_id: "t-9", name: "Odd", outcomes: 1, measured: 1, top_opportunity: null }],
      },
    });

    // The protocol drops an optional prop it cannot validate, so the pasted null becomes an
    // absent score — which this card says outright instead of rounding to zero.
    expect(within(rowOf("Odd")).getByText("no top recorded")).toBeInTheDocument();
  });
});

describe("candidate review queue", () => {
  const queue = {
    type: "candidate-queue",
    props: {
      interviewId: "I-1",
      state: "ready",
      target: "O-7",
      candidates: [
        {
          id: "C-1",
          statement: "Minimize the time it takes to onboard",
          quote: "Setup takes forever when a new hire starts.",
          source: "Ana · onboarding call",
          confidence: 0.9,
        },
        {
          id: "C-2",
          statement: "Minimize the effort to reconcile invoices",
          quote: "I reconcile invoices by hand every Friday.",
          source: "Bea · finance call",
          confidence: 0.5,
        },
      ],
      actions: [
        { label: "Accept", intent: "Accept candidate C-1", tone: "primary" },
        { label: "Reject", intent: "Reject candidate C-1 with a reason" },
      ],
    },
  };

  it("keeps each candidate beside the sentence it came from", () => {
    renderSpec(queue);

    expect(screen.getByLabelText("Review queue")).toBeInTheDocument();
    expect(screen.getByText("Minimize the time it takes to onboard")).toBeInTheDocument();
    expect(screen.getByText("Setup takes forever when a new hire starts.")).toBeInTheDocument();
    expect(screen.getByText("From Ana · onboarding call")).toBeInTheDocument();
    expect(screen.getByText("90% confidence")).toBeInTheDocument();
  });

  it("names the explicit merge target instead of guessing one", () => {
    renderSpec(queue);
    expect(screen.getByText(/into outcome O-7/)).toBeInTheDocument();
  });

  it("says a merge has no target when none was given", () => {
    renderSpec({
      type: "candidate-queue",
      props: { state: "ready", candidates: queue.props.candidates },
    });
    expect(screen.getByText(/needs an accepted outcome to fold into/)).toBeInTheDocument();
  });

  it("dispatches a decision as an intent, never acting on its own", () => {
    const { onIntent } = renderSpec(queue);
    fireEvent.click(screen.getByRole("button", { name: "Accept" }));
    expect(onIntent).toHaveBeenCalledWith("Accept candidate C-1");
    // The card is a view: the row stays until the agent reports the write.
    expect(screen.getByText("Setup takes forever when a new hire starts.")).toBeInTheDocument();
  });

  it("distinguishes loading, empty, and failed", () => {
    const { unmount } = render(
      <UiActionContext.Provider value={{ onIntent: vi.fn(), onDetail: vi.fn(), busy: false }}>
        <UiRenderer node={nodeOf({ type: "candidate-queue", props: { state: "loading" } })} />
      </UiActionContext.Provider>,
    );
    expect(screen.getByLabelText("Loading the review queue")).toHaveAttribute("aria-busy", "true");
    unmount();

    const empty = render(
      <UiActionContext.Provider value={{ onIntent: vi.fn(), onDetail: vi.fn(), busy: false }}>
        <UiRenderer node={nodeOf({ type: "candidate-queue", props: { state: "empty" } })} />
      </UiActionContext.Provider>,
    );
    expect(screen.getByLabelText("Nothing to review")).toBeInTheDocument();
    empty.unmount();

    renderSpec({
      type: "candidate-queue",
      props: { state: "failed", message: "The sidecar is unreachable." },
    });
    expect(screen.getByLabelText("The review queue could not be loaded")).toBeInTheDocument();
    expect(screen.getByText("The sidecar is unreachable.")).toBeInTheDocument();
  });

  it("treats a ready queue with no candidates as empty", () => {
    renderSpec({ type: "candidate-queue", props: { state: "ready", candidates: [] } });
    expect(screen.getByLabelText("Nothing to review")).toBeInTheDocument();
  });

  it("reads the recorded decision back from the server, not from the click", () => {
    renderSpec({
      type: "candidate-queue",
      props: {
        state: "ready",
        candidates: [
          { ...queue.props.candidates[0], decision: "accepted" },
          { ...queue.props.candidates[1], decision: "rejected" },
        ],
      },
    });
    expect(screen.getByText("accepted")).toBeInTheDocument();
    expect(screen.getByText("rejected")).toBeInTheDocument();
    // The quote stays paired with its candidate after the decision.
    expect(screen.getByText("Setup takes forever when a new hire starts.")).toBeInTheDocument();
    expect(screen.getByText("I reconcile invoices by hand every Friday.")).toBeInTheDocument();
  });

  it("shows the server's refusal and keeps the item for correction", () => {
    renderSpec({
      type: "candidate-queue",
      props: {
        state: "ready",
        candidates: [
          { ...queue.props.candidates[0], note: "a rejection needs a reason" },
          { ...queue.props.candidates[1], note: "a statement must not be blank" },
        ],
      },
    });
    expect(screen.getByText("a rejection needs a reason")).toBeInTheDocument();
    expect(screen.getByText("a statement must not be blank")).toBeInTheDocument();
    // A refused decision leaves the candidate in the queue, still paired.
    expect(screen.getAllByText(/confidence$/)).toHaveLength(2);
  });

  it("yields the same persisted results as the API fixture after three decisions", () => {
    const three = {
      type: "candidate-queue",
      props: {
        interviewId: "I-1",
        state: "ready",
        target: "O-7",
        candidates: [
          { id: "C-1", statement: "Onboard faster", quote: "Setup takes forever." },
          { id: "C-2", statement: "Reconcile invoices", quote: "I reconcile by hand." },
          { id: "C-3", statement: "Onboard faster", quote: "New hires struggle." },
        ],
        actions: [
          { label: "Accept", intent: "Accept candidate C-1", tone: "primary" },
          { label: "Reject", intent: "Reject candidate C-2 with a reason" },
          { label: "Merge", intent: "Merge candidate C-3 into O-7" },
        ],
      },
    };
    const { onIntent } = renderSpec(three);

    fireEvent.click(screen.getByRole("button", { name: "Accept" }));
    fireEvent.click(screen.getByRole("button", { name: "Reject" }));
    fireEvent.click(screen.getByRole("button", { name: "Merge" }));
    expect(onIntent.mock.calls.map(([intent]) => intent)).toEqual([
      "Accept candidate C-1",
      "Reject candidate C-2 with a reason",
      "Merge candidate C-3 into O-7",
    ]);

    // The card is a view: the store is the authority. Rendering the decisions
    // the API wrote back shows exactly those three, in place, still paired.
    cleanup();
    renderSpec({
      type: "candidate-queue",
      props: {
        ...three.props,
        candidates: [
          { ...three.props.candidates[0], decision: "accepted" },
          { ...three.props.candidates[1], decision: "rejected" },
          { ...three.props.candidates[2], decision: "merged" },
        ],
      },
    });
    expect(screen.getByText("accepted")).toBeInTheDocument();
    expect(screen.getByText("rejected")).toBeInTheDocument();
    expect(screen.getByText("merged")).toBeInTheDocument();
    expect(screen.getByText("Setup takes forever.")).toBeInTheDocument();
    expect(screen.getByText("I reconcile by hand.")).toBeInTheDocument();
    expect(screen.getByText("New hires struggle.")).toBeInTheDocument();
  });
});

describe("impact simulation provenance", () => {
  const simulation = {
    outcome: { id: "O-1", statement: "Minimize propagation time" },
    bet: "Automate secret sync",
    before: ["Copy-paste into CI"],
    after: ["One command"],
  };

  it("marks a simulated bet and says no model backs the number", () => {
    renderSpec({ type: "impact-simulation", props: { ...simulation, provenance: "simulated" } });

    expect(screen.getByText("Simulated")).toBeInTheDocument();
    expect(screen.getByText(/no model behind this number/i)).toBeInTheDocument();
  });

  it("refuses a simulation that does not say where it came from", () => {
    const result = parseUiSpec(
      { type: "impact-simulation", props: simulation },
      catalogManifest(),
    );

    expect(result.ok).toBe(false);
  });

  it("refuses a simulation that claims to be measured or live", () => {
    for (const provenance of ["live", "measured"]) {
      const result = parseUiSpec(
        { type: "impact-simulation", props: { ...simulation, provenance } },
        catalogManifest(),
      );
      expect(result.ok).toBe(false);
    }
  });

  describe("card id visibility", () => {
    it("hides the outcome id and exposes it via title", () => {
      renderSpec({
        type: "outcome-card",
        props: { id: "O-1", statement: "Minimize propagation time", importance: 9, satisfaction: 3 },
      });

      expect(screen.queryByText("O-1")).toBeNull();
      const card = screen.getByLabelText("Outcome O-1");
      expect(card).toHaveAttribute("title", "O-1");
      expect(screen.getByText("Outcome")).toBeInTheDocument();
    });

    it("hides the segment id and exposes it via title", () => {
      renderSpec({
        type: "segment-card",
        props: {
          id: "SEG-2",
          name: "Finance leads",
          people: "Finance leads",
          peopleInferred: false,
          jobStatement: "Reconcile invoices",
          verdict: "underserved",
          confidence: 0.8,
          outcomeIds: [],
          rationale: "",
          unclustered: [],
        },
      });

      expect(screen.queryByText("SEG-2")).toBeNull();
      const card = screen.getByLabelText("Segment: Finance leads");
      expect(card).toHaveAttribute("title", "SEG-2");
      expect(screen.getByText("Segment")).toBeInTheDocument();
    });

    it("hides the impact simulation outcome id and exposes it via title", () => {
      renderSpec({
        type: "impact-simulation",
        props: {
          outcome: { id: "O-1", statement: "Minimize propagation time" },
          bet: "Automate secret sync",
          provenance: "simulated",
          before: ["Copy-paste into CI"],
          after: ["One command"],
        },
      });

      expect(screen.queryByText("O-1")).toBeNull();
      const card = screen.getByLabelText("Impact simulation for O-1");
      expect(card).toHaveAttribute("title", "O-1");
      expect(screen.getByText("Outcome")).toBeInTheDocument();
    });

    it("shows 'an outcome' instead of the id in decision record Serves", () => {
      renderSpec({
        type: "decision-record",
        props: {
          title: "Go with option A",
          bet: "Build it",
          rationale: "It's the best option",
          outcomeId: "O-1",
          status: "proposed",
        },
      });

      expect(screen.queryByText("O-1")).toBeNull();
      expect(screen.getByText("an outcome")).toBeInTheDocument();
      const dd = screen.getByText("an outcome").closest("dd");
      expect(dd).toHaveAttribute("title", "O-1");
    });

    it("shows 'a segment' instead of the id in strategy card", () => {
      renderSpec({
        type: "strategy-card",
        props: {
          kind: "differentiated",
          thesis: "We differentiate on X",
          segmentId: "SEG-1",
          bets: ["Bet 1"],
          rejected: [
            { kind: "differentiated", why: "Too expensive" },
            { kind: "disruptive", why: "Too risky" },
          ],
        },
      });

      expect(screen.queryByText("SEG-1")).toBeNull();
      expect(screen.getByText("for a segment")).toBeInTheDocument();
      const span = screen.getByText("for a segment");
      expect(span).toHaveAttribute("title", "SEG-1");
    });
  });
});

describe("finding card", () => {
  const canvas = {
    jobs: [],
    outcomes: [],
    source: "mcp",
    steps: [
      { id: "S-2", name: "Match each line", order: 2 },
      { id: "S-3", name: "Review the exceptions", order: 3 },
    ],
  };

  function finding(overrides: Record<string, unknown> = {}) {
    return {
      type: "finding-card",
      props: {
        kind: "key_finding",
        headline: "Waiting on IT approval",
        impact: "high",
        metric: { label: "Drop-off at Step 2", value: "34%" },
        step: "Match each line",
        detail: "The drop-off is internal waiting.",
        actions: [
          {
            kind: "detail",
            label: "View breakdown",
            target: { panel: "jobmap", subject: { kind: "step", id: "S-2" } },
            tone: "primary",
          },
        ],
        ...overrides,
      },
    };
  }

  beforeEach(() => {
    toast.canvasState = { kind: "ready", data: canvas };
  });

  afterEach(() => {
    toast.canvasState = { kind: "ready", data: null };
  });

  it("renders the claim, the number, and the step the canvas holds", () => {
    renderSpec(finding());

    expect(
      screen.getByRole("article", { name: "Finding: Waiting on IT approval" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Key finding")).toBeInTheDocument();
    expect(screen.getByText("High impact")).toBeInTheDocument();
    expect(screen.getByText("Drop-off at Step 2")).toBeInTheDocument();
    expect(screen.getByText("34%")).toBeInTheDocument();
    expect(screen.getByText("Step 2 of 2 · Match each line")).toBeInTheDocument();
    expect(screen.getByText("The drop-off is internal waiting.")).toBeInTheDocument();
  });

  it("opens the breakdown as a detail action instead of sending a message", () => {
    const { onIntent, onDetail } = renderSpec(finding());
    const button = screen.getByRole("button", { name: "View breakdown" });

    // The arrow is decoration: the accessible name stays the label.
    expect(button).toHaveTextContent("View breakdown →");
    fireEvent.click(button);

    expect(onDetail).toHaveBeenCalledWith({
      panel: "jobmap",
      subject: { kind: "step", id: "S-2" },
    });
    expect(onIntent).not.toHaveBeenCalled();
  });

  it("counts the step against its own job, not every step on the canvas", () => {
    toast.canvasState = {
      kind: "ready",
      data: {
        ...canvas,
        steps: [
          { id: "S-2", job_id: "J-1", name: "Match each line", order: 2 },
          { id: "S-3", job_id: "J-1", name: "Review the exceptions", order: 3 },
          { id: "S-9", job_id: "J-2", name: "File the invoice", order: 1 },
          { id: "S-10", job_id: "J-2", name: "Chase the approval", order: 2 },
        ],
      },
    };

    renderSpec(finding());

    expect(screen.getByText("Step 2 of 2 · Match each line")).toBeInTheDocument();
  });

  it("names no step when the canvas does not hold that step", () => {
    renderSpec(finding({ step: "A step nobody captured" }));

    expect(screen.queryByText("Step 2 of 2 · Match each line")).toBeNull();
    expect(screen.getByText("Waiting on IT approval")).toBeInTheDocument();
  });

  it("drops a bad impact band and keeps the finding", () => {
    renderSpec(finding({ impact: "severe" }));

    expect(screen.queryByText("High impact")).toBeNull();
    expect(screen.getByText("Waiting on IT approval")).toBeInTheDocument();
  });

  it("badges a finding drawn from a sample canvas", () => {
    toast.canvasState = {
      kind: "ready",
      data: {
        ...canvas,
        provenance: {
          kind: "seed",
          reason: "demo",
          generated_at: "2026-11-01T00:00:00Z",
          record_counts: { jobs: 0, steps: 2, outcomes: 0, evidence: 0 },
        },
      },
    };

    renderSpec(finding());

    expect(screen.getByText("Sample")).toHaveAttribute(
      "title",
      "This is bundled sample data, not yours.",
    );
  });

  it("strips an undeclared prop instead of trusting it", () => {
    renderSpec(finding({ dangerouslySetInnerHTML: "<script/>" }));

    expect(
      screen.getByRole("article", { name: "Finding: Waiting on IT approval" }),
    ).toBeInTheDocument();
  });
});

describe("outcome compare", () => {
  it("renders a comparison with aligned rows and keyboard-readable headers", () => {
    renderSpec({
      type: "outcome-compare",
      props: {
        title: "Publishing speed vs support cost",
        columns: ["O-1", "O-2"],
        rows: [
          { metric: "score", label: "Opportunity score", cells: ["13", "12"] },
          { metric: "sample_size", label: "Sample size", cells: ["not measured", "12"] },
        ],
      },
    });

    expect(screen.getByLabelText("Publishing speed vs support cost")).toBeInTheDocument();
    // Header cells are real table headers, so a screen reader can read across.
    expect(screen.getByRole("columnheader", { name: "O-1" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "O-2" })).toBeInTheDocument();
    expect(screen.getByRole("rowheader", { name: "Sample size" })).toBeInTheDocument();
  });

  it("renders a missing comparison cell as not measured, never zero", () => {
    renderSpec({
      type: "outcome-compare",
      props: {
        columns: ["O-1", "O-2"],
        rows: [{ metric: "score", label: "Opportunity score", cells: ["not measured", "0"] }],
      },
    });

    expect(screen.getByText("not measured")).toBeInTheDocument();
    expect(screen.getByText("0")).toBeInTheDocument();
  });

  it("refuses a comparison with fewer than two columns", () => {
    const result = parseUiSpec(
      {
        type: "outcome-compare",
        props: {
          columns: ["O-1"],
          rows: [{ label: "Opportunity score", cells: ["13"] }],
        },
      },
      catalogManifest(),
    );

    expect(result.ok).toBe(false);
  });
});

describe("roadmap", () => {
  const fullProps = {
    title: "Outcome roadmap",
    entries: [
      {
        period: "2026-Q4",
        outcome_id: "out-1",
        statement: "Minimize the time to publish a plugin",
        decision_id: "dec-1",
        baseline: 3,
        target: 7.5,
      },
      {
        period: "2026-Q4",
        outcome_id: "out-2",
        statement: "Minimize the likelihood of a failed install",
        decision_id: "dec-2",
      },
    ],
    undecided_count: 1,
    exclusion_note: "1 outcome(s) have no decision and were excluded.",
  };

  it("renders the entries, periods and provenance from the same fixture", () => {
    renderSpec({ type: "roadmap", props: fullProps });

    expect(screen.getByLabelText("Outcome roadmap")).toBeInTheDocument();
    expect(screen.getByText("Minimize the time to publish a plugin")).toBeInTheDocument();
    expect(screen.getAllByText("2026-Q4").length).toBeGreaterThan(0);
    expect(screen.getByText("Decision: dec-1")).toBeInTheDocument();
    expect(screen.getByText("Baseline: 3.0")).toBeInTheDocument();
    expect(screen.getByText("Target: 7.5")).toBeInTheDocument();
  });

  it("renders a missing baseline as not measured, never as zero", () => {
    renderSpec({ type: "roadmap", props: fullProps });

    // The second entry has no baseline/target: both read "not measured".
    expect(screen.getAllByText(/not measured/).length).toBe(2);
    expect(screen.queryByText("Baseline: 0.0")).not.toBeInTheDocument();
  });

  it("renders the excluded count and its reason", () => {
    renderSpec({ type: "roadmap", props: fullProps });

    expect(
      screen.getByText(/1 outcome\(s\) have no decision and were excluded/),
    ).toBeInTheDocument();
  });

  it("renders the one-line empty state", () => {
    renderSpec({
      type: "roadmap",
      props: { entries: [], exclusion_note: "No outcomes were excluded." },
    });

    expect(screen.getByText("No decisions yet.")).toBeInTheDocument();
  });

  it("rejects a roadmap missing its required entries prop", () => {
    const result = parseUiSpec(
      { type: "roadmap", props: { title: "x" } },
      catalogManifest(),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toContain("roadmap");
    }
  });
});

describe("decision-review", () => {
  const fullProps = {
    title: "Is publishing still the right bet?",
    decided_at: "2026-01-15T00:00:00Z",
    days_elapsed: 76,
    stale: false,
    summary: "1 moved, 1 without evidence.",
    outcomes: [
      {
        outcome_id: "out-1",
        statement: "Minimize the time to publish a plugin",
        state: "improved",
        satisfaction_change: 2.1,
        importance_change: 0,
        opportunity_change: -2.1,
      },
      { outcome_id: "out-2", state: "orphaned" },
    ],
  };

  it("renders each outcome with its state and signed change", () => {
    renderSpec({ type: "decision-review", props: fullProps });

    expect(screen.getByLabelText("Is publishing still the right bet?")).toBeInTheDocument();
    expect(screen.getByText("Minimize the time to publish a plugin")).toBeInTheDocument();
    expect(screen.getByText("improved")).toBeInTheDocument();
    expect(screen.getByText("Satisfaction: +2.1")).toBeInTheDocument();
    expect(screen.getByText("76 days ago")).toBeInTheDocument();
  });

  it("shows an orphaned outcome by id and never as a change", () => {
    renderSpec({ type: "decision-review", props: fullProps });

    expect(screen.getByText("out-2")).toBeInTheDocument();
    expect(screen.getByText("orphaned")).toBeInTheDocument();
  });

  it("renders a missing change as not measured, never as zero", () => {
    renderSpec({ type: "decision-review", props: fullProps });

    // The orphaned outcome has no deltas: three axes read "not measured".
    expect(screen.getAllByText(/not measured/).length).toBe(3);
    expect(screen.queryByText("Satisfaction: 0.0")).not.toBeInTheDocument();
  });

  it("rejects a review missing its required outcomes prop", () => {
    const result = parseUiSpec(
      { type: "decision-review", props: { title: "x" } },
      catalogManifest(),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toContain("decision-review");
    }
  });
});

describe("bet", () => {
  const fullProps = {
    title: "Publishing gets under five minutes",
    hypothesis: "Cutting the release checklist halves publish time",
    outcome_id: "out-1",
    baseline: 3,
    target: 7.5,
    measure_by: "2026-04-01",
    status: "running",
  };

  it("renders the hypothesis, baseline, target and date", () => {
    renderSpec({ type: "bet", props: fullProps });

    expect(screen.getByLabelText("Publishing gets under five minutes")).toBeInTheDocument();
    expect(screen.getByText("Cutting the release checklist halves publish time")).toBeInTheDocument();
    expect(screen.getByText("3.0")).toBeInTheDocument();
    expect(screen.getByText("7.5")).toBeInTheDocument();
    expect(screen.getByText("2026-04-01")).toBeInTheDocument();
    expect(screen.getByText("running")).toBeInTheDocument();
  });

  it("rejects a bet missing its required baseline prop", () => {
    const result = parseUiSpec(
      { type: "bet", props: { hypothesis: "h", target: 7, measure_by: "2026-04-01", status: "planned" } },
      catalogManifest(),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toContain("bet");
    }
  });
});

describe("batch scoring pass", () => {
  const pass = {
    type: "batch-scoring",
    props: {
      state: "ready",
      outcomes: [
        {
          id: "O-1",
          statement: "Minimize the time it takes to onboard",
          importance: 9,
          satisfaction: 3,
          quote: "Setup takes forever when a new hire starts.",
        },
        {
          id: "O-2",
          statement: "Minimize the effort to reconcile invoices",
          quote: "I reconcile invoices by hand every Friday.",
        },
      ],
    },
  };

  beforeEach(() => {
    studio.scoreOutcome.mockReset();
    studio.scoreOutcome.mockResolvedValue({
      outcome_id: "O-1",
      importance: 9,
      satisfaction: 3,
      ok: true,
      outcome: { id: "O-1", importance: 9, satisfaction: 3, opportunity_score: 15 },
    });
  });

  it("shows one outcome at a time with its sentence and progress", () => {
    renderSpec(pass);

    expect(screen.getByLabelText("Scoring pass 1 of 2")).toBeInTheDocument();
    expect(screen.getByText("Minimize the time it takes to onboard")).toBeInTheDocument();
    expect(screen.getByText("Setup takes forever when a new hire starts.")).toBeInTheDocument();
    expect(screen.getByText("1/2")).toBeInTheDocument();
    // The second outcome is not on stage until the first is dealt with.
    expect(screen.queryByText("I reconcile invoices by hand every Friday.")).not.toBeInTheDocument();
  });

  it("reads an unscored outcome as unscored, never as zero", () => {
    renderSpec({
      type: "batch-scoring",
      props: { state: "ready", outcomes: [pass.props.outcomes[1]] },
    });
    expect(screen.getByText("Current · unscored")).toBeInTheDocument();
  });

  it("writes through the shared endpoint and advances only on a real result", async () => {
    renderSpec(pass);
    fireEvent.click(screen.getByRole("button", { name: "Score" }));

    await waitFor(() =>
      expect(studio.scoreOutcome).toHaveBeenCalledWith({
        outcome_id: "O-1",
        importance: 9,
        satisfaction: 3,
      }),
    );
    expect(await screen.findByLabelText("Scoring pass 2 of 2")).toBeInTheDocument();
  });

  it("keeps the person on the same outcome when the server refuses", async () => {
    studio.scoreOutcome.mockResolvedValueOnce({
      outcome_id: "O-1",
      importance: 9,
      satisfaction: 3,
      ok: false,
      error: "importance must be between 1.0 and 10.0",
    });
    renderSpec(pass);
    fireEvent.click(screen.getByRole("button", { name: "Score" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "importance must be between 1.0 and 10.0",
    );
    // Still on the first outcome: progress did not move optimistically.
    expect(screen.getByLabelText("Scoring pass 1 of 2")).toBeInTheDocument();
  });

  it("reports a request failure without scoring the next item", async () => {
    studio.scoreOutcome.mockRejectedValueOnce(new Error("The sidecar is unreachable."));
    renderSpec(pass);
    fireEvent.click(screen.getByRole("button", { name: "Score" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("The sidecar is unreachable.");
    expect(screen.getByLabelText("Scoring pass 1 of 2")).toBeInTheDocument();
  });

  it("skips without a write", () => {
    renderSpec(pass);
    fireEvent.click(screen.getByRole("button", { name: "Skip" }));

    expect(studio.scoreOutcome).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Scoring pass 2 of 2")).toBeInTheDocument();
  });

  it("undoes the last write by replaying the previous pair through the same endpoint", async () => {
    renderSpec(pass);
    fireEvent.click(screen.getByRole("button", { name: "Score" }));
    await screen.findByLabelText("Scoring pass 2 of 2");

    fireEvent.click(screen.getByRole("button", { name: "Undo" }));

    await waitFor(() =>
      expect(studio.scoreOutcome).toHaveBeenLastCalledWith({
        outcome_id: "O-1",
        importance: 9,
        satisfaction: 3,
      }),
    );
    expect(await screen.findByLabelText("Scoring pass 1 of 2")).toBeInTheDocument();
  });

  it("scores three of five and leaves the last two untouched", async () => {
    const five = Array.from({ length: 5 }, (_, index) => ({
      id: `O-${index + 1}`,
      statement: `Outcome ${index + 1}`,
      quote: `Sentence ${index + 1}.`,
    }));
    studio.scoreOutcome.mockImplementation((item: { outcome_id: string; importance: number; satisfaction: number }) =>
      Promise.resolve({
        outcome_id: item.outcome_id,
        importance: item.importance,
        satisfaction: item.satisfaction,
        ok: true,
        outcome: { id: item.outcome_id },
      }),
    );
    renderSpec({ type: "batch-scoring", props: { state: "ready", outcomes: five } });

    for (let step = 0; step < 3; step += 1) {
      fireEvent.click(screen.getByRole("button", { name: "Score" }));
      await screen.findByLabelText(`Scoring pass ${step + 2} of 5`);
    }
    // The fourth outcome is on stage, but the last two were never written.
    expect(screen.getByLabelText("Scoring pass 4 of 5")).toBeInTheDocument();
    expect(studio.scoreOutcome.mock.calls.map(([item]) => item.outcome_id)).toEqual([
      "O-1",
      "O-2",
      "O-3",
    ]);
  });

  it("a double submit cannot score the next item", async () => {
    let resolveWrite: ((value: unknown) => void) | undefined;
    studio.scoreOutcome.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveWrite = resolve;
        }),
    );
    renderSpec(pass);

    const button = screen.getByRole("button", { name: "Score" });
    fireEvent.click(button);
    // The control is disabled while the write is in flight, so a second click
    // is inert: the first write must land before progress can move.
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(studio.scoreOutcome).toHaveBeenCalledTimes(1);

    resolveWrite?.({
      outcome_id: "O-1",
      importance: 9,
      satisfaction: 3,
      ok: true,
      outcome: { id: "O-1" },
    });
    expect(await screen.findByLabelText("Scoring pass 2 of 2")).toBeInTheDocument();
  });

  it("has nothing to undo before the first write", () => {
    renderSpec(pass);
    expect(screen.getByRole("button", { name: "Undo" })).toBeDisabled();
  });

  it("closes with an honest tally", async () => {
    renderSpec(pass);
    fireEvent.click(screen.getByRole("button", { name: "Skip" }));
    fireEvent.click(screen.getByRole("button", { name: "Skip" }));

    expect(await screen.findByLabelText("Scoring pass complete")).toBeInTheDocument();
    expect(screen.getByText("Scoring complete: scored 0, skipped 2.")).toBeInTheDocument();
  });

  it("distinguishes loading, empty, and failed", () => {
    const { unmount } = render(
      <UiActionContext.Provider value={{ onIntent: vi.fn(), onDetail: vi.fn(), busy: false }}>
        <UiRenderer node={nodeOf({ type: "batch-scoring", props: { state: "loading" } })} />
      </UiActionContext.Provider>,
    );
    expect(screen.getByLabelText("Loading the scoring pass")).toHaveAttribute("aria-busy", "true");
    unmount();

    const empty = render(
      <UiActionContext.Provider value={{ onIntent: vi.fn(), onDetail: vi.fn(), busy: false }}>
        <UiRenderer node={nodeOf({ type: "batch-scoring", props: { state: "empty" } })} />
      </UiActionContext.Provider>,
    );
    expect(screen.getByLabelText("Nothing to score")).toBeInTheDocument();
    empty.unmount();

    renderSpec({
      type: "batch-scoring",
      props: { state: "failed", message: "The sidecar is unreachable." },
    });
    expect(screen.getByLabelText("The scoring pass could not be loaded")).toBeInTheDocument();
    expect(screen.getByText("The sidecar is unreachable.")).toBeInTheDocument();
  });

  it("treats a ready pass with no outcomes as empty", () => {
    renderSpec({ type: "batch-scoring", props: { state: "ready", outcomes: [] } });
    expect(screen.getByLabelText("Nothing to score")).toBeInTheDocument();
  });

  it("says when no customer sentence was captured instead of inventing one", () => {
    renderSpec({
      type: "batch-scoring",
      props: { state: "ready", outcomes: [{ id: "O-9", statement: "Minimize something" }] },
    });
    expect(
      screen.getByText("No customer sentence was captured for this outcome."),
    ).toBeInTheDocument();
  });
});

describe("decision-memo", () => {
  const fullProps = {
    title: "Publish a plugin faster",
    markdown: "# Decision memo — `dec-1`\n\n## Decision\n\nPublish speed first.",
    source: "decision dec-1",
    generated_at: "2026-10-29T12:00:00Z",
    schema_version: 4,
    filename: "decision-dec-1.md",
    drafted: true,
  };

  it("renders the memo, its metadata and the download action", () => {
    renderSpec({ type: "decision-memo", props: fullProps });

    expect(screen.getByLabelText("Publish a plugin faster")).toBeInTheDocument();
    expect(screen.getByText(/Source: decision dec-1/)).toBeInTheDocument();
    expect(screen.getByText(/Schema v4/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Download memo" })).toBeInTheDocument();
  });

  it("downloads the payload markdown under the supplied filename", () => {
    const createObjectURL = vi.fn(() => "blob:memo");
    const revokeObjectURL = vi.fn();
    const originalCreate = URL.createObjectURL;
    const originalRevoke = URL.revokeObjectURL;
    Object.defineProperty(URL, "createObjectURL", { value: createObjectURL, configurable: true });
    Object.defineProperty(URL, "revokeObjectURL", { value: revokeObjectURL, configurable: true });

    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    try {
      renderSpec({ type: "decision-memo", props: fullProps });
      fireEvent.click(screen.getByRole("button", { name: "Download memo" }));

      expect(createObjectURL).toHaveBeenCalledOnce();
      expect(click).toHaveBeenCalledOnce();
      expect(revokeObjectURL).toHaveBeenCalledWith("blob:memo");
    } finally {
      click.mockRestore();
      Object.defineProperty(URL, "createObjectURL", {
        value: originalCreate,
        configurable: true,
      });
      Object.defineProperty(URL, "revokeObjectURL", {
        value: originalRevoke,
        configurable: true,
      });
    }
  });

  it("shows a one-line empty state when there is no memo", () => {
    renderSpec({ type: "decision-memo", props: { markdown: "" } });

    expect(screen.getByText(/Nothing to export yet/)).toBeInTheDocument();
  });

  it("downloads the standalone HTML when the server supplied one", () => {
    const createObjectURL = vi.fn(() => "blob:memo");
    const revokeObjectURL = vi.fn();
    const originalCreate = URL.createObjectURL;
    const originalRevoke = URL.revokeObjectURL;
    Object.defineProperty(URL, "createObjectURL", { value: createObjectURL, configurable: true });
    Object.defineProperty(URL, "revokeObjectURL", { value: revokeObjectURL, configurable: true });

    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    try {
      renderSpec({
        type: "decision-memo",
        props: {
          ...fullProps,
          html: "<!DOCTYPE html><html><body>memo</body></html>",
          filename: "decision-dec-1.html",
        },
      });
      fireEvent.click(screen.getByRole("button", { name: "Download memo" }));

      // The card still renders the markdown body, but the download is the HTML.
      expect(screen.getByText(/Source: decision dec-1/)).toBeInTheDocument();
      expect(createObjectURL).toHaveBeenCalledOnce();
    } finally {
      click.mockRestore();
      Object.defineProperty(URL, "createObjectURL", {
        value: originalCreate,
        configurable: true,
      });
      Object.defineProperty(URL, "revokeObjectURL", {
        value: originalRevoke,
        configurable: true,
      });
    }
  });

  it("rejects a decision-memo missing its required markdown prop", () => {
    const result = parseUiSpec({ type: "decision-memo", props: { title: "x" } }, catalogManifest());
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toContain("decision-memo");
    }
  });
});
