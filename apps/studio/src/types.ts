import type { RecordKind } from "./lib/records";
import type { UiCatalogManifest, UiNode } from "./ui/protocol";

export interface Job {
  id: string;
  name?: string;
  description?: string;
  /** True while the write is queued locally and the sidecar has not acknowledged it. */
  pending?: boolean;
  /** True when the sidecar rejected a queued write with 409 Conflict. */
  conflict?: boolean;
}

export interface Step {
  id?: string;
  job_id?: string;
  name?: string;
  order?: number;
  stage?: string | null;
  /** True while the write is queued locally and the sidecar has not acknowledged it. */
  pending?: boolean;
  /** True when the sidecar rejected a queued write with 409 Conflict. */
  conflict?: boolean;
}

/** A question put to the person that they did not answer, and why not. */
export interface ClaimSkip {
  question: string;
  reason?: string;
}

/**
 * The questions behind a score. `verified` arrives derived from the core model —
 * a check is verified when at least one question was answered — so a card must
 * read it rather than compare the lists itself.
 */
export interface ClaimCheck {
  asked?: string[];
  answers?: string[];
  skips?: ClaimSkip[];
  verified?: boolean;
}

export interface OutcomeAlignment {
  /** Which V2MOM list the objective lives in: "method" or "measure". */
  field: string;
  /** Frozen content key for the objective text, computed when the link was made. */
  key: string;
  /** The objective text as it read when the link was made. */
  text: string;
}

export interface Outcome {
  id?: string;
  job_id?: string;
  /** The step the outcome was measured under, when the server links one. */
  step_id?: string | null;
  statement?: string;
  /** The study wave this outcome was measured in, or null for a row predating studies. */
  study_id?: string | null;
  importance?: number | null;
  satisfaction?: number | null;
  opportunity_score?: number | null;
  importance_n?: number | null;
  satisfaction_n?: number | null;
  score_method?: "estimate" | "survey" | "import";
  opportunity_low?: number | null;
  opportunity_high?: number | null;
  interval_n?: number | null;
  interval_seed?: number | null;
  interval_confidence_level?: number | null;
  interval_computed_at?: string | null;
  claim_check?: ClaimCheck | null;
  theme_ids?: string[];
  evidence?: string;
  telemetry?: string;
  /** The V2MOM methods and measures this outcome advances. Empty means the outcome is unlinked. */
  trace?: OutcomeAlignment[];
  /** True while the write is queued locally and the sidecar has not acknowledged it. */
  pending?: boolean;
  /** True when the sidecar rejected a queued write with 409 Conflict. */
  conflict?: boolean;
}

/**
 * A stored band and the provenance it was recorded with (B3.2). `band` is null
 * when the score carries no band at all — an estimate or an unscored outcome —
 * which is a distinct state from a zero-width band. `stale` marks a band whose
 * score a later snapshot moved, so a consumer never presents it as current.
 */
export interface OutcomeInterval {
  outcome_id: string;
  band: {
    low: number;
    high: number;
    n: number;
    confidence_level: number;
    seed: number | null;
    method: string;
    computed_at: string;
    stale: boolean;
  } | null;
}

/**
 * The paired survey inputs a stored band was reproduced from (B3.1). `inputs`
 * is null when no input set is retained — a legacy or aggregate-only outcome —
 * which is a distinct state from a retained set and never an empty list that
 * would read as zero responses. Each entry carries only an opaque per-pair
 * token and the two numbers, so the shape is de-identified.
 */
export interface OutcomeInputs {
  outcome_id: string;
  inputs: {
    respondent_id: string;
    importance: number;
    satisfaction: number;
  }[] | null;
}

/**
 * What a customer uses today for one Job (M2-07). `kind` is one of product,
 * service, workaround, manual, nothing — a `nothing` row is real evidence for a
 * new-market bet, not an absent record.
 */
export interface Alternative {
  id?: string;
  job_id?: string;
  name?: string;
  kind?: "product" | "service" | "workaround" | "manual" | "nothing";
  notes?: string | null;
  source_kind?: string;
}

/** A customer's own adequacy rating of one alternative against one outcome (M2-07). */
export interface AlternativeLink {
  outcome_id: string;
  alternative_id: string;
  adequacy: number;
  usage_n?: number | null;
  note?: string | null;
}

/** An alternative paired with the adequacy link that rates it for one outcome. */
export interface OutcomeAlternative {
  alternative: Alternative;
  link: AlternativeLink;
}

/**
 * One recorded alternative with the outcome it rates (M2-07.2). The landscape
 * facet reads a whole job in one call rather than one request per outcome.
 */
export interface OutcomeAlternativeLink {
  outcome_id: string;
  alternative: Alternative;
  link: AlternativeLink;
}

/**
 * Whether an existing solution is recorded for an outcome (M2-07). `yes` means
 * a solution is recorded; `no_linked_nothing` means we asked and the customer
 * uses nothing today; `no_link_at_all` means we have not asked. Only `yes`
 * means a solution exists — an empty inventory is never evidence.
 */
export type ExistingSolution = "yes" | "no_linked_nothing" | "no_link_at_all";

export interface Evidence {
  id: string;
  source_name?: string;
  source_kind?: string;
  item_type?: string;
  name?: string;
  content?: string;
  /** Deep link back to the record in the tool that holds it, when it has one. */
  url?: string | null;
  job_id?: string | null;
  step_id?: string | null;
  outcome_id?: string | null;
  /** True while the write is queued locally and the sidecar has not acknowledged it. */
  pending?: boolean;
  /** True when the sidecar rejected a queued write with 409 Conflict. */
  conflict?: boolean;
  /** Whether the person confirmed the record (`verified`) or merely asserted it
   * (`claimed`). Promotion discounts claimed inputs; core defaults to `claimed`. */
  confidence?: "verified" | "claimed";
}

export interface Thesis {
  id: string;
  outcome_id: string;
  job_id?: string;
  statement: string;
  rationale: string;
  importance: number | null;
  satisfaction: number | null;
  opportunity_score: number | null;
  created_at: string;
  updated_at?: string;
}

export type SegmentVerdict = "underserved" | "overserved" | "appropriately_served";

/**
 * Stage 5's segment: a group of people and the job they are doing, scoped to a
 * job and evidenced by outcomes. `verdict` is null when an outcome in the group
 * has no score — the studio reports that as "not enough signal" rather than
 * guessing. No demographic field exists here by design.
 *
 * `people_inferred` is the provenance of the group itself: true when `people`
 * was derived from the outcomes rather than supplied. `basis` (#475) names what
 * the group actually rests on: `job_step_inference` for a hypothesis grouped by
 * job step, `research_evidence` only when every outcome carries a stored,
 * non-fixture evidence row and the people were supplied. Core derives it; no
 * surface re-derives it here, and an absent value reads as the inference default.
 */
export type SegmentBasis = "job_step_inference" | "research_evidence";

export interface Segment {
  id: string;
  job_id?: string | null;
  name: string;
  people: string;
  people_inferred?: boolean;
  basis?: SegmentBasis;
  job_statement: string;
  outcome_ids: string[];
  verdict?: SegmentVerdict | null;
  rationale: string;
  confidence: number;
  created_at: string;
}

/**
 * A study is one named pass over a job. `wave` is the pass number, from 1:
 * opening the same study again is a new wave, not a second copy. `closed_at` is
 * set only once the study is closed, and `method_notes` is the researcher's own
 * account of how the pass was run, when they have given it.
 */
export type StudyStatus = "planned" | "fielding" | "closed";
export interface Theme {
  id: string;
  job_id?: string | null;
  parent_id?: string | null;
  name: string;
  description?: string | null;
  ordinal: number;
}


export interface Study {
  id: string;
  job_id: string;
  name: string;
  wave: number;
  status: StudyStatus;
  opened_at: string;
  closed_at?: string | null;
  method_notes?: string | null;
}

/** One recorded model run against a wave. A missing half is `null`, never 0. */
export interface StudyUsage {
  id: string;
  study_id: string;
  model: string;
  provider: string;
  input_tokens: number | null;
  output_tokens: number | null;
  duration_ms: number | null;
  turn_id: string | null;
  created_at: string;
}

/** Totals that are only reported when every run carries both token halves. */
export interface StudyUsageTotals {
  runs: number;
  input_tokens: number | null;
  output_tokens: number | null;
  complete: boolean;
}

export interface StudyUsageReport {
  records: StudyUsage[];
  totals: StudyUsageTotals;
}

export type StrategyKind = "differentiated" | "disruptive" | "new_market";
export interface RejectedPath {
  kind: StrategyKind;
  why: string;
}

/**
 * Stage 6's recommendation. `rejected` carries a path for every kind that was
 * not chosen: a strategy without its rejections is a conclusion.
 */
export interface Strategy {
  id: string;
  kind: StrategyKind;
  segment_id?: string | null;
  basis?: SegmentBasis;
  thesis: string;
  bets: string[];
  rejected: RejectedPath[];
  created_at: string;
}

export type CanvasProvenanceKind = "live" | "seed" | "empty";

/**
 * Where the canvas came from. The sidecar labels every response so the studio
 * can say "sample data" instead of presenting the prototype as the user's work.
 * Optional because a canvas cached by an older build has no provenance.
 */
export interface CanvasProvenance {
  kind: CanvasProvenanceKind;
  reason: string;
  generated_at: string;
  record_counts: {
    jobs: number;
    steps: number;
    outcomes: number;
    evidence: number;
  };
  /**
   * True when at least one write on this canvas was kept by the browser store
   * because the sidecar was unreachable, so the board says who holds the record.
   */
  kept_by_browser?: boolean;
  /** Number of queued writes that conflicted with the sidecar (409). */
  sync_conflicts?: number;
  /**
   * Curated starter reference ID when this seed canvas came from a starter
   * reference, so edits or deletions stay tied to that reference across refreshes.
   */
  reference_id?: string;
}

export interface CanvasData {
  jobs: Job[];
  steps: Step[];
  outcomes: Outcome[];
  /** Captured research records, in capture order until the user reorders them. */
  evidence?: Evidence[];
  scheduled_work?: ScheduledWork[];
  /**
   * Who is keeping this board. `local` is the sidecar's own repository;
   * `browser` is the store inside this tab, with nobody else holding a copy.
   */
  source: "mcp" | "seed" | "local" | "browser";
  /** Why the board is not what the server actually holds, when the sidecar knows. */
  warnings?: string[];
  provenance?: CanvasProvenance;
}

/**
 * What the canvas currently is. A union, not four booleans: "no work yet" and
 * "the fetch failed" look identical if you only track emptiness, and a failed
 * canvas must never render as an empty one.
 */
export type CanvasState =
  | { kind: "loading"; data: CanvasData | null }
  | { kind: "ready"; data: CanvasData }
  | { kind: "empty"; data: CanvasData }
  | { kind: "error"; error: StudioError; data: CanvasData | null };

/**
 * The one failure shape the sidecar reports. Every HTTP error arrives as
 * `{"error": StudioError}`, so the UI can show what went wrong, what to do
 * about it, and whether a retry is worth trying.
 */
export interface StudioError {
  code: string;
  message: string;
  detail?: string | null;
  suggestion?: string | null;
  retryable: boolean;
  request_id?: string | null;
  /**
   * Set to `"proxy"` when the Worker, not the sidecar, produced the body. A
   * Worker-generated 502 is a transport failure even though it arrives
   * structured, so the client falls back to the local BFF for it.
   */
  origin?: "proxy";
  /** The input field that failed, when the failure names one. Omitted when the
   * failure is not field-specific — a client can tell "no field" from "the
   * field is the whole form" rather than guessing at a default. */
  field?: string | null;

}

/** The one artifact a shared link carries. More kinds are additive. */
export type SharedArtifactKind = "landscape" | "vision";

/**
 * The scoped payload a share token returns: exactly one artifact, its own
 * evidence, and the expiry. It never carries the canvas, memory, conversations,
 * connector settings, or the brief — the page renders only what is here.
 */
export interface SharedArtifactPayload {
  kind: SharedArtifactKind;
  expires_at: string;
  generated_at: string;
  source: CanvasData["source"];
  /** The job context a landscape names; absent for a vision. */
  jobs?: Job[];
  outcomes?: Outcome[];
  evidence?: Evidence[];
  /** The person's own words, when the artifact is a vision. */
  vision?: string;
}

/** What a mint call returns: the raw token is shown once and never again. */
export interface ShareLink {
  id: string;
  token: string;
  url: string;
  expires_at: string;
  shareable: boolean;
}

export type StudioTheme = "light" | "dark";

/**
 * What the reader asked for, as opposed to what is painted. `undefined` and
 * `"system"` behave the same way — follow the operating system — and the
 * difference is kept because a person who chose *Follow the system* made a
 * decision the Settings control must still show after a reload.
 */
export type StudioThemePreference = StudioTheme | "system";

export interface StudioConfig {
  base_url: string;
  api_key: string;
  model_name: string;
  mcp_url: string;
  theme?: StudioThemePreference;
  model_selection?: string;
}

export interface ModelResolution {
  mode: "auto" | "manual";
  tier: "deterministic" | "local" | "remote";
  provider_id: string;
  provider_label: string;
  model: string;
  base_url: string;
  is_local: boolean;
  reason: string;
  task_type?: string | null;
  priority_order: string[];
  candidates_considered: string[];
}

export interface CatalogModelItem {
  id: string;
  full_id: string;
  name: string;
  description: string;
  is_default: boolean;
}

export interface CatalogProviderItem {
  id: string;
  label: string;
  configured: boolean;
  key_configured?: boolean;
  set_at: string | null;
  is_local: boolean;
  is_custom: boolean;
  base_url: string;
  models: CatalogModelItem[];
  error?: string | null;
}

export interface CustomProviderConfig {
  base_url: string;
  model: string;
  label?: string;
}

export interface ModelCatalog {
  selection: string;
  priority_order: string[];
  active: ModelResolution;
  providers: CatalogProviderItem[];
}

export interface LlmHealth {
  healthy: boolean;
  message: string;
}

/** What the configured backend reports it can serve, and why it reported none. */
export interface ModelList {
  models: string[];
  error: string | null;
}

export interface McpHealth {
  reachable: boolean;
}

export type ToolStatus = "running" | "ok" | "error" | "declined";

export type ClaimStatus = "cited" | "hypothesis" | "uncited" | "unavailable";

/** The record label a claim carries, snapshotted when the turn was stored. */
export interface ClaimCitation {
  id: string;
  name: string;
  source_name: string;
}

/**
 * One declarative sentence of an assistant reply. `cited` carries the evidence
 * the turn actually read, `hypothesis` says no record supports it, and
 * `uncited` is the visible underline for a sentence the agent could not ground.
 */
export interface Claim {
  index: number;
  text: string;
  status: ClaimStatus;
  evidence: ClaimCitation[];
  reason?: string | null;
}

/** A write the agent is asking permission for. */
export interface ToolApproval {
  id: string;
  prompt: string;
  /** The arguments the model supplied, so the gate can show what will run. */
  arguments?: Record<string, unknown>;
}

/** What goes on the wire with a turn: the sidecar's snake-case shape. */
export interface ChatAttachmentPayload {
  name: string;
  media_type: string;
  data: string;
}

export interface ChatAttachment {
  id: string;
  name: string;
  contentType: string;
  size: number;
  /** Extracted text, sent to the model when the file is text-like. */
  text?: string;
  /** A data URL, sent as a vision part when the file is an image. */
  dataUrl?: string;
}

export type ChatPart =
  | { kind: "text"; text: string }
  | { kind: "reasoning"; text: string }
  | { kind: "ui"; id: string; node: UiNode }
  | {
      kind: "tool";
      id: string;
      name: string;
      status: ToolStatus;
      preview?: string;
      /**
       * The tool's own error, when the sidecar classified it. Kept whole beside
       * `preview` — the preview is a shortened transport value, so a transcript
       * restored from history would otherwise lose the tail of the message.
       */
      error?: StudioError;
      /**
       * Milliseconds the call ran, measured by the store when it settled. Absent
       * when the call was restored without its start time.
       */
      durationMs?: number;
      /**
       * Epoch milliseconds the store recorded when the running call arrived, so
       * a pending row can show a real elapsed time without inventing one. Absent
       * on a turn restored from history, where the store never saw it start.
       */
      startedAt?: number;
      /** Present while the runtime is waiting for the user's answer. */
      approval?: ToolApproval;
    }
  | {
      kind: "source";
      id: string;
      title: string;
      filename?: string;
      mediaType: string;
    }
  | {
      kind: "claims";
      /** The prose the claims were parsed from, markers and all. */
      content: string;
      claims: Claim[];
    };

export interface ChatMessage {
  /** Stable id. Branching and persisted turns are keyed by it. */
  id: string;
  /** The message this one answers; `null` at the root of a branch. */
  parentId: string | null;
  role: "user" | "assistant" | "notice";
  content: string;
  /**
   * Assistant turns only: prose and surfaces in the order the agent produced
   * them, so a card sits between the paragraphs that frame it. `content` stays
   * the combined prose because that is what gets replayed as history.
   */
  parts?: ChatPart[];
  /** Files the user attached to this turn. */
  attachments?: ChatAttachment[];
  /**
   * Assistant turns only: the failure that ended this turn, so the transcript
   * can show it in place instead of losing the question.
   */
  error?: StudioError;
  /** The question this turn answered, kept so a failed turn can be retried. */
  retryText?: string;
  /**
   * Assistant turns only: the last stream event applied before a drop, when the
   * sidecar can rejoin the turn. Its presence is what makes Resume honest.
   */
  resumeFrom?: string;
  /**
   * When the turn was written, ISO 8601. Optional because a thread saved before
   * this field existed replays without it: the transcript then shows no clock
   * rather than an invented one.
   */
  createdAt?: string;
  /**
   * Assistant turns only: the local verdict this reply was given, so a reload
   * restores the rating the person left. Absent means unrated — never assumed.
   */
  rating?: "positive" | "negative";
}

/**
 * The user's context, captured on first run. Kept in local storage and sent to
 * the sidecar so every reply starts from the user's actual product and job.
 */
/**
 * The domain's V2MOM artifact. Only `vision` is captured today, by the setup
 * conversation; the other four fields have no input path yet.
 */
export interface V2Mom {
  vision?: string;
  values?: string[];
  methods?: string[];
  obstacles?: string[];
  measures?: string[];
}

export interface StarterReferenceMeta {
  id: string;
  title: string;
  source_label: string;
  source_url: string;
  batch: string;
}

export interface StudioBrief {
  product_name: string;
  product_url?: string;
  target_user: string;
  job_statement: string;
  core_problem: string;
  /** The person's own part in the work, from the first-run introduction. */
  role?: string;
  /** The team around them, when they named one. */
  team?: string;
  /** What they already have to work from: calls, tickets, threads. */
  evidence_at_hand?: string[];
  job_id?: string;
  /** When the brief was started from a starter reference, its provenance —
   * shown in a reference-mode strip so the person always knows they are in
   * reference mode. */
  starter_reference?: StarterReferenceMeta;
  v2mom?: V2Mom;
}

/**
 * The stored form: one brief per workspace, with a stable id, so the CLI, the
 * MCP server, and the Studio all read the same context instead of each keeping
 * a copy. `localStorage` is only this object's cache.
 */
export interface StoredBrief extends StudioBrief {
  id: string;
  updated_at: string;
}

/**
 * Lenses reachable from the rail and the bar. Chat is always the primary
 * stage; a lens makes room for itself and never replaces the thread.
 */
export type WorkspacePanelId =
  | "records"
  | "landscape"
  | "brief"
  | "jobmap"
  | "segments"
  | "evidence"
  | "capture"
  | "memory"
  | "catchup"
  | "schedule"
  | "dashboard"
  | "studies"
  | "settings";

/**
 * One recorded fact from the shared store. Kinds are exactly the ones a real
 * mutation can emit; nothing here is invented by the client.
 */
export type SignalKind =
  | "job_added"
  | "outcome_scored"
  | "opportunity_crossed"
  | "evidence_ingested"
  | "evidence_promoted"
  | "job_map_completed"
  | "segment_identified"
  | "strategy_proposed";

export type SignalSeverity = "info" | "notice" | "urgent";

export type SignalSubjectKind =
  | "job"
  | "step"
  | "outcome"
  | "evidence"
  | "connector"
  | "agent_work"
  | "segment"
  | "strategy";

/** A selected record on screen, whatever kind it is. */
export interface FocusSubject {
  kind: SignalSubjectKind;
  id: string;
}

/** What a card selection peeks: a drawer over the canvas that never reflows it. */
export interface PeekTarget {
  kind: "card";
  id: string;
  label?: string;
}

/**
 * A record the sidecar can read back from its own store.
 *
 * The kinds are the ones `lib/records.ts` already enumerates: a pointer may
 * only name a record the store is able to show.
 */
export type FocusPointer = {
  kind: RecordKind;
  id: string;
};

export interface Signal {
  id: string;
  kind: SignalKind;
  title: string;
  detail?: string | null;
  subject_kind?: SignalSubjectKind | null;
  subject_id?: string | null;
  severity: SignalSeverity;
  created_at: string;
  read_at?: string | null;
  dismissed_at?: string | null;
  /** Past the daily attention budget: recorded, but never surfaced or counted. */
  suppressed: boolean;
  fingerprint: string;
  /** True while the write is queued locally and the sidecar has not acknowledged it. */
  pending?: boolean;
}

export interface ChatStreamRequest {
  base_url: string;
  api_key: string;
  model: string;
  mcp_url: string;
  model_selection?: string | null;
  messages: ChatMessage[];
  brief?: StudioBrief | null;
  /** What this client can render. Omitted by clients that only read prose. */
  ui_catalog?: UiCatalogManifest;
  /** Continue an existing thread instead of starting a new one. */
  conversation_id?: string | null;
  /** Files attached to the last user turn. */
  attachments?: ChatAttachment[];
  /** Ask before the agent writes to stored data. */
  approvals?: boolean;
  /** The id this client is streaming the reply under. */
  assistant_id?: string | null;
  /** The record the person has selected, as a pointer and nothing more. */
  focus?: FocusPointer | null;
  /** The wave this turn works on, when started from a study inspector. */
  study_id?: string | null;
}

/** One turn in a persisted conversation, as the branch tree exposes it. */
export interface TurnNode {
  id: string;
  parent_id: string | null;
  role: string;
  content: string;
  created_at: string;
  /**
   * The ordered parts the agent produced. Stored raw: a reloaded thread
   * re-validates each `ui` spec so an older card degrades instead of crashing.
   */
  parts?: ChatPart[];
  /** What each sentence stands behind, restored from the turn's citations. */
  claims?: Claim[];
}

export interface ConversationTree {
  conversation: Conversation;
  messages: TurnNode[];
  head_id: string | null;
}

/** What an observation can be about. Mirrors `agentic_odi_core` categories. */
export type ObservationCategory =
  | "career"
  | "opportunity"
  | "business"
  | "customer"
  | "constraint"
  | "decision"
  | "stakeholder"
  | "evidence"
  | "preference"
  | "other";

/**
 * A proposed fact is not true yet: only a person can move it to `confirmed`,
 * and a dismissed one never reaches a prompt again.
 */
export type ObservationKind = ObservationCategory;
export type ObservationStatus =
  | "suggested"
  | "proposed"
  | "confirmed"
  | "dismissed";

/** What an observation may be about. A note may also be unattached. */
export type ObservationSubjectType = "job" | "step" | "outcome" | "evidence";

/** One thing the agent believes about the PM, shown for correction. */
export interface Observation {
  id: string;
  /** The store's word for what a note is about; `category` is the screen's. */
  kind: ObservationKind;
  category: ObservationCategory;
  /** Owner stamped by the local write path (#1294); absent on sidecar responses. */
  workspace_id?: string;
  created_by?: string;
  updated_by?: string;
  text: string;
  status: ObservationStatus;
  data: Record<string, unknown>;
  confidence: number;
  /** The thread that produced the fact, so a panel can say where it came from. */
  conversation_id?: string | null;
  /** The turn the person said it in. */
  source_message_id?: string | null;
  source_turn: number | null;
  /** The record this note is about, when it is attached to one. */
  subject_type?: ObservationSubjectType | null;
  subject_id?: string | null;
  created_at: string;
  updated_at: string;
}

export interface Conversation {
  id: string;
  /** Derived from the first user turn, so an empty thread has no name yet. */
  title: string;
  /** Owner stamped by the local write path (#1294); absent on sidecar responses. */
  workspace_id?: string;
  created_by?: string;
  updated_by?: string;
  created_at: string;
  updated_at: string;
  /** The visible branch head turn, when the conversation has branches. */
  head_id?: string | null;
  /** An archived thread is still readable; only a delete loses it. */
  archived?: boolean;
}

/** A conversation as the history list shows it: enough to name it and size it. */
export interface ConversationSummary extends Conversation {
  turn_count: number;
}

export interface ConversationTurn {
  id: string;
  conversation_id: string;
  role: "user" | "assistant" | "system" | "tool";
  content: string;
  created_at: string;
  /** The client's message id, so a restored branch matches the wire. */
  message_id?: string | null;
  /** The id of the turn this one answers, when it is a branch or edit. */
  parent_id?: string | null;
  parts?: ChatPart[];
  /** Persisted claim citations, reattached to the stored prose on restore. */
  claims?: Claim[];
}

export interface LatestConversation {
  conversation: Conversation | null;
  turns: ConversationTurn[];
}

/** What the sidecar will tell the browser about the stored provider key. */
export interface SettingsSummary {
  base_url: string;
  model: string;
  mcp_url: string;
  has_api_key: boolean;
  /** A form safe to render: enough to recognise the key, none of the key. */
  masked: string;
}

/** One person's verdict on one reply. Local only; never sent to a model. */
export interface MessageFeedback {
  id: string;
  conversation_id: string;
  message_id: string;
  type: "positive" | "negative";
  comment: string | null;
  created_at: string;
}

/** Counts by verdict for the current month, computed from stored rows only. */
export interface FeedbackSummary {
  positive: number;
  negative: number;
}

export interface CreateJobPayload {
  name: string;
  description?: string;
  mcp_url: string;
}

export interface AddStepPayload {
  mcp_url: string;
  job_id: string;
  name: string;
  order: number;
}

export interface AddOutcomePayload {
  mcp_url: string;
  job_id: string;
  statement: string;
  importance: number;
  satisfaction: number;
  step_id?: string | null;
  /** Optional capture-minted idempotency key sent on the first POST and reused on replay. */
  idempotency_key?: string;
  importance_n?: number | null;
  satisfaction_n?: number | null;
  score_method?: "estimate" | "survey" | "import";
  note?: string | null;
}

export interface ScoreSnapshot {
  id: string;
  outcome_id: string;
  at: string;
  importance?: number | null;
  satisfaction?: number | null;
  opportunity_score?: number | null;
  importance_n?: number | null;
  satisfaction_n?: number | null;
  score_method: "estimate" | "survey" | "import";
  note?: string | null;
}

/**
 * One outcome's scores in a batch pass. ``importance`` and ``satisfaction`` are
 * nullable so a truly unscored outcome — an absent pair, never a fabricated
 * zero — can be restored to that state through the same endpoint.
 */
export interface ScoreOutcomePayload {
  outcome_id: string;
  importance: number | null;
  satisfaction: number | null;
  why?: string;
}

/** The updated outcome echoed back on a successful item. */
export interface ScoredOutcome {
  id?: string;
  importance?: number | null;
  satisfaction?: number | null;
  opportunity_score?: number | null;
}

/** One item's result from ``POST /api/outcomes/score-batch``, correlated to its input. */
export interface ScoreBatchItemResult {
  outcome_id: string;
  importance: number | null;
  satisfaction: number | null;
  ok: boolean;
  why?: string;
  outcome?: ScoredOutcome;
  error?: string;
}

export interface ScoreBatchResponse {
  ok: boolean;
  results: ScoreBatchItemResult[];
}

/** One skip recorded against a score plan's questions. */
export interface ScorePlanSkip {
  question: string;
  reason: string;
}

/** The open questions that must resolve before a scored outcome is written. */
export interface ScorePlan {
  id: string;
  conversation_id: string;
  statement: string;
  job_id: string | null;
  importance: number | null;
  satisfaction: number | null;
  questions: string[];
  status: "open" | "answered" | "skipped";
  answers: string[];
  skips: ScorePlanSkip[];
  skip_reason: string | null;
  created_at: string;
  updated_at: string;
  expires_at: string;
}

/** The person's answer or skip reason posted to `/api/score-plans/{id}`. */
export interface ResolveScorePlanPayload {
  answers?: string[];
  skip_reason?: string;
}

/** The metadata the thread hands the shared importer for one attachment. */
export interface ImportInterviewPayload {
  text: string;
  title: string;
  participant: string;
  role?: string;
  job_id?: string;
  /** Drives extension-based format detection and names any refusal. */
  filename?: string;
  /** Overrides detection for an extensionless file. */
  format?: string;
  conducted_at?: string;
}

/** The created interview and its quote count, as the importer returns it. */
export interface ImportInterviewResult {
  interview: {
    id: string;
    title: string;
    participant_label: string;
    job_id?: string | null;
    participant_role?: string | null;
    conducted_at?: string | null;
    source_kind?: string;
  };
  quote_count: number;
}

export interface ConnectorPreset {
  id: string;
  label: string;
  area: string;
  summary: string;
  url: string;
  auth: "none" | "oauth";
  env_vars: string[];
  headers: Record<string, string>;
  docs: string;
  tools: string[];
  is_recommended: boolean;
}

export interface ConnectorListItem {
  name: string;
  kind: string;
  enabled: boolean;
}

export interface ConnectorHealth {
  ok: boolean;
  message: string;
  details: Record<string, unknown>;
}

export interface ConnectorOperationResponse {
  ok: boolean;
  name: string;
}

export interface AddConnectorPayload {
  name?: string;
  preset?: string;
  url?: string;
  marketplace_id?: string;
}

/**
 * One discoverable connector on the Customize page. Mirrors the sidecar's
 * `MarketplaceListingOut`; `installable` is false for entries we can see but
 * cannot reach, and `unavailable_reason` explains why.
 */
export interface MarketplaceListing {
  id: string;
  name: string;
  title: string | null;
  summary: string;
  version: string;
  url: string | null;
  source: "official" | "preset";
  area: string | null;
  repository: string | null;
  docs: string | null;
  env_vars: string[];
  //: Env vars from `env_vars` not set where the local service runs, so the
  //: studio never offers an action that cannot connect.
  missing_env_vars: string[];
  headers: Record<string, string>;
  auth: "none" | "oauth";
  installable: boolean;
  verified: boolean;
  pull_count: number;
  is_recommended: boolean;
  unavailable_reason: string | null;
  /** The registry name an install produces; matches the installed connector list. */
  connector_name: string;
}

/** A connection type the page can offer. A2A ships as an unavailable placeholder. */
export interface ConnectionType {
  id: string;
  label: string;
  available: boolean;
  note?: string;
}

export interface MarketplaceSearch {
  listings: MarketplaceListing[];
  areas: Record<string, string>;
  cached: boolean;
  types: ConnectionType[];
}

/** What the user asked Customize to open on, when a chat suggestion sent them. */
export interface CustomizeTarget {
  query?: string;
  listingId?: string;
}

/**
 * The connector the studio offers to install next, with why it is offering it.
 * `empty` is the discovery nudge: the studio noticed it has nothing to read.
 */
export interface ConnectorSuggestion {
  id: string;
  listing: MarketplaceListing | null;
  reason: "agent" | "empty";
}

export interface ChangelogCategory {
  name: string;
  items: string[];
}

export interface ChangelogRelease {
  version: string;
  date: string;
  categories: ChangelogCategory[];
}

export interface ChangelogData {
  releases: ChangelogRelease[];
}

/**
 * The kinds of ODI entity a link can point at. Closed on purpose: an open
 * string lets one writer say ``serves`` and another ``implements`` for the same
 * meaning, and the graph stops being queryable. Mirrors the server's
 * ``EntityType`` enum as a string union so the Studio can stay dependency-free.
 */
export type EntityType =
  | "job"
  | "step"
  | "outcome"
  | "evidence"
  | "segment"
  | "strategy";

/**
 * The closed vocabulary of typed edges between two ODI entities. Five values,
 * no more. An external target (a Jira ticket, a Linear issue) is ``relates_to``
 * plus ``external_system`` and ``external_id``, not a relationship value of its
 * own. Mirrors the server's ``RelationshipType`` enum.
 */
export type RelationshipType =
  | "evidence_for"
  | "outcome_of"
  | "blocked_by"
  | "duplicates"
  | "relates_to";

/** A system outside Agentic ODI that a link can point at. */
export type ExternalSystem =
  | "jira"
  | "linear"
  | "jpd"
  | "github"
  | "notion";

/**
 * A first-class typed edge between two ODI entities.
 *
 * A link says "this evidence supports that outcome" or "this outcome is a
 * step of that job" as structured data a query can answer, instead of prose a
 * reader has to interpret. The Studio mirrors the server model here so a
 * component can be props-only; the source of truth lives in
 * ``packages/core/src/agentic_odi_core/models.py``.
 */
export interface Link {
  id: string;
  source_type: EntityType;
  source_id: string;
  target_type: EntityType;
  target_id: string;
  relationship_type: RelationshipType;
  external_system?: ExternalSystem | null;
  external_id?: string | null;
  preview?: { title?: string; url?: string } | null;
  created_at: string;
}

/**
 * The artifacts one query can reach: the ODI store's own records (jobs, steps,
 * outcomes, evidence) and what the Studio has learned about the person
 * (observations). These are the records the client already holds and every one
 * of them has a surface that can focus it. Derived views (segments, strategy),
 * the vision (#312, not stored yet), and saved theses stay out — a thesis is a
 * local view of an outcome an outcome hit already covers.
 */
export type SearchKind = "job" | "step" | "outcome" | "evidence" | "observation";

/** One matched record, with the words that matched it. */
export interface SearchHit {
  kind: SearchKind;
  id: string;
  /** The record's own name or statement, so a row reads without opening it. */
  label: string;
  /** Bounded context around the match, never a whole transcript. */
  snippet: string;
  /** Higher is a better match; the order the groups are drawn in. */
  score: number;
}

/** One artifact's hits. A group with no hits is not returned. */
export interface SearchGroup {
  kind: SearchKind;
  label: string;
  hits: SearchHit[];
}

/**
 * The answer to one query: hits grouped per artifact, the total before the cap,
 * and whether anything was left out. `truncated` is what lets the box say a
 * group was cut rather than pretending it showed everything.
 */
export interface SearchResponse {
  query: string;
  groups: SearchGroup[];
  total: number;
  truncated: boolean;
}

export interface ScheduledWork {
  id: string;
  name: string;
  agent_id: string;
  trigger_type: "oneshot" | "cron" | "interval";
  schedule_expression: string;
  payload?: Record<string, unknown>;
  status: "pending" | "scheduled" | "running" | "completed" | "failed" | "cancelled";
  job_id?: string | null;
  created_at: string;
  last_run_at?: string | null;
  next_run_at?: string | null;
  result_summary?: string | null;
  last_status?: "ok" | "failed" | "skipped" | null;
  attempts?: number;
  last_error?: string | null;
}

export interface V2MOM {
  vision: string;
  values: string[];
  methods: string[];
  obstacles: string[];
  measures: string[];
}

/** One briefing line: a short sentence plus the record it points at. */
export interface BriefingItem {
  kind: "added" | "changed" | "failed";
  text: string;
  record_id: string;
  record_kind: string;
}

/**
 * The latest finished run's briefing. An empty `items` list is a real briefing:
 * the run finished and changed nothing.
 */
export interface Briefing {
  run_id: string;
  created_at: string;
  items: BriefingItem[];
}


export interface DecisionRejection {
  outcome_id: string;
  reason: string;
}

/** A recorded choice: what was chosen, what was rejected, and why. */


export interface Decision {
  id: string;
  job_id: string;
  chosen_outcome_ids: string[];
  rejected: DecisionRejection[];
  rationale: string;
  decided_by: string;
  decided_at: string;
  confidence: "low" | "medium" | "high";
  superseded_at?: string | null;
  superseded_by?: string | null;
}


export type ScoreMethod = "estimate" | "survey" | "import";

/** One accepted score state, captured on every score-mutating path (B6). */


export interface OutcomeDelta {
  importance: number | null;
  satisfaction: number | null;
  opportunity: number | null;
  direction: "improved" | "degraded" | "no_evidence";
}


export type OutcomeReviewState =
  | "improved"
  | "degraded"
  | "no change"
  | "no_evidence"
  | "orphaned";


export interface OutcomeReview {
  outcome_id: string;
  statement: string | null;
  state: OutcomeReviewState;
  satisfaction_change: number | null;
  importance_change: number | null;
  opportunity_change: number | null;
}

/** A past decision re-examined against today's numbers (C8). */


export interface DecisionReview {
  decision_id: string;
  job_id: string;
  decided_at: string;
  days_elapsed: number;
  stale: boolean;
  summary: string;
  outcomes: OutcomeReview[];
}


export type BetStatus = "planned" | "running" | "measured" | "abandoned";

/** A recorded expectation, with its baseline captured at creation (E1). */


export interface Bet {
  id: string;
  decision_id: string;
  outcome_id: string;
  hypothesis: string;
  baseline: number;
  target: number;
  measure_by: string;
  status: BetStatus;
  measured_at?: string | null;
}


export type OpportunityBand = "underserved" | "appropriate" | "overserved" | "unscored";

/** One member of a segment profile, carrying its own measured band. */


export interface SegmentOutcome {
  outcome_id: string;
  statement: string;
  score: number | null;
  band: OpportunityBand;
}

/**
 * A segment's servability. ``measured_ratio`` is ``null`` when nothing is
 * measured — never ``0`` — so "we did not look" cannot read as "we looked and
 * found none". ``gaps`` names what is missing rather than hiding it.
 */


export interface SegmentProfile {
  segment_id: string;
  segment_name: string;
  total_members: number;
  measured_count: number;
  unscored_count: number;
  missing_count: number;
  underserved_count: number;
  appropriate_count: number;
  overserved_count: number;
  top_underserved: SegmentOutcome[];
  top_overserved: SegmentOutcome[];
  measured_ratio: number | null;
  gaps: string[];
}

/**
 * The sidecar's own liveness answer. `ok` says the process answered; `degraded`
 * names the one thing that is wrong when it answered with a problem, which is
 * not the same as being down.
 */
export interface SidecarLiveness {
  ok: boolean;
  degraded: { reason: string } | null;
  checked_at: number;
}
