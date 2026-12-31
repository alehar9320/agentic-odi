/**
 * The SSE reader: split chunks, CRLF/CR lines, multi-line data, comments, id/retry tracking, [DONE], the end() flush, and the 1 MiB guard.
 */
import { describe, expect, it } from "vitest";

import { createSseParser } from "./sse";

describe("createSseParser", () => {
  it("parses complete frames into typed events", () => {
    const parser = createSseParser();

    const events = parser.push(
      'event: delta\ndata: {"text":"hi"}\n\nevent: message\ndata: {"content":"hi"}\n\n',
    );

    expect(events).toEqual([
      { event: "delta", data: { text: "hi" } },
      { event: "message", data: { content: "hi" } },
    ]);
  });

  it("buffers frames that are split across chunks", () => {
    const parser = createSseParser();

    expect(parser.push('event: status\ndata: {"ph')).toEqual([]);
    expect(parser.push('ase":"model"}\n\n')).toEqual([
      { event: "status", data: { phase: "model" } },
    ]);
  });

  it("parses tool and canvas_dirty frames", () => {
    const parser = createSseParser();

    const events = parser.push(
      'event: tool\ndata: {"name":"get_jobs","status":"start"}\n\nevent: canvas_dirty\ndata: {"value":true}\n\n',
    );

    expect(events).toEqual([
      { event: "tool", data: { name: "get_jobs", status: "start" } },
      { event: "canvas_dirty", data: { value: true } },
    ]);
  });

  it("parses connector frames", () => {
    const parser = createSseParser();

    const events = parser.push('event: connector\ndata: {"action":"registered","name":"gong"}\n\n');

    expect(events).toEqual([{ event: "connector", data: { action: "registered", name: "gong" } }]);
  });

  it("ignores comment lines and unknown fields", () => {
    const parser = createSseParser();

    const events = parser.push(
      ': keep-alive\nevent: delta\nunknown-field: x\ndata: {"text":"hi"}\n\n',
    );

    expect(events).toEqual([{ event: "delta", data: { text: "hi" } }]);
  });

  it("joins multi-line data with a newline before parsing", () => {
    const parser = createSseParser();

    const events = parser.push('event: delta\ndata: {\ndata: "text": "hi"\ndata: }\n\n');

    expect(events).toEqual([{ event: "delta", data: { text: "hi" } }]);
  });

  it("parses a CRLF stream", () => {
    const parser = createSseParser();

    const events = parser.push('event: delta\r\ndata: {"text":"hi"}\r\n\r\n');

    expect(events).toEqual([{ event: "delta", data: { text: "hi" } }]);
  });

  it("parses a CR-only stream (a trailing CR is held until end())", () => {
    const parser = createSseParser();

    expect(parser.push('event: delta\rdata: {"text":"hi"}\r\r')).toEqual([]);
    expect(parser.end()).toEqual([{ event: "delta", data: { text: "hi" } }]);
  });

  it("does not treat a chunk ending in CR as a line terminator yet", () => {
    const parser = createSseParser();

    expect(parser.push('event: delta\r\ndata: {"text":"hi"}\r')).toEqual([]);
    expect(parser.push("\n\r\n")).toEqual([{ event: "delta", data: { text: "hi" } }]);
  });

  it("accepts data without a space after the colon", () => {
    const parser = createSseParser();

    expect(parser.push('event: delta\ndata:{"text":"hi"}\n\n')).toEqual([
      { event: "delta", data: { text: "hi" } },
    ]);
  });

  it("strips exactly one leading space from a field value", () => {
    const parser = createSseParser();

    // Non-JSON payloads keep the existing error fallback; the leading space
    // surviving in the message is what proves exactly one space was stripped.
    expect(parser.push("event: note\ndata:  indented\n\n")).toEqual([
      { event: "error", data: { message: " indented" } },
    ]);
  });

  it("carries id and retry on the event and tracks them on the parser", () => {
    const parser = createSseParser();

    const events = parser.push('retry: 1500\nid: turn-1:7\nevent: delta\ndata: {"text":"hi"}\n\n');

    expect(events).toEqual([{ event: "delta", data: { text: "hi" }, id: "turn-1:7", retry: 1500 }]);
    expect(parser.lastEventId).toBe("turn-1:7");
    expect(parser.retryMs).toBe(1500);
  });

  it("advances lastEventId only when the frame is dispatched", () => {
    const parser = createSseParser();

    // An `id:` line that arrives without its terminating blank line belongs to
    // a frame a drop cut in half: resuming from it would skip that frame, so
    // the parser must still point at the previous complete one.
    expect(parser.push('id: a1:1\nevent: delta\ndata: {"text":"Hel"}\n\n')).toHaveLength(1);
    expect(parser.push('id: a1:2\nevent: delta\ndata: {"te')).toEqual([]);
    expect(parser.lastEventId).toBe("a1:1");

    expect(parser.push('xt":"llo"}\n\n')).toHaveLength(1);
    expect(parser.lastEventId).toBe("a1:2");
  });

  it("ignores an id containing NUL and a non-numeric retry", () => {
    const parser = createSseParser();

    parser.push("id: a\u0000b\nretry: soon\nevent: delta\ndata: {}\n\n");

    expect(parser.lastEventId).toBeNull();
    expect(parser.retryMs).toBeNull();
  });

  it("dispatches nothing for a blank line with no data lines", () => {
    const parser = createSseParser();

    expect(parser.push("retry: 1500\n\n")).toEqual([]);
    expect(parser.retryMs).toBe(1500);
  });

  it("maps the [DONE] sentinel to a done event", () => {
    const parser = createSseParser();

    expect(parser.push("data: [DONE]\n\n")).toEqual([{ event: "done", data: {} }]);
  });

  it("flushes a final unterminated frame on end()", () => {
    const parser = createSseParser();

    expect(parser.push('event: message\ndata: {"content":"hi"}')).toEqual([]);
    expect(parser.end()).toEqual([{ event: "message", data: { content: "hi" } }]);
    expect(parser.end()).toEqual([]);
  });

  it("yields the same events one byte at a time as in a single chunk", () => {
    const stream =
      ': hi\r\nevent: delta\r\ndata: {"text":"a"}\r\n\r\nid: t:2\nevent: message\ndata: {"content":"a"}\n\n';
    const whole = createSseParser().push(stream);
    const bytewiseParser = createSseParser();
    const bytewise = [...stream].flatMap((ch) => bytewiseParser.push(ch));

    expect(bytewise).toEqual(whole);
  });

  it("drops a frame larger than 1 MiB without a terminator, with one error event", () => {
    const parser = createSseParser();
    const oversized = "data: " + "x".repeat(1024 * 1024 + 1);

    const events = parser.push(oversized);

    expect(events).toHaveLength(1);
    expect(events[0].event).toBe("error");
    expect(parser.push('event: delta\ndata: {"text":"ok"}\n\n')).toEqual([
      { event: "delta", data: { text: "ok" } },
    ]);
  });

  it("drops repeated short data lines exceeding 1 MiB without a blank separator", () => {
    const parser = createSseParser();
    const line = "data: " + "x".repeat(94) + "\n"; // 101 chars including newline
    const chunk = line.repeat(2000); // ~202 KB per chunk

    const events = [];
    for (let i = 0; i < 6; i++) {
      events.push(...parser.push(chunk));
    }

    expect(events).toHaveLength(1);
    expect(events[0].event).toBe("error");
    expect(parser.push('event: delta\ndata: {"text":"ok"}\n\n')).toEqual([
      { event: "delta", data: { text: "ok" } },
    ]);
  });

  it("parses memory frames, the agent's proposals", () => {
    const parser = createSseParser();

    const events = parser.push(
      'event: memory\ndata: {"observation":{"id":"o-1","text":"Approvals are the bottleneck","category":"constraint","status":"proposed"}}\n\n',
    );

    expect(events).toEqual([
      {
        event: "memory",
        data: {
          observation: {
            id: "o-1",
            text: "Approvals are the bottleneck",
            category: "constraint",
            status: "proposed",
          },
        },
      },
    ]);
  });
});
