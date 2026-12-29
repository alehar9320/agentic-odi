import type {
  CanvasData,
  ChatMessage,
  ChatStreamRequest,
  Job,
  Observation,
  ObservationCategory,
  Outcome,
} from "../../types";
import { asStudioError } from "../../api/studioApi";
import {
  JOB_STATEMENT_EXAMPLE,
  JOB_STATEMENT_FORMAT,
  toJobStatement,
} from "../../lib/jobStatement";
import { isEndpointConfigured } from "../../lib/modelEndpoint";
import { opportunityScore } from "../../lib/odi";
import { BffError, notFound } from "../errors";
import { newId } from "../id";
import type { LocalStore } from "../store/types";
import { LocalDataService } from "../data/localDataService";
import { LocalMemoryService } from "../memory/localMemoryService";
import { createSseParser, type RawSseEvent } from "../../api/sse";
import { detectBrowserModel } from "./browserModel";
import { needsConsent } from "./consent";
import {
  browserLlmRouter,
  type BrowserLlmRouter,
  type ResolvedRoute,
} from "./localRouter";

type Provider = "endpoint" | "browser" | "deterministic";

const DETERMINISTIC_PREFIX_RE = /^(?:add\s+job|add\s+outcome|remember)\b/i;
const DETERMINISTIC_BOARD_RE = /^(?:render|show)\b.*\b(?:board|landscape|opportunit)/i;

/**
 * Explicit imperative commands the local deterministic responder handles
 * directly on the IndexedDB canvas, even when a prose-only local LLM is ready.
 */
export function isDeterministicCommand(message: string): boolean {
  const trimmed = message.trim();
  if (!trimmed) {
    return false;
  }
  return DETERMINISTIC_PREFIX_RE.test(trimmed) || DETERMINISTIC_BOARD_RE.test(trimmed);
}

const TOOLS = [
  {
    name: "get_canvas",
    description: "Read the current ODI canvas: jobs, steps, and outcomes.",
    parameters: { type: "object", properties: {}, required: [] },
  },
  {
    name: "create_job",
    description:
      "Create a new Job-to-be-Done on the canvas. Write the name in the form " +
      `${JOB_STATEMENT_FORMAT}, e.g. "${JOB_STATEMENT_EXAMPLE}"; massage what the user said ` +
      "into that form instead of copying their sentence.",
    parameters: {
      type: "object",
      properties: {
        name: {
          type: "string",
          description: `Job-to-be-Done statement: ${JOB_STATEMENT_FORMAT}.`,
        },
        description: { type: "string", description: "Optional job description." },
      },
      required: ["name"],
    },
  },
  {
    name: "update_job",
    description: "Rename or describe an existing job.",
    parameters: {
      type: "object",
      properties: {
        job_id: { type: "string" },
        name: { type: "string" },
        description: { type: "string" },
      },
      required: ["job_id"],
    },
  },
  {
    name: "delete_job",
    description: "Delete a job and its steps and outcomes.",
    parameters: {
      type: "object",
      properties: { job_id: { type: "string" } },
      required: ["job_id"],
    },
  },
  {
    name: "add_step",
    description: "Add a step to a job.",
    parameters: {
      type: "object",
      properties: {
        job_id: { type: "string" },
        name: { type: "string" },
        order: { type: "integer", minimum: 0 },
      },
      required: ["job_id", "name", "order"],
    },
  },
  {
    name: "update_step",
    description: "Rename or reorder a step.",
    parameters: {
      type: "object",
      properties: {
        step_id: { type: "string" },
        name: { type: "string" },
        order: { type: "integer", minimum: 0 },
      },
      required: ["step_id"],
    },
  },
  {
    name: "delete_step",
    description: "Delete a step and its outcomes.",
    parameters: {
      type: "object",
      properties: { step_id: { type: "string" } },
      required: ["step_id"],
    },
  },
  {
    name: "add_outcome",
    description: "Add an outcome to a job with importance and satisfaction scores.",
    parameters: {
      type: "object",
      properties: {
        job_id: { type: "string" },
        statement: { type: "string" },
        importance: { type: "number", minimum: 1, maximum: 10 },
        satisfaction: { type: "number", minimum: 1, maximum: 10 },
        step_id: { type: "string" },
      },
      required: ["job_id", "statement"],
    },
  },
  {
    name: "update_outcome",
    description: "Update an outcome statement or scores.",
    parameters: {
      type: "object",
      properties: {
        outcome_id: { type: "string" },
        statement: { type: "string" },
        importance: { type: "number", minimum: 1, maximum: 10 },
        satisfaction: { type: "number", minimum: 1, maximum: 10 },
      },
      required: ["outcome_id"],
    },
  },
  {
    name: "delete_outcome",
    description: "Delete an outcome.",
    parameters: {
      type: "object",
      properties: { outcome_id: { type: "string" } },
      required: ["outcome_id"],
    },
  },
  {
    name: "compute_opportunity",
    description: "Compute an ODI opportunity score from importance and satisfaction.",
    parameters: {
      type: "object",
      properties: {
        importance: { type: "number", minimum: 1, maximum: 10 },
        satisfaction: { type: "number", minimum: 1, maximum: 10 },
      },
      required: ["importance", "satisfaction"],
    },
  },
  {
    name: "evaluate_outcome",
    description: "Read an outcome and its opportunity score.",
    parameters: {
      type: "object",
      properties: { outcome_id: { type: "string" } },
      required: ["outcome_id"],
    },
  },
  {
    name: "remember",
    description: "Propose an observation for the person to confirm.",
    parameters: {
      type: "object",
      properties: {
        category: {
          type: "string",
          enum: [
            "career",
            "opportunity",
            "business",
            "customer",
            "constraint",
            "decision",
            "stakeholder",
            "evidence",
            "preference",
            "other",
          ],
        },
        text: { type: "string" },
      },
      required: ["text"],
    },
  },
  {
    name: "render_ui",
    description: "Render a UI surface for the current answer.",
    parameters: {
      type: "object",
      properties: {
        surface: {
          type: "string",
          enum: ["opportunity-board", "outcome-card", "job-map"],
        },
        outcome_id: { type: "string" },
      },
      required: ["surface"],
    },
  },
] as const;

const TOOL_VERBS: Readonly<Record<string, string>> = {
  create: "create",
  add: "add",
  update: "change",
  delete: "delete",
};

/** One line the approval card can show, derived from the tool's own name. */
function describeConsequence(toolName: string): string {
  const [verb, ...rest] = toolName.split("_");
  const noun = rest.join(" ") || "canvas";
  return `${TOOL_VERBS[verb] ?? "change"} the ${noun}`;
}

interface ApprovalDecision {
  approved: boolean;
  reason: string;
}

function emit(event: RawSseEvent, onEvent: (event: RawSseEvent) => void): void {
  onEvent(event);
}

function toolEvent(name: string, status: string, preview?: string): RawSseEvent {
  return { event: "tool", data: { name, status, preview } };
}

function toolResultEvent(name: string, output: unknown): RawSseEvent {
  return { event: "tool_result", data: { name, output } };
}

interface ToolCall {
  id: string;
  type: string;
  name: string;
  arguments: string;
  argumentsObj: Record<string, unknown>;
  argumentsError?: string;
  output?: unknown;
}

export class ChatOrchestrator {
  private readonly pendingApprovals = new Map<
    string,
    (decision: ApprovalDecision) => void
  >();
  private approvalSeq = 0;

  constructor(
    private readonly store: LocalStore,
    private readonly data: LocalDataService,
    private readonly memory: LocalMemoryService,
    private readonly router: BrowserLlmRouter = browserLlmRouter,
  ) {}

  /**
   * Answer a paused acting call. Resolves the gate the stream is awaiting, so
   * the turn continues where it stopped. An id that is not waiting (already
   * answered, or from a reload that dropped the gate) reports `ok: false`
   * rather than pretending it landed.
   */
  resolveApproval(
    approvalId: string,
    approved: boolean,
    reason = "",
  ): { ok: boolean; id: string } {
    const settle = this.pendingApprovals.get(approvalId);
    if (!settle) {
      return { ok: false, id: approvalId };
    }
    this.pendingApprovals.delete(approvalId);
    settle({ approved, reason });
    return { ok: true, id: approvalId };
  }

  /** Wait for one decision. An aborted turn declines, so nothing runs after it. */
  private awaitApproval(
    approvalId: string,
    signal?: AbortSignal,
  ): Promise<ApprovalDecision> {
    return new Promise<ApprovalDecision>((resolve) => {
      const settle = (decision: ApprovalDecision): void => {
        signal?.removeEventListener("abort", onAbort);
        this.pendingApprovals.delete(approvalId);
        resolve(decision);
      };
      const onAbort = (): void => settle({ approved: false, reason: "Turn stopped." });
      if (signal?.aborted) {
        settle({ approved: false, reason: "Turn stopped." });
        return;
      }
      signal?.addEventListener("abort", onAbort);
      this.pendingApprovals.set(approvalId, settle);
    });
  }

  async stream(
    request: ChatStreamRequest,
    onEvent: (event: RawSseEvent) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    // The key is resolved before the provider is chosen: a web-only user's key
    // lives in this browser (#1285), and a turn that still carries the shipped
    // placeholder must not be mistaken for a keyless one until that is checked.
    const turn: ChatStreamRequest = {
      ...request,
      api_key: await this.apiKey(request),
    };
    const lastMessage = turn.messages[turn.messages.length - 1];
    const userMessage =
      lastMessage && lastMessage.role === "user" ? lastMessage : undefined;
    const isCmd = userMessage ? isDeterministicCommand(userMessage.content) : false;
    const hasEndpoint = isEndpointConfigured(turn);

    // If Chrome Built-in AI is available directly, keep router in sync even when
    // probeIdle() was not called first (e.g. in unit tests).
    if (!isCmd && !hasEndpoint && this.router.getSnapshot().activeTier === "deterministic") {
      if ((await detectBrowserModel()) === "available") {
        await this.router.probeIdle();
      }
    }

    const route: ResolvedRoute = this.router.resolveForTurn({
      hasEndpoint,
      endpointModel: turn.model,
      isDeterministicCmd: isCmd,
    });

    const provider: Provider =
      route.tier === "endpoint"
        ? "endpoint"
        : route.tier === "deterministic"
          ? "deterministic"
          : "browser";
    // "offline" is the sidecar's own word for an answer no model produced, so a
    // browser-only turn and a local turn are labeled the same way in the transcript.
    emit(
      {
        event: "status",
        data: { phase: provider === "deterministic" ? "offline" : "streaming" },
      },
      onEvent,
    );
    emit(
      {
        event: "tier",
        data: {
          tier: route.tier,
          label: route.label,
          model: route.model,
          reason: route.reason,
        },
      },
      onEvent,
    );

    const conversation = await this.ensureConversation(request.conversation_id);
    emit({ event: "conversation", data: { id: conversation.id } }, onEvent);

    if (userMessage) {
      await this.memory.appendTurn(
        conversation.id,
        "user",
        userMessage.content,
        userMessage.id,
        userMessage.parentId,
      );
    }

    if (provider === "endpoint") {
      await this.streamEndpoint(turn, conversation, onEvent, signal);
    } else if (provider === "browser") {
      await this.streamBrowserModel(turn, route, userMessage, conversation.id, onEvent, signal);
    } else {
      if (!isCmd && !hasEndpoint) {
        this.router.notifyUserPromptIntent();
      }
      await this.streamDeterministic(
        userMessage,
        onEvent,
        conversation.id,
        request.assistant_id ?? newId(),
        userMessage?.id ?? null,
      );
    }
  }

  /** The key this turn sends: the browser's own when the request carries none. */
  private async apiKey(request: ChatStreamRequest): Promise<string> {
    try {
      // Loaded only when a turn asks for one, so the store and `idb` stay off
      // the cold-start path the way the settings field already keeps them.
      const { modelKeyFor } = await import("../secrets");
      return await modelKeyFor(request);
    } catch {
      // No usable browser storage: answer locally rather than fail the turn.
      return request.api_key;
    }
  }

  private async ensureConversation(
    conversationId: string | undefined | null,
  ): Promise<StoredConversationLike> {
    if (conversationId) {
      const existing = await this.store.getConversation(conversationId);
      if (existing) {
        return existing;
      }
    }
    const latest = await this.memory.latestConversation();
    if (latest.conversation) {
      return latest.conversation;
    }
    return this.memory.createConversation();
  }

  private async streamBrowserModel(
    request: ChatStreamRequest,
    route: ResolvedRoute,
    userMessage: ChatMessage | undefined,
    conversationId: string,
    onEvent: (event: RawSseEvent) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    const prompt = userMessage?.content ?? "";
    const canvas = await this.data.fetchCanvas();
    const workspaceSummary = [
      `Jobs (${canvas.jobs.length}): ${canvas.jobs.map((j) => j.name).join(", ") || "none"}.`,
      `Outcomes (${canvas.outcomes.length}): ${
        canvas.outcomes
          .slice(0, 10)
          .map((o) => `${o.statement} (score=${o.opportunity_score ?? "unscored"})`)
          .join("; ") || "none"
      }.`,
    ]
      .join("\n")
      .slice(0, 1500);

    const systemPrompt = [
      "You are the Agentic ODI assistant running locally in the user's browser.",
      "Follow Outcome-Driven Innovation (ODI): anchor on Jobs-to-be-Done, measurable Desired Outcomes, and Opportunity Scores (Importance + max(Importance - Satisfaction, 0)).",
      `You cannot mutate the canvas directly; if the user wants to add a job or outcome, tell them to use “add job <Job-to-be-Done>” or “add outcome <statement> importance N satisfaction N”. A Job-to-be-Done is written ${JOB_STATEMENT_FORMAT} — e.g. “${JOB_STATEMENT_EXAMPLE}” — so massage what the user said into that form instead of copying it.`,
      "Never fabricate customer quotes, scores, or outcomes. Only cite records present in the workspace:",
      workspaceSummary,
    ].join("\n");

    const history = request.messages
      .slice(0, -1)
      .filter(
        (m): m is ChatMessage & { role: "user" | "assistant" } =>
          m.role === "user" || m.role === "assistant",
      )
      .slice(-8)
      .map((m) => ({ role: m.role, content: m.content }));

    let emittedAny = false;
    try {
      const reply = await this.router.streamLocal(route.tier, {
        systemPrompt,
        history,
        prompt,
        signal,
        onDelta: (delta) => {
          emittedAny = true;
          emit({ event: "delta", data: { text: delta } }, onEvent);
        },
      });
      if (!reply) {
        emit({ event: "status", data: { phase: "offline" } }, onEvent);
        await this.streamDeterministic(
          userMessage,
          onEvent,
          conversationId,
          request.assistant_id ?? newId(),
          userMessage?.id ?? null,
        );
        return;
      }
      const assistantId = request.assistant_id ?? crypto.randomUUID();
      const userMessageId = userMessage?.id ?? null;
      await this.memory.appendTurn(
        conversationId,
        "assistant",
        reply,
        assistantId,
        userMessageId,
      );
      emit({ event: "message", data: { content: reply } }, onEvent);
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") {
        throw error;
      }
      if (!emittedAny) {
        emit({ event: "status", data: { phase: "offline" } }, onEvent);
        await this.streamDeterministic(
          userMessage,
          onEvent,
          conversationId,
          request.assistant_id ?? newId(),
          userMessage?.id ?? null,
        );
        return;
      }
      emit({ event: "error", data: { error: asStudioError(error) } }, onEvent);
    }
  }

  private async streamDeterministic(
    userMessage: ChatMessage | undefined,
    onEvent: (event: RawSseEvent) => void,
    conversationId: string,
    assistantMessageId: string,
    userMessageId: string | null,
  ): Promise<void> {
    const message = userMessage ? userMessage.content : "";
    const canvas = await this.data.fetchCanvas();
    emit(toolEvent("get_canvas", "running"), onEvent);
    const reply = await this.executeDeterministicCommand(message, canvas, onEvent);
    emit(toolEvent("get_canvas", "ok"), onEvent);
    if (reply) {
      await this.memory.appendTurn(
        conversationId,
        "assistant",
        reply,
        assistantMessageId,
        userMessageId,
      );
      emit({ event: "message", data: { content: reply } }, onEvent);
    }
  }

  private async executeDeterministicCommand(
    message: string,
    canvas: CanvasData,
    onEvent: (event: RawSseEvent) => void,
  ): Promise<string> {
    const trimmed = message.trim();
    const lower = trimmed.toLowerCase();

    if (lower.startsWith("add job")) {
      const stated = trimmed.replace(/^add job\s+/i, "").trim().replace(/^["“]|["”]$/g, "");
      const job = await this.addJobNamed(stated, onEvent);
      if (!job) {
        const reply = "Please tell me the job name.";
        emit({ event: "delta", data: { text: reply } }, onEvent);
        return reply;
      }
      const reply = `Job “${job.name}” created.`;
      emit({ event: "delta", data: { text: reply } }, onEvent);
      return reply;
    }

    if (lower.startsWith("add outcome")) {
      const rest = trimmed.replace(/^add outcome\s+/i, "").trim();
      const match = rest.match(/^(.+?)(?:\s+importance\s+(\d+(?:\.\d+)?))?(?:\s+satisfaction\s+(\d+(?:\.\d+)?))?$/);
      if (!match) {
        const reply = "Say “add outcome <statement> importance N satisfaction N”.";
        emit({ event: "delta", data: { text: reply } }, onEvent);
        return reply;
      }
      const statement = match[1].trim().replace(/^["“]|["”]$/g, "");
      const importance = match[2] ? Number(match[2]) : 5;
      const satisfaction = match[3] ? Number(match[3]) : 5;
      const job = canvas.jobs[0];
      if (!job) {
        const reply = "Add a job first, then I can capture an outcome.";
        emit({ event: "delta", data: { text: reply } }, onEvent);
        return reply;
      }
      const outcome = await this.data.addOutcome({
        job_id: job.id,
        statement,
        importance,
        satisfaction,
      });
      emit(toolEvent("add_outcome", "running", statement), onEvent);
      emit(toolEvent("add_outcome", "ok", JSON.stringify(outcome)), onEvent);
      emit({ event: "canvas_dirty", data: {} }, onEvent);
      const reply = `Outcome captured: “${outcome.statement}” (opportunity ${outcome.opportunity_score ?? 0}).`;
      emit({ event: "delta", data: { text: reply } }, onEvent);
      return reply;
    }

    if (lower.startsWith("remember")) {
      const text = trimmed.replace(/^remember\b\s*/i, "").trim();
      if (!text) {
        const reply = "What would you like me to remember?";
        emit({ event: "delta", data: { text: reply } }, onEvent);
        return reply;
      }
      const observation = await this.memory.addObservation({
        kind: "other",
        text,
      });
      emit(toolEvent("remember", "running", text.slice(0, 60)), onEvent);
      emit(toolEvent("remember", "ok", JSON.stringify(observation)), onEvent);
      emit({ event: "memory", data: { observation } }, onEvent);
      const reply = "Noted. Confirm it if I got it right.";
      emit({ event: "delta", data: { text: reply } }, onEvent);
      return reply;
    }

    if (lower.includes("render") || lower.includes("board") || lower.includes("show")) {
      const outcomes = canvas.outcomes.slice(0, 12);
      if (!outcomes.length) {
        const reply = "Add an outcome first, then I can render the opportunity board.";
        emit({ event: "delta", data: { text: reply } }, onEvent);
        return reply;
      }
      emit(toolEvent("render_ui", "running", "opportunity-board"), onEvent);
      const board = this.renderOpportunityBoard(outcomes);
      emit(
        {
          event: "ui",
          data: { id: `ui-board-${canvas.outcomes.length}`, spec: board },
        },
        onEvent,
      );
      emit(toolEvent("render_ui", "ok", "opportunity-board"), onEvent);
      const reply = "Here is your opportunity board, ranked by ODI opportunity score.";
      emit({ event: "delta", data: { text: reply } }, onEvent);
      return reply;
    }

    const isQuestion =
      trimmed.endsWith("?") ||
      /^(what|why|how|who|when|where|can|does|is|are|do)\b/i.test(trimmed);
    if (
      canvas.jobs.length === 0 &&
      !isDeterministicCommand(trimmed) &&
      !isQuestion &&
      trimmed.split(/\s+/).filter(Boolean).length >= 2
    ) {
      const job = await this.addJobNamed(trimmed, onEvent);
      if (job) {
        const reply = `Saved “${job.name}” as your first job. Next: add a step or capture an outcome when you're ready.`;
        emit({ event: "delta", data: { text: reply } }, onEvent);
        return reply;
      }
    }

    const jobs = canvas.jobs.length;
    const steps = canvas.steps.length;
    const outcomes = canvas.outcomes.length;
    const scored = canvas.outcomes.filter((o) => o.opportunity_score !== null);
    const top = scored
      .slice()
      .sort((a, b) => (b.opportunity_score ?? 0) - (a.opportunity_score ?? 0))
      .slice(0, 3);
    const lines: string[] = [
      `Your canvas has ${jobs} job${jobs !== 1 ? "s" : ""}, ${steps} step${
        steps !== 1 ? "s" : ""
      }, and ${outcomes} outcome${outcomes !== 1 ? "s" : ""}.`,
    ];
    if (top.length) {
      lines.push(
        "Top opportunities: " +
          top.map((o) => `"${o.statement}" (${o.opportunity_score ?? 0})`).join("; "),
      );
    }
    lines.push(
      "Try: “add job Onboard customers”, “add outcome Reduce setup time importance 8 satisfaction 3”, or “remember the customer hates long setup.”",
    );
    const content = lines.join("\n");
    emit({ event: "delta", data: { text: content } }, onEvent);
    return content;
  }

  private async addJobNamed(
    stated: string,
    onEvent: (event: RawSseEvent) => void,
  ): Promise<Job | null> {
    const name = toJobStatement(stated);
    if (!name) {
      return null;
    }
    const job = await this.data.createJob({ name });
    emit(toolEvent("create_job", "running", name), onEvent);
    emit(toolEvent("create_job", "ok", JSON.stringify(job)), onEvent);
    emit({ event: "canvas_dirty", data: {} }, onEvent);
    return job;
  }

  private renderOpportunityBoard(outcomes: Outcome[]): Record<string, unknown> {
    const boardOutcomes = outcomes.map((o) => ({
      id: o.id,
      statement: o.statement ?? "",
      importance: o.importance ?? 0,
      satisfaction: o.satisfaction ?? 0,
      opportunityScore: o.opportunity_score ?? 0,
    }));
    return {
      type: "opportunity-board",
      props: {
        title: "Opportunity board",
        outcomes: boardOutcomes,
      },
    };
  }

  private async streamEndpoint(
    request: ChatStreamRequest,
    conversation: StoredConversationLike,
    onEvent: (event: RawSseEvent) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    let assistantTurn: string;
    // A saved address the browser cannot reach — mixed-content blocked, refused by
    // CORS, a laptop moved off the network its Ollama lives on — should not cost the
    // person the answer they asked for. Nothing may have reached the transcript or the
    // canvas yet, so a failure that early is answered locally instead of reported.
    let started = false;
    const watched = (event: RawSseEvent): void => {
      if (
        event.event === "delta" ||
        event.event === "message" ||
        event.event === "tool_result"
      ) {
        started = true;
      }
      onEvent(event);
    };

    try {
      const history: Array<Record<string, unknown>> = [
        {
          role: "system",
          content:
            "You are a helpful ODI assistant. Use the tools to read and update the local canvas. " +
            "When the user asks to show something, prefer render_ui with a supported surface. " +
            "Keep answers short and practical.",
        },
      ];
      for (const message of request.messages) {
        if (message.role === "notice") {
          continue;
        }
        history.push({ role: message.role, content: message.content });
      }

      const first = await this.callOpenAI(
        request,
        history,
        TOOLS,
        true,
        watched,
        signal,
      );
      if (first.toolCalls.length) {
        await this.executeToolCalls(
          first.toolCalls,
          watched,
          request.approvals === true,
          signal,
        );
        const second = await this.callOpenAI(
          request,
          [
            ...history,
            { role: "assistant", content: null, tool_calls: first.toolCalls },
            ...first.toolCalls.map((call) => ({
              role: "tool",
              tool_call_id: call.id,
              content: JSON.stringify(call.output),
            })),
          ],
          TOOLS,
          true,
          watched,
          signal,
        );
        assistantTurn = second.content;
      } else {
        assistantTurn = first.content;
      }
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") {
        throw error;
      }
      if (started) {
        // Some of the answer, or some of the work, is already in front of them.
        emit({ event: "error", data: { error: asStudioError(error) } }, onEvent);
        return;
      }
      if (error instanceof BffError && error.studioError.code === "provider_error") {
        // The endpoint answered — badly. A rejected key or a model that does not exist
        // is a thing the person can fix, so it gets said rather than hidden behind a
        // local draft that looks like a reply from the model they asked for.
        emit({ event: "error", data: { error: asStudioError(error) } }, onEvent);
        return;
      }
      // The request never left the browser: mixed content blocked, CORS refused, a
      // laptop off the network its model lives on. Their question is still worth an
      // answer, and the local responder has one.
      emit({ event: "status", data: { phase: "offline" } }, onEvent);
      const lastMessage = request.messages[request.messages.length - 1];
      const userMessage =
        lastMessage && lastMessage.role === "user" ? lastMessage : undefined;
      await this.streamDeterministic(
        userMessage,
        onEvent,
        conversation.id,
        request.assistant_id ?? newId(),
        userMessage?.id ?? null,
      );
      return;
    }

    if (assistantTurn) {
      const assistantId = request.assistant_id ?? crypto.randomUUID();
      const userMessageId =
        request.messages[request.messages.length - 1]?.id ?? null;
      await this.memory.appendTurn(
        conversation.id,
        "assistant",
        assistantTurn,
        assistantId,
        userMessageId,
      );
      emit({ event: "delta", data: { text: assistantTurn } }, onEvent);
      emit({ event: "message", data: { content: assistantTurn } }, onEvent);
    }
  }

  private async callOpenAI(
    request: {
      base_url: string;
      api_key: string;
      model: string;
    },
    messages: Array<Record<string, unknown>>,
    tools: readonly (typeof TOOLS)[number][],
    stream: boolean,
    onEvent: (event: RawSseEvent) => void,
    signal?: AbortSignal,
  ): Promise<{ content: string; toolCalls: ToolCall[] }> {
    const url = `${request.base_url.replace(/\/$/, "")}/chat/completions`;
    const body: Record<string, unknown> = {
      model: request.model,
      messages,
      stream,
    };
    if (tools.length) {
      body.tools = tools;
      body.tool_choice = "auto";
    }

    const response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "text/event-stream",
        // A private server with no key needs no header; "Bearer " alone makes
        // some local runtimes reject the request.
        ...(request.api_key ? { Authorization: `Bearer ${request.api_key}` } : {}),
      },
      body: JSON.stringify(body),
      signal,
    });

    if (!response.ok || !response.body) {
      let detail: string | undefined;
      try {
        const parsed = (await response.json()) as {
          error?: { message?: string };
        };
        detail = parsed.error?.message;
      } catch {
        /* ignore */
      }
      throw new BffError(
        "provider_error",
        detail || `Model endpoint returned ${response.status}.`,
        { retryable: true },
      );
    }

    const content: string[] = [];
    const toolCalls: Map<number, ToolCall> = new Map();
    let finished = false;
    const parser = createSseParser();

    const processProviderEvent = (event: RawSseEvent): void => {
      const chunk = event.data as Record<string, unknown>;
      const choices = chunk.choices as Array<Record<string, unknown>> | undefined;
      const choice = choices?.[0];
      const delta = choice?.delta as Record<string, unknown> | undefined;
      if (delta && typeof delta.content === "string" && stream) {
        content.push(delta.content);
        emit({ event: "delta", data: { text: delta.content } }, onEvent);
      }
      const calls = delta?.tool_calls as
        | Array<Record<string, unknown>>
        | undefined;
      if (calls) {
        for (const call of calls) {
          const index = Number(call.index);
          let existing = toolCalls.get(index);
          if (!existing) {
            existing = {
              id: String(call.id ?? ""),
              type: String(call.type ?? "function"),
              name: String(
                (call.function as Record<string, unknown> | undefined)?.name ?? "",
              ),
              arguments: "",
              argumentsObj: {},
            };
            toolCalls.set(index, existing);
          }
          const args = String(
            (call.function as Record<string, unknown> | undefined)?.arguments ?? "",
          );
          existing.arguments += args;
        }
      }
      if (choice?.finish_reason) {
        finished = true;
      }
    };

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    for (;;) {
      if (finished || (signal && signal.aborted)) {
        break;
      }
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      for (const event of parser.push(decoder.decode(value, { stream: true }))) {
        processProviderEvent(event);
        if (finished) {
          break;
        }
      }
    }
    if (!finished && !(signal && signal.aborted)) {
      // The provider closed without a final blank line: flush the decoder
      // and the parser so the last chunk is not lost.
      for (const event of [...parser.push(decoder.decode()), ...parser.end()]) {
        processProviderEvent(event);
        if (finished) {
          break;
        }
      }
    }

    for (const call of toolCalls.values()) {
      try {
        const parsed: unknown = JSON.parse(call.arguments || "{}");
        if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
          call.argumentsError = "tool arguments must be a JSON object";
        } else {
          call.argumentsObj = parsed as Record<string, unknown>;
        }
      } catch (error) {
        call.argumentsError = `malformed tool arguments JSON: ${
          error instanceof Error ? error.message : String(error)
        }`;
      }
    }

    return {
      content: content.join(""),
      toolCalls: [...toolCalls.values()].filter((call) => call.name),
    };
  }

  private async executeToolCalls(
    calls: ToolCall[],
    onEvent: (event: RawSseEvent) => void,
    approvals = false,
    signal?: AbortSignal,
  ): Promise<void> {
    for (const call of calls) {
      // A malformed call never executes -- not even with the empty arguments
      // it used to collapse to. The error rides back as this call's tool
      // result so the model can retry with well-formed JSON next round.
      if (call.argumentsError) {
        const denial = `Error calling ${call.name}: ${call.argumentsError}`;
        call.output = { error: denial };
        emit(toolEvent(call.name, "error", denial), onEvent);
        emit(toolResultEvent(call.name, call.output), onEvent);
        continue;
      }
      // Fail closed when the turn opted into approvals: an acting tool waits
      // for a person. The gate is announced before it is awaited -- a client
      // cannot answer a question it was never sent -- and the turn resumes on
      // the stream it came from.
      if (approvals && needsConsent(call.name)) {
        const approvalId = `ap-${++this.approvalSeq}`;
        const consequence = describeConsequence(call.name);
        emit(
          {
            event: "approval",
            data: {
              id: approvalId,
              tool_call_id: call.id,
              name: call.name,
              arguments: call.argumentsObj,
              prompt: `Allow the assistant to ${consequence}?`,
              consequence,
            },
          },
          onEvent,
        );
        const decision = await this.awaitApproval(approvalId, signal);
        if (!decision.approved) {
          const denial =
            `Approval declined for ${call.name}: nothing was changed.` +
            (decision.reason ? ` ${decision.reason}` : "");
          call.output = { error: denial };
          emit(toolEvent(call.name, "declined", denial), onEvent);
          emit(toolResultEvent(call.name, call.output), onEvent);
          continue;
        }
      }
      emit(toolEvent(call.name, "running"), onEvent);
      let output: unknown;
      let canvasDirty = false;
      let observation: Observation | undefined;

      try {
        switch (call.name) {
          case "get_canvas": {
            const canvas = await this.data.fetchCanvas();
            output = {
              jobs: canvas.jobs.length,
              steps: canvas.steps.length,
              outcomes: canvas.outcomes.length,
            };
            break;
          }
          case "create_job": {
            const job = await this.data.createJob({
              name: toJobStatement(String(call.argumentsObj.name ?? "")),
              description: String(call.argumentsObj.description ?? ""),
            });
            output = job;
            canvasDirty = true;
            break;
          }
          case "update_job": {
            const job = await this.data.updateJob(String(call.argumentsObj.job_id), {
              name: call.argumentsObj.name as string | undefined,
              description: call.argumentsObj.description as string | undefined,
            });
            output = job;
            canvasDirty = true;
            break;
          }
          case "delete_job": {
            await this.data.deleteJob(String(call.argumentsObj.job_id));
            output = { deleted: call.argumentsObj.job_id };
            canvasDirty = true;
            break;
          }
          case "add_step": {
            const step = await this.data.addStep({
              job_id: String(call.argumentsObj.job_id),
              name: String(call.argumentsObj.name ?? ""),
              order: Number(call.argumentsObj.order ?? 0),
            });
            output = step;
            canvasDirty = true;
            break;
          }
          case "update_step": {
            const step = await this.data.updateStep(String(call.argumentsObj.step_id), {
              name: call.argumentsObj.name as string | undefined,
              order: call.argumentsObj.order as number | undefined,
            });
            output = step;
            canvasDirty = true;
            break;
          }
          case "delete_step": {
            await this.data.deleteStep(String(call.argumentsObj.step_id));
            output = { deleted: call.argumentsObj.step_id };
            canvasDirty = true;
            break;
          }
          case "add_outcome": {
            const outcome = await this.data.addOutcome({
              job_id: String(call.argumentsObj.job_id),
              statement: String(call.argumentsObj.statement ?? ""),
              importance: Number(call.argumentsObj.importance),
              satisfaction: Number(call.argumentsObj.satisfaction),
              step_id: call.argumentsObj.step_id as string | undefined,
            });
            output = outcome;
            canvasDirty = true;
            break;
          }
          case "update_outcome": {
            const outcome = await this.data.updateOutcome(
              String(call.argumentsObj.outcome_id),
              {
                statement: call.argumentsObj.statement as string | undefined,
                importance: call.argumentsObj.importance as number | undefined,
                satisfaction: call.argumentsObj.satisfaction as number | undefined,
              },
            );
            output = outcome;
            canvasDirty = true;
            break;
          }
          case "delete_outcome": {
            await this.data.deleteOutcome(String(call.argumentsObj.outcome_id));
            output = { deleted: call.argumentsObj.outcome_id };
            canvasDirty = true;
            break;
          }
          case "compute_opportunity": {
            const importance = Number(call.argumentsObj.importance);
            const satisfaction = Number(call.argumentsObj.satisfaction);
            output = {
              score: opportunityScore(importance, satisfaction),
            };
            break;
          }
          case "evaluate_outcome": {
            const outcome = await this.store.getOutcome(
              String(call.argumentsObj.outcome_id),
            );
            if (!outcome) {
              throw notFound("Outcome", String(call.argumentsObj.outcome_id));
            }
            output = outcome;
            break;
          }
          case "remember": {
            observation = await this.memory.addObservation({
              kind:
                (call.argumentsObj.category as ObservationCategory) ?? "other",
              text: String(call.argumentsObj.text ?? ""),
            });
            output = observation;
            break;
          }
          case "render_ui": {
            const surface = String(call.argumentsObj.surface ?? "opportunity-board");
            const outcomeId = call.argumentsObj.outcome_id as string | undefined;
            const spec = this.renderUiSpec(surface, outcomeId);
            output = { surface, spec };
            emit({ event: "ui", data: { id: `ui-${Date.now()}`, spec } }, onEvent);
            break;
          }
          default: {
            output = { error: `Unknown tool: ${call.name}` };
          }
        }
      } catch (error) {
        output = { error: asStudioError(error) };
      }

      call.output = output;
      emit(toolEvent(call.name, "ok"), onEvent);
      emit(toolResultEvent(call.name, output), onEvent);
      if (canvasDirty) {
        emit({ event: "canvas_dirty", data: {} }, onEvent);
      }
      if (observation) {
        emit({ event: "memory", data: { observation } }, onEvent);
      }
    }
  }

  private renderUiSpec(
    surface: string,
    outcomeId?: string,
  ): Record<string, unknown> {
    if (surface === "outcome-card") {
      return {
        type: "outcome-card",
        props: {
          id: outcomeId ?? "",
          statement: "",
          importance: 0,
          satisfaction: 0,
          opportunityScore: 0,
        },
      };
    }
    return {
      type: "stack",
      props: { direction: "vertical", gap: "md" },
      children: [],
    };
  }
}

interface StoredConversationLike {
  id: string;
  title: string | null;
  created_at: string;
  updated_at: string;
}
