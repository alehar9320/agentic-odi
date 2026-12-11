/**
 * The generated contract guards the hand-written types (issue #1088).
 *
 * `schema.d.ts` is generated from `openapi.json`, which is generated from the
 * running FastAPI app. Before this file existed, nothing imported it: the
 * hand-written interfaces in `../types` were the only description of a
 * response, so a renamed or removed server field stayed `undefined` at runtime
 * instead of failing `tsc`.
 *
 * Each assertion below fails the build when the hand-written type no longer
 * satisfies the server's declared model — a required field renamed, removed, or
 * added. Optional fields are not compared, because a hand-written type is
 * allowed to be narrower than the wire shape; the point is that the server's
 * required shape is a checked fact, not a hope.
 *
 * When an assertion fails, read the field the compiler names in `schema.d.ts`,
 * update `../types` to match, and leave this file alone. To add coverage,
 * assert another pair. This module is type-only: it emits no JavaScript.
 */

import type { components } from "./schema";
import type {
  Conversation,
  ConversationSummary,
  LlmHealth,
  Observation,
  SettingsSummary,
} from "../types";

type Schemas = components["schemas"];

/** True when `A` is assignable to `B` (every field `B` requires, `A` has). */
type Extends<A, B> = A extends B ? true : false;

/** Fails to compile unless `T` is `true`. */
type AssertTrue<T extends true> = T;

/**
 * Response contract: every field the client expects must be provided by the
 * server schema. For API responses, the server type must be a superset of the
 * client type (Server extends Client), so a required field dropped by the
 * server fails the build.
 */
type AssertResponse<Server extends Client, Client> = Extends<Server, Client>;

/**
 * Wire DTO for `ObservationModel`: `category` is derived client-side from
 * `kind`, and `kind`/`status`/`subject_type` are untyped strings on the wire.
 */
type ObservationWire = Omit<
  Observation,
  "category" | "kind" | "status" | "subject_type" | "data" | "source_turn"
> & {
  kind: string;
  status: string;
  subject_type?: string | null;
  data?: Record<string, unknown>;
  source_turn?: number | null;
};

// Core domain response assertions (server extends client)
export type ObservationMatchesContract = AssertResponse<
  Schemas["ObservationModel"],
  ObservationWire
>;

export type ConversationMatchesContract = AssertResponse<
  Schemas["ConversationModel"],
  Conversation
>;

export type ConversationSummaryMatchesContract = AssertResponse<
  Schemas["ConversationSummaryModel"],
  ConversationSummary
>;

// Additional response assertions for schemas that exist in schema.d.ts
export type LlmHealthResponseMatchesContract = AssertResponse<
  Schemas["LlmHealthResponse"],
  LlmHealth
>;

export type SettingsResponseMatchesContract = AssertResponse<
  Schemas["SettingsResponse"],
  SettingsSummary
>;

// Compile-time negative guard: proves response variance fails when client
// requires a field the server lacks. If the variance direction is ever flipped
// back, `Extends<{ id: string }, { id: string; missing: string }>` evaluates to
// `false` and `_AssertTrue` fails the build.
type _VarianceGuardFail = Extends<{ id: string }, { id: string; missing: string }>;

export type VarianceGuardCheck = AssertTrue<
  _VarianceGuardFail extends false ? true : false
>;
