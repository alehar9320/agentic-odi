import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  StudioApiError,
  addAlternative,
  addEvidence,
  addOutcome,
  addStep,
  clearMemory,
  createJob,
  deleteAlternative,
  deleteConversation,
  deleteEvidence,
  fetchActiveConversationId,
  fetchAlternativeLinks,
  fetchAlternatives,
  fetchBrief,
  fetchCanvas,
  fetchConversationTree,
  fetchExistingSolution,
  fetchMemory,
  fetchModels,
  fetchOutcomeAlternatives,
  fetchOutcomeEvidence,
  fetchOutcomeHistory,
  fetchOutcomeInterval,
  fetchSegments,
  fetchStrategy,
  healthLlm,
  isTransportFailure,
  linkAlternative,
  listConversations,
  listFeedback,
  recordFeedback,
  promoteEvidence,
  proposeStrategy,
  renameConversation,
  saveBrief,
  setActiveConversationId,
  streamChat,
  unlinkAlternative,
} from "./studioApi";
import { pathToHead } from "../state/StudioContext";
import type { OutboxRecord } from "../bff/store/types";
import { setDataPort, writeDestination } from "./dataPort";

const outbox: OutboxRecord[] = [];

const bff = {
  data: {
    fetchCanvas: vi.fn(),
    listScoreHistory: vi.fn(),
    listOutcomeEvidence: vi.fn(),
    listSegments: vi.fn(),
    getStrategy: vi.fn(),
    proposeStrategy: vi.fn(),
  },
  alternatives: {
    list: vi.fn(),
    add: vi.fn(),
    remove: vi.fn(),
    link: vi.fn(),
    unlink: vi.fn(),
    outcomeAlternatives: vi.fn(),
    existingSolution: vi.fn(),
    links: vi.fn(),
  },
  memory: {
    listObservations: vi.fn(),
    listConversations: vi.fn(),
    conversationTree: vi.fn(),
    renameConversation: vi.fn(),
    deleteConversation: vi.fn(),
    clearMemory: vi.fn(async () => ({ ok: true })),
    listFeedback: vi.fn(),
    recordFeedback: vi.fn(),
    feedbackSummary: vi.fn(),
  },
  store: {
    getPreference: vi.fn(),
    setPreference: vi.fn(),
    listFeedback: vi.fn(),
    putFeedback: vi.fn(),
    deleteFeedback: vi.fn(),
  },
  chat: { stream: vi.fn() },
  createJob: vi.fn(),
  addStep: vi.fn(),
  addOutcome: vi.fn(),
  updateOutcome: vi.fn(),
  deleteOutcome: vi.fn(),
  addEvidence: vi.fn(),
  deleteEvidence: vi.fn(),
  promoteEvidence: vi.fn(),
  listOutbox: vi.fn(async () => outbox),
};

vi.mock("../bff/index", () => ({
  getStudioBff: vi.fn(() => Promise.resolve(bff)),
}));

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** A static host that answered an `/api` call with the SPA shell, not JSON. */
function htmlResponse(status = 200): Response {
  return new Response("<!doctype html><html></html>", {
    status,
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}

/** A sidecar that is not there: a proxy that answers 503 with no structured error. */
function offlineResponse(): Response {
  return new Response(JSON.stringify({ detail: "Sidecar unreachable" }), {
    status: 503,
    headers: { "Content-Type": "application/json" },
  });
}

function outboxRecord(overrides: Partial<OutboxRecord>): OutboxRecord {
  return {
    id: "rec",
    kind: "create",
    entity: "job",
    local_id: null,
    server_id: null,
    payload: {},
    depends_on: [],
    state: "pending",
    attempts: 0,
    last_error: null,
    created_at: "2026-01-01T00:00:00.000Z",
    acknowledged_at: null,
    ...overrides,
  };
}

beforeEach(() => {
  localStorage.clear();
  outbox.length = 0;
  vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({})));
  vi.mocked(bff.data.fetchCanvas).mockReset();
  vi.mocked(bff.data.listScoreHistory).mockReset();
  vi.mocked(bff.data.listOutcomeEvidence).mockReset();
  vi.mocked(bff.data.listSegments).mockReset();
  vi.mocked(bff.data.getStrategy).mockReset();
  vi.mocked(bff.data.proposeStrategy).mockReset();
  vi.mocked(bff.alternatives.list).mockReset();
  vi.mocked(bff.alternatives.add).mockReset();
  vi.mocked(bff.alternatives.remove).mockReset();
  vi.mocked(bff.alternatives.link).mockReset();
  vi.mocked(bff.alternatives.unlink).mockReset();
  vi.mocked(bff.alternatives.outcomeAlternatives).mockReset();
  vi.mocked(bff.alternatives.existingSolution).mockReset();
  vi.mocked(bff.alternatives.links).mockReset();
  vi.mocked(bff.memory.listObservations).mockReset();
  vi.mocked(bff.memory.listConversations).mockReset();
  vi.mocked(bff.memory.conversationTree).mockReset();
  vi.mocked(bff.memory.renameConversation).mockReset();
  vi.mocked(bff.memory.deleteConversation).mockReset();
  vi.mocked(bff.memory.listFeedback).mockReset();
  vi.mocked(bff.memory.recordFeedback).mockReset();
  vi.mocked(bff.memory.feedbackSummary).mockReset();
  vi.mocked(bff.store.getPreference).mockReset();
  vi.mocked(bff.store.setPreference).mockReset();
  vi.mocked(bff.store.listFeedback).mockReset();
  vi.mocked(bff.store.putFeedback).mockReset();
  vi.mocked(bff.store.deleteFeedback).mockReset();
  vi.mocked(bff.chat.stream).mockReset();
  vi.mocked(bff.createJob).mockReset();
  vi.mocked(bff.addStep).mockReset();
  vi.mocked(bff.addOutcome).mockReset();
  vi.mocked(bff.addEvidence).mockReset();
  vi.mocked(bff.deleteEvidence).mockReset();
  vi.mocked(bff.promoteEvidence).mockReset();
});

describe("active conversation preference fallback", () => {
  it("reads and writes the preference in IndexedDB when the sidecar is offline", async () => {
    vi.mocked(fetch).mockResolvedValue(offlineResponse());
    vi.mocked(bff.store.getPreference).mockResolvedValue("c-1");

    await expect(fetchActiveConversationId()).resolves.toBe("c-1");
    await setActiveConversationId("c-2");

    expect(bff.store.getPreference).toHaveBeenCalledWith("active_conversation_id");
    expect(bff.store.setPreference).toHaveBeenCalledWith("active_conversation_id", "c-2");
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  setDataPort("sidecar");
});

describe("local-primary data port", () => {
  it("calls the local BFF without touching /api and reports the write as saved", async () => {
    setDataPort("local");
    vi.mocked(bff.data.fetchCanvas).mockResolvedValueOnce({
      jobs: [],
      steps: [],
      outcomes: [],
      source: "browser",
    });
    vi.mocked(bff.createJob).mockResolvedValueOnce({ id: "j-1", name: "Retention" });

    const canvas = await fetchCanvas("http://mcp");
    expect(canvas.source).toBe("browser");

    const job = await createJob({ name: "Retention", mcp_url: "http://mcp" });
    expect(job.pending).toBe(false);

    expect(fetch).not.toHaveBeenCalled();
  });

  it("streams chat through the local BFF without touching /api/chat", async () => {
    setDataPort("local");
    vi.mocked(bff.chat.stream).mockResolvedValueOnce(undefined);

    await streamChat(
      { base_url: "https://example.test/v1", api_key: "", model: "m", mcp_url: "", messages: [] },
      () => {},
    );

    expect(bff.chat.stream).toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("ignores retained outbox creates on the local port so deleted records stay deleted, while keeping sidecar overlay", async () => {
    outbox.push({
      id: "ob-1",
      kind: "create",
      entity: "job",
      local_id: "j-deleted",
      server_id: null,
      payload: { name: "Zombie job", description: "" },
      depends_on: [],
      state: "pending",
      attempts: 0,
      last_error: null,
      created_at: "2026-01-01T00:00:00Z",
      acknowledged_at: null,
    });
    try {
      setDataPort("local");
      vi.mocked(bff.data.fetchCanvas).mockResolvedValueOnce({
        jobs: [],
        steps: [],
        outcomes: [],
        source: "browser",
      });

      const localCanvas = await fetchCanvas("http://mcp");
      expect(localCanvas.jobs).toEqual([]);

      setDataPort("sidecar");
      vi.stubGlobal(
        "fetch",
        vi.fn(async () =>
          new Response(
            JSON.stringify({ jobs: [], steps: [], outcomes: [] }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
        ),
      );
      const sidecarCanvas = await fetchCanvas("http://mcp");
      expect(sidecarCanvas.jobs.map((job) => job.id)).toEqual(["j-deleted"]);
    } finally {
      outbox.length = 0;
    }
  });

  it("records sidecar as write destination even if the port flips to local while the write is in flight", async () => {
    let resolveFetch!: (response: Response) => void;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            resolveFetch = resolve;
          }),
      ),
    );

    const pending = createJob({ name: "In-flight sidecar job", mcp_url: "http://mcp" });
    setDataPort("local");
    resolveFetch(
      new Response(JSON.stringify({ id: "j-server", name: "In-flight sidecar job" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );

    const created = await pending;
    expect(writeDestination(created)).toBe("sidecar");
  });
});

describe("isTransportFailure", () => {
  it("treats 502 without a sidecar error body as transport", () => {
    expect(
      isTransportFailure(new StudioApiError({ code: "internal", message: "down", retryable: false }, 502, false)),
    ).toBe(true);
  });

  it("treats a sidecar 502 with a structured error as not transport", () => {
    expect(
      isTransportFailure(new StudioApiError({ code: "mcp_unreachable", message: "down", retryable: true }, 502, true)),
    ).toBe(false);
  });

  it("treats network errors as transport", () => {
    expect(isTransportFailure(new TypeError("failed to fetch"))).toBe(true);
  });

  it("treats a Worker-generated 502 carrying origin proxy as transport", () => {
    expect(
      isTransportFailure(
        new StudioApiError(
          { code: "mcp_unreachable", message: "down", retryable: true, origin: "proxy" },
          502,
          true,
        ),
      ),
    ).toBe(true);
  });

  it("does not treat a sidecar 502 without origin proxy as transport", () => {
    expect(
      isTransportFailure(
        new StudioApiError({ code: "mcp_unreachable", message: "down", retryable: true }, 502, true),
      ),
    ).toBe(false);
  });
});

describe("fetchCanvas fallback", () => {
  it("falls back to the local BFF when the sidecar returns 502 with a proxy detail", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse({ detail: "Sidecar unreachable" }, 502));
    vi.mocked(bff.data.fetchCanvas).mockResolvedValueOnce({ jobs: [], steps: [], outcomes: [], source: "browser" });

    const canvas = await fetchCanvas("http://mcp");
    expect(canvas.source).toBe("browser");
    expect(bff.data.fetchCanvas).toHaveBeenCalled();
  });

  it("does not fall back for a sidecar 502 with a structured error", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse({ error: { code: "mcp_unreachable", message: "down", retryable: true } }, 502));
    await expect(fetchCanvas("http://mcp")).rejects.toThrow();
    expect(bff.data.fetchCanvas).not.toHaveBeenCalled();
  });

  it("does not fall back for a sidecar 422", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse({ error: { code: "validation", message: "bad" } }, 422));
    await expect(fetchCanvas("http://mcp")).rejects.toThrow();
    expect(bff.data.fetchCanvas).not.toHaveBeenCalled();
  });

  it("falls back to the local BFF for a Worker 502 that marks origin proxy", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonResponse({ error: { code: "mcp_unreachable", message: "down", retryable: true, origin: "proxy" } }, 502),
    );
    vi.mocked(bff.data.fetchCanvas).mockResolvedValueOnce({ jobs: [], steps: [], outcomes: [], source: "local" });

    const canvas = await fetchCanvas("http://mcp");
    expect(canvas.source).toBe("local");
    expect(bff.data.fetchCanvas).toHaveBeenCalled();
  });

  it("does not fall back for a sidecar 502 that does not mark origin proxy", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonResponse({ error: { code: "mcp_unreachable", message: "down", retryable: true } }, 502),
    );
    await expect(fetchCanvas("http://mcp")).rejects.toThrow();
    expect(bff.data.fetchCanvas).not.toHaveBeenCalled();
  });

  it("falls back to the local BFF when a static host answers 200 text/html", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(htmlResponse());
    vi.mocked(bff.data.fetchCanvas).mockResolvedValueOnce({ jobs: [], steps: [], outcomes: [], source: "local" });

    const canvas = await fetchCanvas("http://mcp");
    expect(canvas.source).toBe("local");
    expect(bff.data.fetchCanvas).toHaveBeenCalled();
  });
});

describe("fetchMemory fallback", () => {
  it("falls back to the local BFF when the sidecar returns 502", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse({ detail: "Sidecar unreachable" }, 502));
    vi.mocked(bff.memory.listObservations).mockResolvedValueOnce([]);

    await fetchMemory();
    expect(bff.memory.listObservations).toHaveBeenCalled();
  });
});

describe("outcome history and interval fallback", () => {
  it("falls back to the local BFF history when the sidecar returns 502", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse({ detail: "Sidecar unreachable" }, 502));
    vi.mocked(bff.data.listScoreHistory).mockResolvedValueOnce([
      {
        id: "s-1",
        outcome_id: "o-1",
        at: "2026-01-01T00:00:00Z",
        importance: 8,
        satisfaction: 3,
        opportunity_score: 13,
        note: null,
      },
    ]);

    const history = await fetchOutcomeHistory("o-1", "http://mcp");

    expect(history.map((snapshot) => snapshot.id)).toEqual(["s-1"]);
    expect(bff.data.listScoreHistory).toHaveBeenCalledWith("o-1");
  });

  it("serves the sidecar history while the sidecar answers", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonResponse({
        result: [
          {
            id: "s-2",
            outcome_id: "o-1",
            at: "2026-01-01T00:00:00Z",
            importance: 2,
            satisfaction: 9,
            opportunity_score: 9,
            note: "re-scored",
          },
        ],
      }),
    );

    const history = await fetchOutcomeHistory("o-1", "http://mcp");

    expect(history.map((snapshot) => snapshot.id)).toEqual(["s-2"]);
    expect(bff.data.listScoreHistory).not.toHaveBeenCalled();
  });

  it("returns the no-band interval locally instead of fabricating one", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse({ detail: "Sidecar unreachable" }, 502));

    const interval = await fetchOutcomeInterval("o-1", "http://mcp");

    expect(interval).toEqual({ outcome_id: "o-1", band: null });
  });

  it("serves the sidecar interval while the sidecar answers", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonResponse({
        result: {
          outcome_id: "o-1",
          band: {
            low: 1,
            high: 2,
            n: 1,
            confidence_level: 0.9,
            seed: 1,
            method: "survey",
            computed_at: "2026-01-01T00:00:00Z",
            stale: false,
          },
        },
      }),
    );

    const interval = await fetchOutcomeInterval("o-1", "http://mcp");

    expect(interval.band?.n).toBe(1);
  });
});

describe("streamChat fallback", () => {
  it("falls back to the local BFF when the sidecar returns 502", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse({ detail: "SIDECAR_URL is not configured" }, 502));
    vi.mocked(bff.chat.stream).mockResolvedValueOnce(undefined);

    await streamChat(
      { base_url: "", api_key: "", model: "", mcp_url: "", messages: [] },
      () => {},
    );
    expect(bff.chat.stream).toHaveBeenCalled();
  });

  it("does not fall back for a sidecar 500", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse({ error: { code: "internal", message: "boom" } }, 500));
    await expect(
      streamChat({ base_url: "", api_key: "", model: "", mcp_url: "", messages: [] }, () => {}),
    ).rejects.toThrow();
    expect(bff.chat.stream).not.toHaveBeenCalled();
  });

  it("does not fall back for a 401 unauthorized", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse({ error: { code: "unauthorized", message: "Invalid API key" } }, 401));
    await expect(
      streamChat({ base_url: "", api_key: "", model: "", mcp_url: "", messages: [] }, () => {}),
    ).rejects.toThrow();
    expect(bff.chat.stream).not.toHaveBeenCalled();
  });

  it("does not fall back for a 403 forbidden", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse({ error: { code: "forbidden", message: "Access denied" } }, 403));
    await expect(
      streamChat({ base_url: "", api_key: "", model: "", mcp_url: "", messages: [] }, () => {}),
    ).rejects.toThrow();
    expect(bff.chat.stream).not.toHaveBeenCalled();
  });

  it("falls back to the local BFF when a static host answers 200 text/html", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(htmlResponse());
    vi.mocked(bff.chat.stream).mockResolvedValueOnce(undefined);

    await streamChat({ base_url: "", api_key: "", model: "", mcp_url: "", messages: [] }, () => {});
    expect(bff.chat.stream).toHaveBeenCalled();
  });
});

describe("listConversations fallback", () => {
  it("falls back to the local BFF when the sidecar returns 502", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse({ detail: "Sidecar unreachable" }, 502));
    vi.mocked(bff.memory.listConversations).mockResolvedValueOnce([
      {
        id: "c-1",
        title: "Activation model",
        created_at: "2026-01-01T00:00:00Z",
        updated_at: "2026-01-02T00:00:00Z",
        head_id: "m-2",
        turn_count: 2,
      },
    ]);

    const listed = await listConversations();

    expect(listed.map((item) => [item.id, item.turn_count])).toEqual([["c-1", 2]]);
    expect(bff.memory.listConversations).toHaveBeenCalled();
  });

  it("serves the sidecar list while the sidecar answers", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonResponse({ conversations: [{ id: "c-2", title: "", created_at: "x", updated_at: "x", head_id: null, turn_count: 0 }] }),
    );

    const listed = await listConversations();

    expect(listed.map((item) => item.id)).toEqual(["c-2"]);
    expect(bff.memory.listConversations).not.toHaveBeenCalled();
  });
});

describe("renameConversation fallback", () => {
  it("falls back to the local BFF when the sidecar returns 502", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse({ detail: "Sidecar unreachable" }, 502));
    vi.mocked(bff.memory.renameConversation).mockResolvedValueOnce({
      id: "c-1",
      title: "Renamed",
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-02T00:00:00Z",
      head_id: null,
    });

    const renamed = await renameConversation("c-1", "Renamed");

    expect(renamed.title).toBe("Renamed");
    expect(bff.memory.renameConversation).toHaveBeenCalledWith("c-1", "Renamed");
  });

  it("PATCHes the title while the sidecar answers", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonResponse({
        conversation: {
          id: "c-1",
          title: "Renamed",
          created_at: "x",
          updated_at: "x",
          head_id: null,
        },
      }),
    );

    const renamed = await renameConversation("c-1", "Renamed");

    expect(renamed.title).toBe("Renamed");
    expect(bff.memory.renameConversation).not.toHaveBeenCalled();
    const [url, init] = vi.mocked(fetch).mock.calls[0];
    expect(String(url)).toContain("/api/conversations/c-1");
    expect(init?.method).toBe("PATCH");
    expect(JSON.parse(String(init?.body))).toEqual({ title: "Renamed" });
  });
});

describe("deleteConversation fallback", () => {
  it("falls back to the local BFF when the sidecar returns 502", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse({ detail: "Sidecar unreachable" }, 502));
    vi.mocked(bff.memory.deleteConversation).mockResolvedValueOnce({ ok: true });

    await expect(deleteConversation("c-1")).resolves.toEqual({ ok: true });

    expect(bff.memory.deleteConversation).toHaveBeenCalledWith("c-1");
  });
});

describe("fetchConversationTree fallback", () => {
  it("maps local turn.message_id so pathToHead resolves parent_id and head_id across multi-turn conversations", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(offlineResponse());
    vi.mocked(bff.memory.conversationTree).mockResolvedValueOnce({
      conversation: {
        id: "c-1",
        title: "Multi-turn",
        created_at: "2026-01-01T00:00:00Z",
        updated_at: "2026-01-01T00:03:00Z",
        head_id: "a-2",
      },
      messages: [
        {
          id: "1",
          conversation_id: "c-1",
          message_id: "u-1",
          parent_id: null,
          role: "user",
          content: "First question",
          created_at: "2026-01-01T00:00:00Z",
        },
        {
          id: "2",
          conversation_id: "c-1",
          message_id: "a-1",
          parent_id: "u-1",
          role: "assistant",
          content: "First answer",
          created_at: "2026-01-01T00:01:00Z",
        },
        {
          id: "3",
          conversation_id: "c-1",
          message_id: "u-2",
          parent_id: "a-1",
          role: "user",
          content: "Second question",
          created_at: "2026-01-01T00:02:00Z",
        },
        {
          id: "4",
          conversation_id: "c-1",
          message_id: "a-2",
          parent_id: "u-2",
          role: "assistant",
          content: "Second answer",
          created_at: "2026-01-01T00:03:00Z",
        },
      ],
      head_id: "a-2",
    });

    const tree = await fetchConversationTree("c-1");

    expect(tree.messages.map((turn) => turn.id)).toEqual(["u-1", "a-1", "u-2", "a-2"]);
    expect(pathToHead(tree.messages, tree.head_id).map((turn) => turn.id)).toEqual([
      "u-1",
      "a-1",
      "u-2",
      "a-2",
    ]);
  });

  it("falls back to storage turn.id when a legacy row has no message_id", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(offlineResponse());
    vi.mocked(bff.memory.conversationTree).mockResolvedValueOnce({
      conversation: {
        id: "c-legacy",
        title: "Legacy",
        created_at: "2026-01-01T00:00:00Z",
        updated_at: "2026-01-01T00:01:00Z",
        head_id: "row-2",
      },
      messages: [
        {
          id: "row-1",
          conversation_id: "c-legacy",
          message_id: null,
          parent_id: null,
          role: "user",
          content: "Legacy question",
          created_at: "2026-01-01T00:00:00Z",
        },
        {
          id: "row-2",
          conversation_id: "c-legacy",
          message_id: null,
          parent_id: "row-1",
          role: "assistant",
          content: "Legacy answer",
          created_at: "2026-01-01T00:01:00Z",
        },
      ],
      head_id: "row-2",
    });

    const tree = await fetchConversationTree("c-legacy");

    expect(tree.messages.map((turn) => turn.id)).toEqual(["row-1", "row-2"]);
    expect(pathToHead(tree.messages, tree.head_id).map((turn) => turn.id)).toEqual([
      "row-1",
      "row-2",
    ]);
  });
});

describe("queued writes with no sidecar", () => {
  it("creates a job, a step, and an outcome locally and marks each pending", async () => {
    // /api answers 503 with no structured error: the sidecar is not there. Every
    // write must succeed locally and come back marked pending, never as a failure.
    vi.mocked(fetch).mockResolvedValue(offlineResponse());
    vi.mocked(bff.createJob).mockResolvedValue({ id: "j-1", name: "Job", description: "" });
    vi.mocked(bff.addStep).mockResolvedValue({ id: "s-1", job_id: "j-1", name: "Step", order: 1 });
    vi.mocked(bff.addOutcome).mockResolvedValue({
      id: "o-1",
      job_id: "j-1",
      statement: "Minimize the time",
      importance: 8,
      satisfaction: 3,
      opportunity_score: 13,
    });

    const job = await createJob({ name: "Job", mcp_url: "http://mcp" });
    const step = await addStep({ mcp_url: "http://mcp", job_id: job.id, name: "Step", order: 1 });
    const outcome = await addOutcome({
      mcp_url: "http://mcp",
      job_id: job.id,
      statement: "Minimize the time",
      importance: 8,
      satisfaction: 3,
    });

    expect(job).toMatchObject({ id: "j-1", pending: true });
    expect(step).toMatchObject({ id: "s-1", pending: true });
    expect(outcome).toMatchObject({ id: "o-1", pending: true });
    expect(bff.createJob).toHaveBeenCalledWith({ name: "Job", description: undefined });
    expect(bff.addStep).toHaveBeenCalledWith({ job_id: "j-1", name: "Step", order: 1 });
    expect(bff.addOutcome).toHaveBeenCalledWith({
      // The destination travels with the queued record: the background drain
      // replays the stored payload, and the MCP backend refuses a capture
      // that names no server.
      mcp_url: "http://mcp",
      job_id: "j-1",
      statement: "Minimize the time",
      importance: 8,
      satisfaction: 3,
    });
  });

  it("records a capture in the browser store when the sidecar is down", async () => {
    // The sidecar is not there. A capture must still land locally and come back
    // `ok`, never as a failure, so the person's evidence is not lost.
    vi.mocked(fetch).mockResolvedValue(offlineResponse());
    vi.mocked(bff.addEvidence).mockResolvedValue({ id: "e-1", name: "Call notes" });

    const result = await addEvidence({
      mcp_url: "http://mcp",
      source_name: "Support inbox",
      name: "Call notes",
      content: "They churn on deploy time",
      job_id: "j-1",
    });

    expect(result).toEqual({ ok: true, pending: true });
    expect(bff.addEvidence).toHaveBeenCalledWith({
      source_name: "Support inbox",
      source_kind: undefined,
      item_type: undefined,
      name: "Call notes",
      content: "They churn on deploy time",
      url: undefined,
      job_id: "j-1",
      step_id: undefined,
      outcome_id: undefined,
    });
  });

  it("removes a capture from the browser store when the sidecar is down", async () => {
    vi.mocked(fetch).mockResolvedValue(offlineResponse());
    vi.mocked(bff.deleteEvidence).mockResolvedValue({ deleted: "e-1" });

    const result = await deleteEvidence("e-1", "http://mcp");

    expect(result).toEqual({ ok: true, pending: true });
    expect(bff.deleteEvidence).toHaveBeenCalledWith("e-1");
  });

  it("serves the sidecar's receipt, not the local one, while the sidecar answers", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse({ ok: true }));

    const result = await addEvidence({
      mcp_url: "http://mcp",
      source_name: "Support inbox",
      name: "Call notes",
      content: "They churn on deploy time",
    });

    expect(result).toEqual({ ok: true });
    expect(bff.addEvidence).not.toHaveBeenCalled();
  });

  it("does not queue a sidecar 422 for a capture", async () => {
    vi.mocked(fetch).mockResolvedValue(
      jsonResponse({ error: { code: "validation", message: "bad", retryable: false } }, 422),
    );

    await expect(
      addEvidence({
        mcp_url: "http://mcp",
        source_name: "Support inbox",
        name: "",
        content: "x",
      }),
    ).rejects.toThrow();

    expect(bff.addEvidence).not.toHaveBeenCalled();
  });

  it("does not queue an application error from a live sidecar", async () => {
    vi.mocked(fetch).mockResolvedValue(
      jsonResponse({ error: { code: "validation", message: "bad", retryable: false } }, 422),
    );

    await expect(
      addOutcome({
        mcp_url: "http://mcp",
        job_id: "j-1",
        statement: "bad",
        importance: 8,
        satisfaction: 3,
      }),
    ).rejects.toThrow();

    expect(bff.addOutcome).not.toHaveBeenCalled();
  });

  it("does not queue a sidecar 409 conflict", async () => {
    vi.mocked(fetch).mockResolvedValue(
      jsonResponse({ error: { code: "conflict", message: "changed", retryable: false } }, 409),
    );

    await expect(
      addStep({ mcp_url: "http://mcp", job_id: "j-1", name: "Step", order: 1 }),
    ).rejects.toThrow();

    expect(bff.addStep).not.toHaveBeenCalled();
  });

  it("serves the sidecar's record, not the local one, while the sidecar answers", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse({ id: "server-o", statement: "From the sidecar" }));

    const outcome = await addOutcome({
      mcp_url: "http://mcp",
      job_id: "j-1",
      statement: "Minimize the time",
      importance: 8,
      satisfaction: 3,
    });

    expect(outcome).toMatchObject({ id: "server-o" });
    expect((outcome as { pending?: boolean }).pending).toBeUndefined();
    expect(bff.addOutcome).not.toHaveBeenCalled();
  });
});

describe("canvas reads keep a queued write visible", () => {
  it("overlays a pending outcome on a canvas the sidecar answered without it", async () => {
    // The sidecar answers a refresh with a canvas that predates the queued write.
    // The optimistic outcome must still be on the board, marked pending.
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonResponse({ jobs: [], steps: [], outcomes: [], source: "mcp" }),
    );
    outbox.push(
      outboxRecord({
        kind: "create",
        entity: "outcome",
        local_id: "o-1",
        payload: {
          job_id: "j-1",
          statement: "Minimize the time",
          importance: 8,
          satisfaction: 3,
        },
      }),
    );

    const canvas = await fetchCanvas("http://mcp");

    const outcome = canvas.outcomes.find((item) => item.id === "o-1");
    expect(outcome).toBeDefined();
    expect(outcome?.pending).toBe(true);
    expect(outcome?.opportunity_score).toBe(13);
  });

  it("marks a pending edit on a row the sidecar returned unmarked", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonResponse({
        jobs: [{ id: "j-1", name: "Job" }],
        steps: [],
        outcomes: [],
        source: "mcp",
      }),
    );
    outbox.push(outboxRecord({ kind: "update", entity: "job", local_id: "j-1", payload: {} }));

    const canvas = await fetchCanvas("http://mcp");

    expect(canvas.jobs.find((job) => job.id === "j-1")?.pending).toBe(true);
  });

  it("hides a row whose delete is still queued", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonResponse({
        jobs: [{ id: "j-1", name: "Job" }],
        steps: [],
        outcomes: [],
        source: "mcp",
      }),
    );
    outbox.push(outboxRecord({ kind: "delete", entity: "job", local_id: "j-1", payload: {} }));

    const canvas = await fetchCanvas("http://mcp");

    expect(canvas.jobs).toHaveLength(0);
  });

  it("leaves an acknowledged record off the overlay", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonResponse({ jobs: [], steps: [], outcomes: [], source: "mcp" }),
    );
    outbox.push(
      outboxRecord({
        kind: "create",
        entity: "outcome",
        local_id: "o-1",
        state: "acknowledged",
        payload: { job_id: "j-1", statement: "x", importance: 8, satisfaction: 3 },
      }),
    );

    const canvas = await fetchCanvas("http://mcp");

    expect(canvas.outcomes).toHaveLength(0);
  });

  it("overlays a queued capture on a canvas the sidecar answered without it", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonResponse({
        jobs: [],
        steps: [],
        outcomes: [],
        evidence: [],
        source: "mcp",
        provenance: {
          kind: "live",
          reason: "store",
          generated_at: "2026-11-01T12:00:00.000Z",
          record_counts: { jobs: 0, steps: 0, outcomes: 0, evidence: 0 },
        },
      }),
    );
    outbox.push(
      outboxRecord({
        kind: "create",
        entity: "evidence",
        local_id: "e-1",
        payload: {
          source_name: "Support inbox",
          name: "Call notes",
          content: "They churn on deploy time",
          job_id: "j-1",
        },
      }),
    );

    const canvas = await fetchCanvas("http://mcp");

    const record = canvas.evidence?.find((item) => item.id === "e-1");
    expect(record).toBeDefined();
    expect(record?.pending).toBe(true);
    expect(record?.name).toBe("Call notes");
    expect(record?.job_id).toBe("j-1");
    // The board must say the browser holds the capture, not claim the server does.
    expect(canvas.provenance?.kept_by_browser).toBe(true);
  });

  it("hides a capture whose delete is still queued", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonResponse({
        jobs: [],
        steps: [],
        outcomes: [],
        evidence: [{ id: "e-1", name: "Call notes" }],
        source: "mcp",
      }),
    );
    outbox.push(
      outboxRecord({ kind: "delete", entity: "evidence", local_id: "e-1", payload: {} }),
    );

    const canvas = await fetchCanvas("http://mcp");

    expect(canvas.evidence ?? []).toHaveLength(0);
  });
});

describe("local brief and direct model probes", () => {
  it("persists and reads the workspace brief locally when the sidecar is unreachable", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
    const brief = {
      product_name: "Acme Studio",
      target_user: "Product managers",
      job_statement: "Prioritize underserved customer outcomes",
      core_problem: "Decisions rely on scattered notes",
    };
    const saved = await saveBrief(brief);
    expect(saved).toEqual(brief);
    const loaded = await fetchBrief();
    expect(loaded).toEqual(brief);

    await clearMemory();
    expect(bff.memory.clearMemory).toHaveBeenCalledTimes(1);
    expect(await fetchBrief()).toBeNull();
  });

  it("keeps the pending marker and newer brief when saveBrief(B) runs during pending PUT replay", async () => {
    const briefA = {
      product_name: "Acme A",
      target_user: "PMs",
      job_statement: "Job A",
      core_problem: "Problem A",
    };
    const briefB = {
      product_name: "Acme B",
      target_user: "PMs",
      job_statement: "Job B",
      core_problem: "Problem B",
    };

    // Seed pending brief A offline.
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
    await saveBrief(briefA);
    expect(localStorage.getItem("agentic_odi_studio_brief_pending_v1")).toBe("1");

    let resolvePut!: (res: Response) => void;
    let rejectNextSave = false;
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/brief" && init?.method === "PUT") {
        if (rejectNextSave) {
          return Promise.reject(new TypeError("Failed to fetch"));
        }
        return new Promise<Response>((resolve) => {
          resolvePut = resolve;
        });
      }
      throw new Error(`Unexpected request: ${init?.method ?? "GET"} ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const replayPromise = fetchBrief();
    await vi.waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    // While A's PUT is in flight, a newer offline saveBrief(B) lands.
    rejectNextSave = true;
    await saveBrief(briefB);

    // A's PUT resolves; it must NOT clear B's pending marker or return A.
    resolvePut(jsonResponse({ brief: briefA }));
    const result = await replayPromise;

    expect(result).toEqual(briefB);
    expect(localStorage.getItem("agentic_odi_studio_brief_pending_v1")).toBe("1");
    expect(JSON.parse(localStorage.getItem("agentic_odi_studio_brief_v1") ?? "null")).toEqual(
      briefB,
    );
  });

  it("does not overwrite a concurrent pending edit with a stale GET response", async () => {
    const serverBriefA = {
      product_name: "Server A",
      target_user: "PMs",
      job_statement: "Job A",
      core_problem: "Problem A",
    };
    const localBriefB = {
      product_name: "Local B",
      target_user: "PMs",
      job_statement: "Job B",
      core_problem: "Problem B",
    };

    let resolveGet!: (res: Response) => void;
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/brief" && (!init?.method || init.method === "GET")) {
        return new Promise<Response>((resolve) => {
          resolveGet = resolve;
        });
      }
      if (url === "/api/brief" && init?.method === "PUT") {
        return Promise.reject(new TypeError("Failed to fetch"));
      }
      throw new Error(`Unexpected request: ${init?.method ?? "GET"} ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const fetchPromise = fetchBrief();
    await vi.waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    await saveBrief(localBriefB);

    resolveGet(jsonResponse({ brief: serverBriefA }));
    const result = await fetchPromise;

    expect(result).toEqual(localBriefB);
    expect(localStorage.getItem("agentic_odi_studio_brief_pending_v1")).toBe("1");
    expect(JSON.parse(localStorage.getItem("agentic_odi_studio_brief_v1") ?? "null")).toEqual(
      localBriefB,
    );
  });

  it("probes a public model endpoint directly when the sidecar is unreachable", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("/api/")) {
        throw new TypeError("Failed to fetch");
      }
      if (url === "https://api.openai.com/v1/models") {
        return new Response(
          JSON.stringify({ data: [{ id: "gpt-4o-mini" }, { id: "gpt-4o" }] }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      throw new Error(`Unexpected URL: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const health = await healthLlm({
      base_url: "https://api.openai.com/v1",
      api_key: "sk-test",
      model: "gpt-4o-mini",
    });
    expect(health.healthy).toBe(true);

    const list = await fetchModels({
      base_url: "https://api.openai.com/v1",
      api_key: "sk-test",
    });
    expect(list.models).toEqual(["gpt-4o-mini", "gpt-4o"]);
  });

  it("surfaces HTTP 502 proxy transport failures from healthLlm instead of falling back", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/health/llm") {
        return jsonResponse({ detail: "bad gateway" }, 502);
      }
      throw new Error(`Unexpected URL: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      healthLlm({
        base_url: "https://api.openai.com/v1",
        api_key: "sk-test",
        model: "gpt-4o-mini",
      }),
    ).rejects.toMatchObject({ status: 502 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("falls back to direct browser probe when Worker reports SIDECAR_URL unconfigured", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/health/llm") {
        return jsonResponse(
          {
            error: {
              code: "mcp_unreachable",
              message: "The studio sidecar isn't configured.",
              retryable: false,
              origin: "proxy",
            },
          },
          502,
        );
      }
      if (url === "https://api.openai.com/v1/models") {
        return jsonResponse({ data: [{ id: "gpt-4o-mini" }] });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const health = await healthLlm({
      base_url: "https://api.openai.com/v1",
      api_key: "sk-test",
      model: "gpt-4o-mini",
    });
    expect(health.healthy).toBe(true);
  });

  it("surfaces direct-probe network failures so the probe breaker sees transport errors", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new TypeError("Failed to fetch")),
    );

    await expect(
      healthLlm({
        base_url: "https://api.openai.com/v1",
        api_key: "sk-test",
        model: "gpt-4o-mini",
      }),
    ).rejects.toThrow(TypeError);
  });

  it("refuses the sidecar placeholder in healthLlm without calling the endpoint (#1698)", async () => {
    const direct: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "/api/health/llm") {
          throw new TypeError("Failed to fetch");
        }
        direct.push(url);
        return new Response("{}", { status: 200 });
      }),
    );

    const health = await healthLlm({
      base_url: "http://localhost:8001/v1",
      api_key: "local",
      model: "local-tools-model",
    });

    expect(health).toEqual({ healthy: false, message: "No model endpoint configured." });
    expect(direct).toEqual([]);
  });

  it("refuses the sidecar placeholder in fetchModels without calling the endpoint (#1698)", async () => {
    const direct: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "/api/models") {
          throw new TypeError("Failed to fetch");
        }
        direct.push(url);
        return new Response("{}", { status: 200 });
      }),
    );

    const result = await fetchModels({
      base_url: "http://localhost:8001/v1",
      api_key: "local",
    });

    expect(result).toEqual({ models: [], error: null });
    expect(direct).toEqual([]);
  });
});

describe("promoteEvidence and fetchOutcomeEvidence fallback", () => {
  it("routes promoteEvidence fallback through StudioBff so outbox writes are queued", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(offlineResponse());
    vi.mocked(bff.promoteEvidence).mockResolvedValueOnce({
      ok: true,
      result: {
        id: "o-local",
        job_id: "j-1",
        statement: "Local outcome",
        importance: 8,
        satisfaction: 3,
        opportunity_score: 13,
      },
    });

    const response = await promoteEvidence("e-1", {
      target: "outcome",
      job_id: "j-1",
      importance: 8,
      satisfaction: 3,
      mcp_url: "http://mcp",
    });

    expect(bff.promoteEvidence).toHaveBeenCalledWith("e-1", {
      target: "outcome",
      job_id: "j-1",
      importance: 8,
      satisfaction: 3,
      mcp_url: "http://mcp",
    });
    expect(response).toMatchObject({ ok: true, pending: true });
  });

  it("does not fall back on a sidecar 422 during promoteEvidence", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonResponse({ error: { code: "validation", message: "bad", retryable: false } }, 422),
    );

    await expect(
      promoteEvidence("e-1", {
        target: "outcome",
        job_id: "j-1",
        importance: 8,
        satisfaction: 3,
        mcp_url: "http://mcp",
      }),
    ).rejects.toThrow();
    expect(bff.promoteEvidence).not.toHaveBeenCalled();
  });

  it("falls back to local evidence for fetchOutcomeEvidence when the sidecar is unreachable", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(offlineResponse());
    vi.mocked(bff.data.listOutcomeEvidence).mockResolvedValueOnce([
      {
        id: "e-1",
        name: "Note",
        content: "Rotating secrets takes forever.",
        outcome_id: "o-1",
      },
    ]);

    const response = await fetchOutcomeEvidence("o-1", "http://mcp");

    expect(bff.data.listOutcomeEvidence).toHaveBeenCalledWith("o-1");
    expect(response.ok).toBe(true);
    expect(response.result).toHaveLength(1);
    expect(response.result[0].id).toBe("e-1");
  });

  it("preserves sidecar application errors in fetchOutcomeEvidence", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonResponse({ error: { code: "not_found", message: "missing", retryable: false } }, 404),
    );

    await expect(fetchOutcomeEvidence("o-missing", "http://mcp")).rejects.toThrow();
    expect(bff.data.listOutcomeEvidence).not.toHaveBeenCalled();
  });
});

describe("alternatives local fallback", () => {
  it("reads alternatives, outcome pairs, existing solution, and job links locally when offline", async () => {
    vi.mocked(fetch).mockResolvedValue(offlineResponse());
    const alt = {
      id: "a-1",
      job_id: "j-1",
      name: "Renewal spreadsheet",
      kind: "manual" as const,
      notes: null,
      source_kind: "manual",
    };
    const link = {
      outcome_id: "o-1",
      alternative_id: "a-1",
      adequacy: 3,
      usage_n: 5,
      note: "Manual",
    };
    vi.mocked(bff.alternatives.list).mockResolvedValueOnce([alt]);
    vi.mocked(bff.alternatives.outcomeAlternatives).mockResolvedValueOnce([
      { alternative: alt, link },
    ]);
    vi.mocked(bff.alternatives.existingSolution).mockResolvedValueOnce("yes");
    vi.mocked(bff.alternatives.links).mockResolvedValueOnce([
      { outcome_id: "o-1", alternative: alt, link },
    ]);

    expect(await fetchAlternatives("j-1", "http://mcp")).toEqual([alt]);
    expect(await fetchOutcomeAlternatives("o-1", "http://mcp")).toEqual([
      { alternative: alt, link },
    ]);
    expect(await fetchExistingSolution("o-1", "http://mcp")).toBe("yes");
    expect(await fetchAlternativeLinks("j-1", "http://mcp")).toEqual([
      { outcome_id: "o-1", alternative: alt, link },
    ]);
  });

  it("writes alternatives and links locally marked pending when offline", async () => {
    vi.mocked(fetch).mockResolvedValue(offlineResponse());
    vi.mocked(bff.alternatives.add).mockResolvedValueOnce({
      id: "a-1",
      job_id: "j-1",
      name: "Renewal spreadsheet",
      kind: "manual",
      notes: null,
      source_kind: "manual",
    });
    vi.mocked(bff.alternatives.link).mockResolvedValueOnce({
      outcome_id: "o-1",
      alternative_id: "a-1",
      adequacy: 4,
      usage_n: null,
      note: null,
    });
    vi.mocked(bff.alternatives.unlink).mockResolvedValueOnce(undefined);
    vi.mocked(bff.alternatives.remove).mockResolvedValueOnce(undefined);

    expect(
      await addAlternative({ job_id: "j-1", name: "Renewal spreadsheet", kind: "manual" }, "http://mcp"),
    ).toMatchObject({ id: "a-1", pending: true });
    expect(
      await linkAlternative("o-1", { alternative_id: "a-1", adequacy: 4 }, "http://mcp"),
    ).toMatchObject({ alternative_id: "a-1", pending: true });
    expect(await unlinkAlternative("o-1", "a-1", "http://mcp")).toEqual({
      ok: true,
      pending: true,
    });
    expect(await deleteAlternative("a-1", "http://mcp")).toEqual({
      ok: true,
      pending: true,
    });
  });

  it("does not fall back for sidecar application errors on alternatives", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonResponse({ error: { code: "validation", message: "bad", retryable: false } }, 422),
    );

    await expect(
      addAlternative({ job_id: "j-1", name: "", kind: "manual" }, "http://mcp"),
    ).rejects.toThrow();
    expect(bff.alternatives.add).not.toHaveBeenCalled();
  });
});

describe("feedback mirror and reconciliation", () => {
  const saved = {
    id: "server-1",
    conversation_id: "c-1",
    message_id: "m-1",
    type: "positive" as const,
    comment: null,
    created_at: "2026-01-02T00:00:00Z",
  };
  const local = {
    ...saved,
    id: "feedback-m-1",
    type: "negative" as const,
    created_at: "2026-01-01T00:00:00Z",
  };

  it("mirrors a sidecar verdict locally so a reload can restore it", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse({ feedback: saved }));
    vi.mocked(bff.store.listFeedback).mockResolvedValueOnce([]);

    await expect(
      recordFeedback({
        conversation_id: "c-1",
        message_id: "m-1",
        type: "positive",
      }),
    ).resolves.toEqual(saved);
    expect(bff.store.putFeedback).toHaveBeenCalledWith({ ...saved, id: "feedback-m-1" });
  });

  it("replays a browser-only verdict to the sidecar when it returns", async () => {
    const replayed = { ...saved, conversation_id: "c-1", message_id: "m-1", type: "negative" as const };
    vi.mocked(fetch)
      .mockResolvedValueOnce(jsonResponse({ feedback: [] }))
      .mockResolvedValueOnce(jsonResponse({ feedback: replayed }));
    vi.mocked(bff.memory.listFeedback).mockResolvedValueOnce([local]);
    vi.mocked(bff.store.listFeedback).mockResolvedValueOnce([local]);

    await expect(listFeedback("c-1")).resolves.toEqual([replayed]);
    expect(fetch).toHaveBeenLastCalledWith(
      expect.stringContaining("/api/feedback"),
      expect.objectContaining({ method: "POST" }),
    );
    expect(bff.store.putFeedback).toHaveBeenCalledWith({ ...replayed, id: "feedback-m-1" });
  });

  it("mirrors a sidecar verdict during a list and keeps one local row", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse({ feedback: [saved] }));
    vi.mocked(bff.memory.listFeedback).mockResolvedValueOnce([]);
    vi.mocked(bff.store.listFeedback).mockResolvedValueOnce([]);

    await expect(listFeedback("c-1")).resolves.toEqual([saved]);
    expect(bff.store.putFeedback).toHaveBeenCalledWith({ ...saved, id: "feedback-m-1" });
  });

  it("returns the browser-only verdict when the sidecar is unreachable", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(offlineResponse());
    vi.mocked(bff.memory.listFeedback).mockResolvedValueOnce([local]);

    await expect(listFeedback("c-1")).resolves.toEqual([local]);
    expect(bff.store.putFeedback).not.toHaveBeenCalled();
  });

  it("clears mirrored feedback after successful sidecar clearMemory and deleteConversation", async () => {
    const other = { ...local, id: "feedback-m-9", conversation_id: "c-2", message_id: "m-9" };
    vi.mocked(fetch)
      .mockResolvedValueOnce(jsonResponse({ ok: true }))
      .mockResolvedValueOnce(jsonResponse({ ok: true }));
    vi.mocked(bff.store.listFeedback)
      .mockResolvedValueOnce([local, other])
      .mockResolvedValueOnce([local, other]);

    await expect(deleteConversation("c-1")).resolves.toEqual({ ok: true });
    expect(bff.store.deleteFeedback).toHaveBeenCalledWith("feedback-m-1");
    expect(bff.store.deleteFeedback).not.toHaveBeenCalledWith("feedback-m-9");

    await expect(clearMemory()).resolves.toEqual({ ok: true });
    expect(bff.store.deleteFeedback).toHaveBeenCalledWith("feedback-m-9");
  });

  it("reads local feedback directly when the local DataPort is active", async () => {
    setDataPort("local");
    vi.mocked(bff.memory.listFeedback).mockResolvedValueOnce([local]);

    await expect(listFeedback("c-1")).resolves.toEqual([local]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("serializes reconciliation with newer submissions so an older browser verdict cannot overwrite a newer rating", async () => {
    let releaseGet!: (response: Response) => void;
    const newer = {
      ...saved,
      type: "negative" as const,
      created_at: "2026-01-03T00:00:00Z",
    };
    const postedPayloads: Array<{ type: string }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith("/api/conversations/c-1/feedback")) {
          return new Promise<Response>((resolve) => {
            releaseGet = resolve;
          });
        }
        if (url.endsWith("/api/feedback")) {
          const parsed = JSON.parse(String(init?.body)) as { type: string };
          postedPayloads.push(parsed);
          return Promise.resolve(jsonResponse({ feedback: newer }));
        }
        return Promise.resolve(jsonResponse({}));
      }),
    );

    const localRows = [{ ...local, type: "positive" as const, created_at: "2026-01-01T00:00:00Z" }];
    vi.mocked(bff.memory.listFeedback).mockImplementation(async () => [...localRows]);
    vi.mocked(bff.store.listFeedback).mockImplementation(async () => [...localRows]);
    vi.mocked(bff.store.putFeedback).mockImplementation(async (entry) => {
      localRows.splice(0, localRows.length, entry);
    });

    const listPromise = listFeedback("c-1");
    await vi.waitFor(() => expect(releaseGet).toBeTypeOf("function"));

    // User submits a newer negative rating while listFeedback is pending.
    await recordFeedback({
      conversation_id: "c-1",
      message_id: "m-1",
      type: "negative",
    });

    // Now the stale GET finishes with [] (before the negative write existed).
    releaseGet(jsonResponse({ feedback: [] }));
    const restored = await listPromise;

    expect(restored).toEqual([{ ...newer, id: "feedback-m-1" }]);
    expect(localRows).toEqual([{ ...newer, id: "feedback-m-1" }]);
    expect(postedPayloads).toEqual([
      { conversation_id: "c-1", message_id: "m-1", type: "negative" },
    ]);
  });
});

describe("segments and strategy local fallback", () => {
  const segment = {
    id: "seg-1",
    job_id: "j-1",
    name: "the people working on the renewal, Complete the renewal",
    people: "the people working on the renewal",
    people_inferred: true,
    basis: "job_step_inference" as const,
    job_statement: "Renew contracts without manual rework",
    outcome_ids: ["o-1", "o-2"],
    verdict: "underserved" as const,
    rationale: "2 outcomes on Complete the renewal",
    confidence: 0.75,
    created_at: "2026-01-01T00:00:00Z",
  };
  const strategy = {
    id: "strat-1",
    kind: "differentiated" as const,
    segment_id: "seg-1",
    basis: "job_step_inference" as const,
    thesis: "Improve the existing product against the gap.",
    bets: ['Build against "Minimize the time" (o-1, score 16)'],
    rejected: [
      { kind: "disruptive" as const, why: "none of the 1 segment(s) is overserved" },
      { kind: "new_market" as const, why: "every outcome maps to a job already in the store" },
    ],
    created_at: "2026-01-01T00:00:00Z",
  };

  it("reads segments, reads strategy, and proposes strategy locally when the sidecar is offline", async () => {
    vi.mocked(fetch).mockResolvedValue(offlineResponse());
    vi.mocked(bff.data.listSegments).mockResolvedValueOnce([segment]);
    vi.mocked(bff.data.getStrategy).mockResolvedValueOnce(null);
    vi.mocked(bff.data.proposeStrategy).mockResolvedValueOnce(strategy);

    expect(await fetchSegments("http://mcp", "j-1")).toEqual([segment]);
    expect(bff.data.listSegments).toHaveBeenCalledWith("j-1");

    expect(await fetchStrategy("http://mcp")).toBeNull();
    expect(bff.data.getStrategy).toHaveBeenCalledTimes(1);

    expect(await proposeStrategy("http://mcp", "j-1")).toEqual(strategy);
    expect(bff.data.proposeStrategy).toHaveBeenCalledWith("j-1");
  });

  it("serves sidecar segments and strategy while the sidecar answers", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(jsonResponse([segment]))
      .mockResolvedValueOnce(jsonResponse(strategy))
      .mockResolvedValueOnce(jsonResponse(strategy));

    expect(await fetchSegments("http://mcp")).toEqual([segment]);
    expect(await fetchStrategy("http://mcp")).toEqual(strategy);
    expect(await proposeStrategy("http://mcp")).toEqual(strategy);
    expect(bff.data.listSegments).not.toHaveBeenCalled();
    expect(bff.data.getStrategy).not.toHaveBeenCalled();
    expect(bff.data.proposeStrategy).not.toHaveBeenCalled();
  });

  it("does not fall back for sidecar application errors when proposing a strategy", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonResponse({ error: { code: "validation", message: "No evidence", retryable: false } }, 422),
    );

    await expect(proposeStrategy("http://mcp", "j-1")).rejects.toThrow();
    expect(bff.data.proposeStrategy).not.toHaveBeenCalled();
  });
});
