import { useEffect, useId, useMemo, useRef, useState } from "react";

import { buildDecisionBrief, briefSeal } from "../../lib/brief";
import { briefFilename, briefToMarkdown, downloadMarkdown } from "../../lib/export";
import { useStudio } from "../../state/StudioContext";
import { useCanvasState } from "../../state/canvas/CanvasContext";
import { Markdown } from "../chat/Markdown";

export function BriefLens() {
  const { brief, theses, presets } = useStudio();
  const { canvas, canvasCached } = useCanvasState();
  const [objection, setObjection] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [settled, setSettled] = useState(false);
  const objectionId = useId();
  const downloadRef = useRef<HTMLButtonElement>(null);

  const decisionBrief = useMemo(
    () =>
      buildDecisionBrief({
        canvas,
        brief,
        theses,
        presets,
        canvasCached,
        authorObjection: objection,
      }),
    [canvas, brief, theses, presets, canvasCached, objection],
  );

  const markdown = useMemo(() => briefToMarkdown(decisionBrief), [decisionBrief]);

  const seal = useMemo(() => briefSeal(decisionBrief), [decisionBrief]);

  useEffect(() => {
    downloadRef.current?.focus();
  }, []);

  useEffect(() => {
    function afterPrint() {
      document.body.classList.remove("brief-printing");
    }
    window.addEventListener("afterprint", afterPrint);
    return () => {
      window.removeEventListener("afterprint", afterPrint);
      afterPrint();
    };
  }, []);

  function download() {
    downloadMarkdown(markdown, briefFilename());
    if (seal.state === "sealed") setSettled(true);
    const counts = seal.parts
      .filter((p) => /scored outcome|quote/.test(p))
      .join(", ");
    setNotice(counts ? `Saved as ${briefFilename()} — ${counts}.` : `Saved as ${briefFilename()}.`);
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(markdown);
      if (seal.state === "sealed") setSettled(true);
      const counts = seal.parts
        .filter((p) => /scored outcome|quote/.test(p))
        .join(", ");
      setNotice(counts ? `Brief copied — ${counts}.` : "Brief copied.");
    } catch {
      setNotice("Could not copy the brief. Download .md instead.");
    }
  }

  function print() {
    document.body.classList.add("brief-printing");
    window.print();
  }

  return (
    <div className="brief">
      <div className="brief__bar">
        <span
          className="brief__seal"
          data-sealed={seal.state === "sealed" ? "true" : "false"}
          data-settled={settled ? "true" : undefined}
          onAnimationEnd={() => setSettled(false)}
        >
          {seal.state === "sealed" ? (
            <>
              <span aria-hidden="true">✦</span>
              {"Backed by " + seal.parts.join(" · ")}
            </>
          ) : (
            "Draft — no scored outcomes yet."
          )}
        </span>
        <button
          type="button"
          ref={downloadRef}
          className="button"
          onClick={download}
        >
          Download .md
        </button>
        <button type="button" className="button button--ghost" onClick={print}>
          Print / PDF
        </button>
        <button type="button" className="button button--ghost" onClick={() => void copy()}>
          Copy
        </button>
      </div>

      {notice && (
        <p className="brief__notice" role="status">
          {notice}
        </p>
      )}

      <div className="brief__objection field">
        <label htmlFor={objectionId}>What argues against this?</label>
        <textarea
          id={objectionId}
          value={objection}
          rows={2}
          placeholder="One objection a reviewer will raise."
          onChange={(event) => setObjection(event.target.value)}
        />
        <p className="field__hint">
          Optional. It prints under Dissent, labelled author-supplied.
        </p>
      </div>

      <article className="brief__doc" aria-label="Decision brief">
        <Markdown source={markdown} />
      </article>
    </div>
  );
}
