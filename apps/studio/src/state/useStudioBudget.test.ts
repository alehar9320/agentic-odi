import { describe, expect, it } from "vitest";

/**
 * The composite-context ratchet (#1089).
 *
 * `useStudio()` merges the canvas, the shell, and the canvas mutators back into
 * one object, so every canvas refresh invalidates every reader. The canvas has
 * its own contexts (`useCanvasState`, `useCanvasActions`); this test notices a
 * component that reads canvas keys through the composite anyway, and it fails
 * on a stale entry once a file is migrated, so the list can only shrink.
 *
 * The canvas keys are the ones `CanvasStateValue` and `CanvasActionsValue`
 * declare in `state/canvas/CanvasContext.tsx`; a key added there has to be
 * added here in the same change.
 */
const CANVAS_KEYS = new Set([
  "canvas",
  "canvasLoading",
  "canvasCached",
  "canvasState",
  "canvasError",
  "refreshCanvas",
  "addStep",
  "addOutcome",
  "createJob",
  "updateJob",
  "deleteJob",
  "updateStep",
  "deleteStep",
  "updateOutcome",
  "scoreOutcome",
  "importInterview",
  "deleteOutcome",
  "deleteEvidence",
  "promoteEvidence",
]);

/**
 * Call sites still spreading the canvas back into the composite. Each one is a
 * file a later batch of #1089 migrates to the slice hooks.
 */
const REMAINING = new Set([
  "src/assistant/StudioRuntime.tsx",
  "src/assistant/interview/studioPorts.ts",
  "src/assistant/parts.tsx",
  "src/components/SettingsPanel.tsx",
  "src/components/canvas/EvidenceStream.tsx",
  "src/components/canvas/JobMap.tsx",
  "src/components/canvas/MemoryPanel.tsx",
  "src/components/canvas/OutcomeCard.tsx",
  "src/components/canvas/ScorePopover.tsx",
  "src/components/canvas/SegmentBoard.tsx",
  "src/components/chat/ChatStage.tsx",
  "src/components/chat/ThreadComposer.tsx",
  "src/components/records/RecordDetail.tsx",
  "src/components/search/SearchBox.tsx",
  "src/components/setup/IntroConversation.tsx",
  "src/components/setup/SetupConversation.tsx",
  "src/components/workspace/WorkspacePanel.tsx",
  "src/onboarding/FirstRunWizard.tsx",
  "src/state/useNavigationCounts.ts",
  "src/ui/cards.tsx",
]);

const SOURCES: Record<string, string> = {
  ...(import.meta.glob("/src/**/*.ts", {
    query: "?raw",
    import: "default",
    eager: true,
  }) as Record<string, string>),
  ...(import.meta.glob("/src/**/*.tsx", {
    query: "?raw",
    import: "default",
    eager: true,
  }) as Record<string, string>),
};

interface Offender {
  file: string;
  line: number;
  keys: string[];
}

/**
 * Blank out comments while keeping every line and offset where it was, so a
 * comment that names `useStudio()` is not mistaken for a call to it.
 */
function stripComments(source: string): string {
  let result = "";
  let quote: string | null = null;
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    const next = source[index + 1];
    if (quote !== null) {
      result += character;
      if (character === "\\") {
        result += next ?? "";
        index += 1;
      } else if (character === quote) {
        quote = null;
      }
      continue;
    }
    if (character === '"' || character === "'" || character === "`") {
      quote = character;
      result += character;
      continue;
    }
    if (character === "/" && next === "/") {
      let cursor = index;
      while (cursor < source.length && source[cursor] !== "\n") {
        result += " ";
        cursor += 1;
      }
      index = cursor - 1;
      continue;
    }
    if (character === "/" && next === "*") {
      result += "  ";
      let cursor = index + 2;
      while (
        cursor < source.length &&
        !(source[cursor] === "*" && source[cursor + 1] === "/")
      ) {
        result += source[cursor] === "\n" ? "\n" : " ";
        cursor += 1;
      }
      if (cursor < source.length) {
        result += "  ";
        cursor += 2;
      }
      index = cursor - 1;
      continue;
    }
    result += character;
  }
  return result;
}

/**
 * The keys a `useStudio()` call destructures, or `null` when the call is not a
 * destructure (`const studio = useStudio()`). The destructure can span lines,
 * so the brace is matched by counting, not by looking at the line above.
 */
function destructuredKeys(source: string, callStart: number): string[] | null {
  const before = source.slice(0, callStart);
  const close = before.lastIndexOf("}");
  if (close === -1) {
    return null;
  }
  if (!/^\s*=\s*$/.test(before.slice(close + 1))) {
    return null;
  }
  let depth = 0;
  for (let index = close; index >= 0; index -= 1) {
    if (before[index] === "}") {
      depth += 1;
    } else if (before[index] === "{") {
      depth -= 1;
      if (depth === 0) {
        return before
          .slice(index + 1, close)
          .split(",")
          .map((part) => part.split(":")[0].split("=")[0].trim())
          .filter((key) => key.length > 0);
      }
    }
  }
  return null;
}

/**
 * The canvas keys read through a named binding (`const studio = useStudio()`),
 * following property reads on that binding in the rest of the file.
 */
function bindingCanvasKeys(afterCall: string, binding: string): string[] {
  const propertyRead = new RegExp(
    `(?<![\\w$.])${binding}\\s*(?:\\?\\.|\\.)\\s*([A-Za-z_$][\\w$]*)`,
    "g",
  );
  const keys = new Set<string>();
  for (const match of afterCall.matchAll(propertyRead)) {
    if (CANVAS_KEYS.has(match[1])) {
      keys.add(match[1]);
    }
  }
  return [...keys].sort();
}

function offenders(): Offender[] {
  const found: Offender[] = [];
  for (const [file, rawSource] of Object.entries(SOURCES)) {
    if (file.includes(".test.")) {
      continue;
    }
    const source = stripComments(rawSource);
    for (const match of source.matchAll(/useStudio\(\)/g)) {
      const before = source.slice(0, match.index);
      if (/\bfunction\s+$/.test(before)) {
        continue;
      }
      const callEnd = match.index + "useStudio()".length;
      const after = source.slice(callEnd);
      const keys = destructuredKeys(source, match.index);
      let canvasKeys: string[] = [];
      let unclassified = false;
      if (keys !== null) {
        canvasKeys = keys.filter((key) => CANVAS_KEYS.has(key));
      } else {
        // `useStudio().canvas` reads the key straight off the returned object.
        const direct = /^\s*(?:\?\.|\.)\s*([A-Za-z_$][\w$]*)/.exec(after);
        if (direct !== null) {
          if (CANVAS_KEYS.has(direct[1])) {
            canvasKeys = [direct[1]];
          }
        } else {
          // `const studio = useStudio()` reads keys through the binding.
          const assignment = /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*$/.exec(before);
          if (assignment !== null) {
            canvasKeys = bindingCanvasKeys(after, assignment[1]);
          } else {
            // An unclassified call cannot be proven canvas-free.
            unclassified = true;
          }
        }
      }
      if (unclassified || canvasKeys.length > 0) {
        const line = source.slice(0, match.index).split("\n").length;
        found.push({
          file: file.replace(/^\//, ""),
          line,
          keys: unclassified ? ["<unclassified>"] : canvasKeys.sort(),
        });
      }
    }
  }
  return found;
}

describe("the useStudio composite budget", () => {
  it("does not add a canvas reader to the composite", () => {
    const unexpected = offenders()
      .filter((entry) => !REMAINING.has(entry.file))
      .map((entry) => `${entry.file}:${entry.line} reads ${entry.keys.join(", ")} through useStudio()`);

    expect(unexpected, "read the canvas through useCanvasState/useCanvasActions").toEqual([]);
  });

  it("lists only files that still read the canvas through the composite", () => {
    const reading = new Set(offenders().map((entry) => entry.file));
    const stale = [...REMAINING].filter((file) => !reading.has(file));

    expect(stale, "migrated files must leave the budget").toEqual([]);
  });
});
