import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import type { AttachmentAdapter, PendingAttachment } from "@assistant-ui/react";

import {
  ATTACHMENT_READ_FAILURE,
  AttachmentReadError,
  MAX_ATTACHMENT_CHARS,
  MAX_ATTACHMENTS,
  MAX_DOCUMENT_BYTES,
  MAX_IMAGE_BYTES,
  attachmentRejection,
  attachmentState,
  createAttachmentAdapter,
  formatFileSize,
  isTextLike,
  prepareAttachment,
  tooLargeMessage,
  tooManyMessage,
} from "./attachments";

function fileOf(name: string, type: string, size = 10): File {
  const file = new File(["x"], name, { type });
  Object.defineProperty(file, "size", { value: size });
  return file;
}

const docxFixture = (name: string): File =>
  new File([readFileSync(`src/assistant/extract/__fixtures__/${name}`)], name, {
    type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  });

const pdfFixture = (name: string): File =>
  new File([readFileSync(`src/assistant/extract/__fixtures__/${name}`)], name, {
    type: "application/pdf",
  });

describe("attachmentRejection", () => {
  it("accepts a text file by extension even when the browser reports no type", () => {
    expect(attachmentRejection(fileOf("notes.md", ""))).toBeNull();
    expect(isTextLike("notes.md", "")).toBe(true);
  });

  it("accepts a small image", () => {
    expect(attachmentRejection(fileOf("shot.png", "image/png", 1024))).toBeNull();
  });

  it("accepts a .docx by name and by the OOXML content type", () => {
    expect(attachmentRejection(fileOf("brief.docx", ""))).toBeNull();
    expect(
      attachmentRejection(
        fileOf("brief", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
      ),
    ).toBeNull();
  });

  it("refuses a legacy .doc with a sentence that says what to do", () => {
    const rejection = attachmentRejection(fileOf("old.doc", "application/msword"));
    expect(rejection).toContain("old.doc");
    expect(rejection).toContain("Save it as .docx or .txt first");
    expect(rejection).toContain("old binary format is not supported");
  });

  it("refuses a .docx over the size limit before it is ever read", () => {
    const rejection = attachmentRejection(fileOf("huge.docx", "", MAX_DOCUMENT_BYTES + 1));
    expect(rejection).toContain("huge.docx");
    expect(rejection).toContain("25 MB");
  });

  it("explains that an oversized image will not be sent", () => {
    const rejection = attachmentRejection(
      fileOf("huge.png", "image/png", MAX_IMAGE_BYTES + 1),
    );
    expect(rejection).toContain("huge.png");
    expect(rejection).toContain("5 MB");
    expect(rejection).toContain("PNG");
  });

  it("rejects a file the studio cannot read with the types and limits that can", () => {
    const rejection = attachmentRejection(fileOf("deck.pptx", ""));

    expect(rejection).toContain("deck.pptx");
    expect(rejection).toContain("Markdown");
    // Every format the studio does read is named, including PDF (#698 D31).
    expect(rejection).toContain("PDF");
    expect(rejection).toContain("20,000 characters");
    expect(rejection).toContain(".docx and PDF files up to 25 MB");
    expect(rejection).toContain("5 MB");
    expect(rejection).not.toBe("deck.pptx is not supported");
  });

  it("accepts a .pdf by name and by the PDF content type", () => {
    expect(attachmentRejection(fileOf("deck.pdf", ""))).toBeNull();
    expect(attachmentRejection(fileOf("deck", "application/pdf"))).toBeNull();
  });

  it("refuses a .pdf over the size limit before it is ever read", () => {
    const rejection = attachmentRejection(fileOf("huge.pdf", "application/pdf", MAX_DOCUMENT_BYTES + 1));
    expect(rejection).toContain("huge.pdf");
    expect(rejection).toContain("25 MB");
  });

  it("rejects an image format the model cannot be sent", () => {
    const rejection = attachmentRejection(fileOf("chart.svg", "image/svg+xml"));
    expect(rejection).toContain("chart.svg");
    expect(rejection).toContain("PNG");
    expect(rejection).toContain("5 MB");
  });
});

describe("prepareAttachment", () => {
  it("gives a .docx the same shape of record as a text file", async () => {
    const text = await prepareAttachment(fileOf("notes.md", "text/markdown"));
    const docx = await prepareAttachment(docxFixture("short.docx"));
    // Same keys, so a caller cannot tell which extractor ran.
    expect(Object.keys(docx).sort()).toEqual(Object.keys(text).sort());
    expect(docx).toMatchObject({ name: "short.docx" });
    expect(typeof docx.text).toBe("string");
    expect(docx.text).toContain("Outcome-Driven Innovation in practice.");
  });

  it("caps a long .docx at the shared limit and announces the truncation", async () => {
    const docx = await prepareAttachment(docxFixture("long.docx"));
    expect(docx.text?.startsWith("Paragraph 00")).toBe(true);
    expect(docx.text).toContain("[Truncated:");
    expect((docx.text ?? "").length).toBeGreaterThan(MAX_ATTACHMENT_CHARS);
  });

  it("refuses a file whose bytes it cannot turn into content", async () => {
    await expect(prepareAttachment(docxFixture("legacy.doc"))).rejects.toBeInstanceOf(
      AttachmentReadError,
    );
  });
});

describe("prepareAttachment with a PDF", () => {
  it("gives a .pdf the same shape of record as a text file", async () => {
    const text = await prepareAttachment(fileOf("notes.md", "text/markdown"));
    const pdf = await prepareAttachment(pdfFixture("two-page.pdf"));
    expect(Object.keys(pdf).sort()).toEqual(Object.keys(text).sort());
    expect(pdf).toMatchObject({ name: "two-page.pdf" });
    expect(pdf.text).toContain("[page 1]");
    expect(pdf.text).toContain("The onboarding step takes far too long today.");
  });

  it("keeps whole pages and announces the cut in the extracted text", async () => {
    const pdf = await prepareAttachment(pdfFixture("long.pdf"));
    expect(pdf.text).toContain("[Truncated:");
    expect(pdf.text).toMatch(/\[Truncated: \d+ pages were left out/);
  });

  it("refuses a PDF with no text layer with a sentence, not a blank attachment", async () => {
    const failure = await prepareAttachment(pdfFixture("no-text-layer.pdf")).catch(
      (error) => error,
    );
    expect(failure).toBeInstanceOf(AttachmentReadError);
    expect((failure as AttachmentReadError).code).toBe("refused");
    expect((failure as AttachmentReadError).message).toContain("no text layer");
  });

  it("hands the composer a failed chip carrying the PDF's own reason", async () => {
    const states = await addedStates(createAttachmentAdapter(), pdfFixture("encrypted.pdf"));

    // One row, two states: the chip is there while the bytes are read, then it
    // carries the sentence explaining why they never became content.
    expect(states.map((state) => state.status.type)).toEqual(["running", "incomplete"]);
    expect(new Set(states.map((state) => state.id)).size).toBe(1);
    const status = states.at(-1)!.status;
    expect(status.type).toBe("incomplete");
    expect(status).toMatchObject({ reason: "error" });
    expect((status as { message?: string }).message).toContain("password");
  });
});

/**
 * A file the browser accepts by name and type but hands back nothing for: the
 * transcript is locked, the disk hiccuped, the tab lost the handle.
 */
function unreadableFile(name = "notes.md"): File {
  const file = fileOf(name, "text/markdown");
  Object.defineProperty(file, "text", {
    value: () => Promise.reject(new Error("Read interrupted")),
  });
  return file;
}

/**
 * The states assistant-ui sees from one `add()` call. The adapter may return a
 * promise or an async generator of successive states for the same attachment,
 * so the test drains it the way the runtime does.
 */
async function addedStates(adapter: AttachmentAdapter, file: File): Promise<PendingAttachment[]> {
  const result = adapter.add({ file });
  if (Symbol.asyncIterator in result) {
    const states: PendingAttachment[] = [];
    for await (const state of result) {
      states.push(state);
    }
    return states;
  }
  return [await result];
}

describe("an unreadable file", () => {
  it("names the file and says it could not be read", async () => {
    const failure = await prepareAttachment(unreadableFile()).catch((error) => error);
    expect(failure).toBeInstanceOf(AttachmentReadError);
    expect((failure as AttachmentReadError).name).toBe("notes.md");
    expect((failure as AttachmentReadError).code).toBe("unreadable");
    expect((failure as AttachmentReadError).message).toContain("Could not read notes.md");
  });

  it("hands the composer a failed attachment rather than an invisible one", async () => {
    const states = await addedStates(createAttachmentAdapter(), unreadableFile());

    expect(states.map((state) => state.status.type)).toEqual(["running", "incomplete"]);
    expect(states.at(-1)).toMatchObject({
      name: "notes.md",
      status: { type: "incomplete", reason: "error", message: ATTACHMENT_READ_FAILURE },
    });
  });

  it("keeps a readable file on the path it was already on", async () => {
    const adapter = createAttachmentAdapter();
    const states = await addedStates(adapter, fileOf("notes.md", "text/markdown"));
    expect(states.at(-1)?.status).toEqual({ type: "requires-action", reason: "composer-send" });
    const sent = await adapter.send(states[0]!);
    expect(sent.status).toEqual({ type: "complete" });
  });
});


/**
 * A text file whose bytes are actually readable, with the exact character count
 * the caller asks for. Unlike `fileOf`, `.text()` returns real content.
 */
function textFileOf(name: string, text: string): File {
  return new File([text], name, { type: "text/markdown" });
}

describe("an over-limit text file", () => {
  it("is refused rather than silently shortened, naming the file and the limit", async () => {
    const failure = await prepareAttachment(
      textFileOf("interview.md", "a".repeat(MAX_ATTACHMENT_CHARS + 5)),
    ).catch((error) => error);

    expect(failure).toBeInstanceOf(AttachmentReadError);
    expect((failure as AttachmentReadError).name).toBe("interview.md");
    expect((failure as AttachmentReadError).code).toBe("too_large");
    expect((failure as AttachmentReadError).message).toBe(tooLargeMessage("interview.md"));
    expect((failure as AttachmentReadError).message).toContain("20,000");
  });

  it("keeps the whole file when it is exactly at the limit", async () => {
    const text = "a".repeat(MAX_ATTACHMENT_CHARS);
    const prepared = await prepareAttachment(textFileOf("notes.md", text));
    expect(prepared.text).toBe(text);
    expect(prepared.text).toHaveLength(MAX_ATTACHMENT_CHARS);
  });

  it("hands the composer a failed chip that explains the limit, not a shortened file", async () => {
    const states = await addedStates(
      createAttachmentAdapter(),
      textFileOf("interview.md", "a".repeat(MAX_ATTACHMENT_CHARS + 1)),
    );

    expect(states.at(-1)).toMatchObject({
      name: "interview.md",
      status: {
        type: "incomplete",
        reason: "error",
        message: tooLargeMessage("interview.md"),
      },
    });
  });
});

// The client counts UTF-16 code units (`String.length`); the sidecar counts
// code points (`len()` on a Python `str`). For BMP text — including this file,
// whose every character is one unit in both — the two agree, so a file at the
// limit reaches the sidecar whole. They diverge only for astral characters
// (an emoji is two UTF-16 units but one code point): a file of 20,000 emoji is
// refused here as 40,000 units even though the sidecar would accept it. The
// client is the stricter of the two, so nothing that passes the client is cut
// by the sidecar; neither limit is changed to paper over the difference.
describe("the client and sidecar character caps", () => {
  it("agree for BMP text at the shared limit", () => {
    const bmp = "a".repeat(MAX_ATTACHMENT_CHARS);
    expect(bmp.length).toBe(MAX_ATTACHMENT_CHARS);
    expect([...bmp].length).toBe(MAX_ATTACHMENT_CHARS);
  });

  it("counts an astral character as two units on the client, one code point on the sidecar", () => {
    const emoji = "🎯";
    expect(emoji.length).toBe(2);
    expect([...emoji].length).toBe(1);
  });

  it("accepts a 20,000-unit file that carries an emoji, because the client is the stricter count", async () => {
    const text = "a".repeat(MAX_ATTACHMENT_CHARS - 2) + "🎯";
    expect(text.length).toBe(MAX_ATTACHMENT_CHARS);
    expect([...text].length).toBeLessThan(MAX_ATTACHMENT_CHARS);

    const prepared = await prepareAttachment(textFileOf("notes.md", text));
    expect(prepared.text).toBe(text);
  });
});

describe("formatFileSize", () => {
  it("reads at a human scale", () => {
    expect(formatFileSize(512)).toBe("512 B");
    expect(formatFileSize(2048)).toBe("2 KB");
    expect(formatFileSize(3 * 1024 * 1024)).toBe("3.0 MB");
  });

  it("says nothing when there is no size to report", () => {
    expect(formatFileSize(0)).toBe("");
  });
});

describe("the adapter's first state", () => {
  it("shows the row before the bytes are read, then the same row ready", async () => {
    const states = await addedStates(
      createAttachmentAdapter(),
      fileOf("notes.md", "text/markdown"),
    );

    expect(states.map((state) => state.status.type)).toEqual(["running", "requires-action"]);
    expect(states.map((state) => state.id)).toEqual([states[0]!.id, states[0]!.id]);
  });
});

describe("attachmentState", () => {
  it("reads the four states from the runtime's own status", () => {
    expect(attachmentState({ type: "running", reason: "uploading", progress: 0.5 })).toBe(
      "reading",
    );
    expect(attachmentState({ type: "requires-action", reason: "composer-send" })).toBe("ready");
    expect(attachmentState({ type: "complete" })).toBe("ready");
    expect(
      attachmentState({ type: "incomplete", reason: "error", message: ATTACHMENT_READ_FAILURE }),
    ).toBe("failed");
  });

  it("reads a pause with nothing to explain as a refusal", () => {
    expect(attachmentState({ type: "incomplete", reason: "upload-paused" })).toBe("refused");
  });
});

describe("tooManyMessage", () => {
  it("names the file and the count limit", () => {
    expect(tooManyMessage("notes-6.txt")).toContain("notes-6.txt");
    expect(tooManyMessage("notes-6.txt")).toContain("5-file");
  });
});

describe("adapter-level attachment guards (#859)", () => {
  it("rejects an oversized image before yielding a chip", async () => {
    const adapter = createAttachmentAdapter();
    const oversized = fileOf("huge.png", "image/png", MAX_IMAGE_BYTES + 1);

    await expect(addedStates(adapter, oversized)).rejects.toThrow(
      /larger than the 5 MB limit for PNG, JPEG, WebP, and GIF images/,
    );
  });

  it("rejects additions past MAX_ATTACHMENTS including concurrent in-flight adds", async () => {
    let existing = MAX_ATTACHMENTS - 2;
    const adapter = createAttachmentAdapter({
      getAttachmentCount: () => existing,
    });
    const results = await Promise.allSettled([
      addedStates(adapter, fileOf("a.md", "text/markdown")),
      addedStates(adapter, fileOf("b.md", "text/markdown")),
      addedStates(adapter, fileOf("c.md", "text/markdown")),
    ]);

    expect(results[0]?.status).toBe("fulfilled");
    expect(results[1]?.status).toBe("fulfilled");
    expect(results[2]?.status).toBe("rejected");
    if (results[2]?.status === "rejected") {
      expect(String(results[2].reason)).toContain(`exceeds the ${MAX_ATTACHMENTS}-file`);
    }

    existing = MAX_ATTACHMENTS;
    await expect(addedStates(adapter, fileOf("d.md", "text/markdown"))).rejects.toThrow(
      `d.md exceeds the ${MAX_ATTACHMENTS}-file attachment limit.`,
    );
  });

  it("does not double-count a reading attachment once its running row is published", async () => {
    const publishedIds: string[] = Array.from(
      { length: MAX_ATTACHMENTS - 2 },
      (_, idx) => `existing-${idx}`,
    );
    const adapter = createAttachmentAdapter({
      getAttachmentIds: () => publishedIds,
    });

    const first = adapter.add({ file: fileOf("a.md", "text/markdown") });
    expect(Symbol.asyncIterator in first).toBe(true);
    if (!(Symbol.asyncIterator in first)) {
      throw new Error("expected async generator");
    }
    const firstYield = await first.next();
    expect(firstYield.done).toBe(false);
    if (!firstYield.done) {
      expect(firstYield.value.status.type).toBe("running");
      // Simulates assistant-ui publishing the running row into composer.attachments
      // while `first` is still in flight.
      publishedIds.push(firstYield.value.id);
    }

    // One slot remains (MAX_ATTACHMENTS - 1 active): adding a second file must succeed.
    const secondStates = await addedStates(adapter, fileOf("b.md", "text/markdown"));
    expect(secondStates.at(-1)?.status.type).toBe("requires-action");
    publishedIds.push(secondStates[0]!.id);

    // All slots are now filled: a third file must be rejected.
    await expect(addedStates(adapter, fileOf("c.md", "text/markdown"))).rejects.toThrow(
      `c.md exceeds the ${MAX_ATTACHMENTS}-file attachment limit.`,
    );

    // Finish draining the first generator cleanly.
    while (!(await first.next()).done) {
      // drain
    }
  });
});
