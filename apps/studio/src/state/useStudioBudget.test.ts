import ts from "typescript";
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

function enclosingScope(decl: ts.VariableDeclaration): ts.Node {
  const declList = decl.parent;
  const isVar = ts.isVariableDeclarationList(declList) && (declList.flags & ts.NodeFlags.BlockScoped) === 0;
  let current: ts.Node | undefined = decl.parent;
  while (current) {
    if (ts.isSourceFile(current)) {
      return current;
    }
    if (!isVar && (ts.isBlock(current) || ts.isCaseBlock(current))) {
      return current;
    }
    if (isVar && ts.isFunctionLike(current)) {
      return current;
    }
    current = current.parent;
  }
  return decl.getSourceFile();
}

function bindingPatternDeclares(pattern: ts.BindingName, name: string): boolean {
  if (ts.isIdentifier(pattern)) {
    return pattern.text === name;
  }
  return pattern.elements.some((element) =>
    ts.isOmittedExpression(element) ? false : bindingPatternDeclares(element.name, name),
  );
}

function scopeShadowsBinding(node: ts.Node, name: string): boolean {
  if (ts.isFunctionLike(node)) {
    if (node.parameters.some((param) => bindingPatternDeclares(param.name, name))) {
      return true;
    }
  }
  if (ts.isBlock(node)) {
    for (const statement of node.statements) {
      if (
        ts.isVariableStatement(statement) &&
        statement.declarationList.declarations.some((decl) => bindingPatternDeclares(decl.name, name))
      ) {
        return true;
      }
      if (ts.isFunctionDeclaration(statement) && statement.name?.text === name) {
        return true;
      }
    }
  }
  return false;
}

function isIdentifierReference(id: ts.Identifier): boolean {
  const parent = id.parent;
  if (ts.isPropertyAccessExpression(parent) && parent.name === id) {
    return false;
  }
  if (ts.isPropertyAssignment(parent) && parent.name === id) {
    return false;
  }
  if (ts.isShorthandPropertyAssignment(parent)) {
    return true;
  }
  if (ts.isBindingElement(parent) && (parent.propertyName === id || parent.name === id)) {
    return false;
  }
  if (ts.isVariableDeclaration(parent) && parent.name === id) {
    return false;
  }
  if (ts.isParameter(parent) && parent.name === id) {
    return false;
  }
  if (ts.isFunctionLike(parent) && parent.name === id) {
    return false;
  }
  if (ts.isTypeNode(parent) || ts.isImportSpecifier(parent) || ts.isImportClause(parent)) {
    return false;
  }
  return true;
}

function offendersForSource(file: string, rawSource: string): Offender[] {
  const found: Offender[] = [];
  const kind = file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sourceFile = ts.createSourceFile(file, rawSource, ts.ScriptTarget.Latest, true, kind);

  const inspectBindingPattern = (
    pattern: ts.ObjectBindingPattern,
    canvasKeys: Set<string>,
  ): boolean => {
    let unclassified = false;
    for (const element of pattern.elements) {
      if (element.dotDotDotToken) {
        unclassified = true;
        continue;
      }
      let key: string;
      if (element.propertyName) {
        if (ts.isIdentifier(element.propertyName) || ts.isStringLiteralLike(element.propertyName)) {
          key = element.propertyName.text;
        } else {
          unclassified = true;
          continue;
        }
      } else if (ts.isIdentifier(element.name)) {
        key = element.name.text;
      } else {
        unclassified = true;
        continue;
      }
      if (CANVAS_KEYS.has(key)) {
        canvasKeys.add(key);
      }
    }
    return unclassified;
  };

  const inspectBindingReads = (
    bindingName: string,
    scopeNode: ts.Node,
    declNode: ts.VariableDeclaration,
    canvasKeys: Set<string>,
    visitedDecls: Set<ts.VariableDeclaration>,
  ): boolean => {
    if (visitedDecls.has(declNode)) {
      return false;
    }
    visitedDecls.add(declNode);
    let unclassified = false;

    const visit = (node: ts.Node): void => {
      if (node !== scopeNode && (ts.isBlock(node) || ts.isFunctionLike(node))) {
        if (scopeShadowsBinding(node, bindingName)) {
          return;
        }
      }
      if (ts.isIdentifier(node) && node.text === bindingName && isIdentifierReference(node)) {
        const parent = node.parent;
        if (ts.isPropertyAccessExpression(parent) && parent.expression === node) {
          if (CANVAS_KEYS.has(parent.name.text)) {
            canvasKeys.add(parent.name.text);
          }
        } else if (ts.isElementAccessExpression(parent) && parent.expression === node) {
          if (ts.isStringLiteralLike(parent.argumentExpression)) {
            if (CANVAS_KEYS.has(parent.argumentExpression.text)) {
              canvasKeys.add(parent.argumentExpression.text);
            }
          } else {
            unclassified = true;
          }
        } else if (ts.isVariableDeclaration(parent) && parent.initializer === node) {
          if (ts.isObjectBindingPattern(parent.name)) {
            if (inspectBindingPattern(parent.name, canvasKeys)) {
              unclassified = true;
            }
          } else if (ts.isIdentifier(parent.name)) {
            if (
              inspectBindingReads(
                parent.name.text,
                enclosingScope(parent),
                parent,
                canvasKeys,
                visitedDecls,
              )
            ) {
              unclassified = true;
            }
          } else {
            unclassified = true;
          }
        } else {
          unclassified = true;
        }
      }
      ts.forEachChild(node, visit);
    };

    ts.forEachChild(scopeNode, visit);
    return unclassified;
  };

  const walk = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "useStudio"
    ) {
      const canvasKeys = new Set<string>();
      let unclassified = false;
      const parent = node.parent;

      if (ts.isPropertyAccessExpression(parent) && parent.expression === node) {
        if (CANVAS_KEYS.has(parent.name.text)) {
          canvasKeys.add(parent.name.text);
        }
      } else if (ts.isElementAccessExpression(parent) && parent.expression === node) {
        if (ts.isStringLiteralLike(parent.argumentExpression)) {
          if (CANVAS_KEYS.has(parent.argumentExpression.text)) {
            canvasKeys.add(parent.argumentExpression.text);
          }
        } else {
          unclassified = true;
        }
      } else if (ts.isVariableDeclaration(parent) && parent.initializer === node) {
        if (ts.isObjectBindingPattern(parent.name)) {
          unclassified = inspectBindingPattern(parent.name, canvasKeys);
        } else if (ts.isIdentifier(parent.name)) {
          unclassified = inspectBindingReads(
            parent.name.text,
            enclosingScope(parent),
            parent,
            canvasKeys,
            new Set(),
          );
        } else {
          unclassified = true;
        }
      } else {
        unclassified = true;
      }

      if (unclassified || canvasKeys.size > 0) {
        const line = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
        found.push({
          file: file.replace(/^\//, ""),
          line,
          keys: unclassified ? ["<unclassified>"] : [...canvasKeys].sort(),
        });
      }
    }
    ts.forEachChild(node, walk);
  };

  ts.forEachChild(sourceFile, walk);
  return found;
}

function offenders(): Offender[] {
  const found: Offender[] = [];
  for (const [file, rawSource] of Object.entries(SOURCES)) {
    if (file.includes(".test.") || file.startsWith("/src/test/")) {
      continue;
    }
    found.push(...offendersForSource(file, rawSource));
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

  it("ignores string literals and comments while catching template interpolations and binding variants", () => {
    expect(
      offendersForSource(
        "/src/sample.tsx",
        `
          const hint = "useStudio()";
          // useStudio().canvas
          /* const { canvas } = useStudio(); */
          export function ShellOnly() {
            const { ask } = useStudio();
            const studio = useStudio();
            studio.ask("ok");
            studio["openPanel"]("landscape");
            return hint;
          }
        `,
      ),
    ).toEqual([]);

    expect(
      offendersForSource(
        "/src/template.ts",
        "export const msg = `count=${useStudio().canvas?.jobs.length}`;",
      ),
    ).toEqual([{ file: "src/template.ts", line: 1, keys: ["canvas"] }]);

    expect(
      offendersForSource(
        "/src/variants.ts",
        `
          export function readVariants() {
            const { canvas: board } = useStudio();
            const studio = useStudio();
            const { canvas } = studio;
            const other = studio["refreshCanvas"];
            const dynStudio = useStudio();
            const dyn = dynStudio[key];
            const { ...rest } = useStudio();
            return [board, canvas, other, dyn, rest];
          }
        `,
      ),
    ).toEqual([
      { file: "src/variants.ts", line: 3, keys: ["canvas"] },
      { file: "src/variants.ts", line: 4, keys: ["canvas", "refreshCanvas"] },
      { file: "src/variants.ts", line: 7, keys: ["<unclassified>"] },
      { file: "src/variants.ts", line: 9, keys: ["<unclassified>"] },
    ]);
  });
});
