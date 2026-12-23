export interface RawSseEvent {
  event: string;
  data: Record<string, unknown>;
  id?: string;
  retry?: number;
}

export interface SseParser {
  push(chunk: string): RawSseEvent[];
  end(): RawSseEvent[];
  readonly lastEventId: string | null;
  readonly retryMs: number | null;
}

/** A frame larger than this without a terminator is dropped (1 MiB). */
const MAX_FRAME_CHARS = 1024 * 1024;

export function createSseParser(): SseParser {
  let buffer = "";
  let eventType = "";
  let dataLines: string[] = [];
  let frameId: string | undefined;
  let frameRetry: number | undefined;
  let frameChars = 0;
  let lastEventId: string | null = null;
  let retryMs: number | null = null;
  let ended = false;

  function dispatch(events: RawSseEvent[]): void {
    // The last event ID advances when a frame is dispatched, never when its
    // `id:` line alone arrives (SSE spec, "dispatch the event" step 1). A drop
    // mid-frame must therefore resume from the last complete frame, so the
    // replay can resend the frame it cut in half (#344).
    if (frameId !== undefined) {
      lastEventId = frameId;
    }
    if (dataLines.length === 0) {
      eventType = "";
      frameId = undefined;
      frameRetry = undefined;
      frameChars = 0;
      return;
    }
    const joined = dataLines.join("\n");
    const event = eventType || "message";
    const idPart = frameId !== undefined ? { id: frameId } : {};
    const retryPart = frameRetry !== undefined ? { retry: frameRetry } : {};
    dataLines = [];
    eventType = "";
    frameId = undefined;
    frameRetry = undefined;
    frameChars = 0;

    if (joined === "[DONE]") {
      events.push({ event: "done", data: {}, ...idPart, ...retryPart });
      return;
    }
    try {
      events.push({ event, data: JSON.parse(joined) as Record<string, unknown>, ...idPart, ...retryPart });
    } catch {
      events.push({ event: "error", data: { message: joined }, ...idPart, ...retryPart });
    }
  }

  function processLine(line: string, events: RawSseEvent[]): void {
    if (line === "") {
      dispatch(events);
      return;
    }
    frameChars += line.length + 1;
    if (line.startsWith(":")) {
      return;
    }
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) {
      value = value.slice(1);
    }
    if (field === "data") {
      dataLines.push(value);
    } else if (field === "event") {
      eventType = value;
    } else if (field === "id") {
      if (!value.includes("\0")) {
        frameId = value;
      }
    } else if (field === "retry") {
      if (/^\d+$/.test(value)) {
        retryMs = Number.parseInt(value, 10);
        frameRetry = retryMs;
      }
    }
    // Unknown fields are ignored, not errors.
  }

  function drainLines(atEnd: boolean, events: RawSseEvent[]): void {
    for (;;) {
      // Find the next line terminator, holding a trailing CR that might be
      // half of a CRLF split across chunks.
      let end = -1;
      let termLen = 0;
      for (let i = 0; i < buffer.length; i++) {
        const ch = buffer[i];
        if (ch === "\n") {
          end = i;
          termLen = 1;
          break;
        }
        if (ch === "\r") {
          if (i + 1 >= buffer.length) {
            if (!atEnd) {
              return;
            }
            end = i;
            termLen = 1;
          } else if (buffer[i + 1] === "\n") {
            end = i;
            termLen = 2;
          } else {
            end = i;
            termLen = 1;
          }
          break;
        }
      }
      if (end === -1) {
        return;
      }
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + termLen);
      processLine(line, events);
      if (checkOversized(events)) {
        return;
      }
    }
  }

  function checkOversized(events: RawSseEvent[]): boolean {
    if (frameChars + buffer.length > MAX_FRAME_CHARS) {
      buffer = "";
      dataLines = [];
      eventType = "";
      frameId = undefined;
      frameRetry = undefined;
      frameChars = 0;
      events.push({
        event: "error",
        data: { message: "SSE frame exceeded 1 MiB without a terminator; dropped." },
      });
      return true;
    }
    return false;
  }

  return {
    get lastEventId() {
      return lastEventId;
    },
    get retryMs() {
      return retryMs;
    },
    push(chunk: string): RawSseEvent[] {
      const events: RawSseEvent[] = [];
      if (ended) {
        return events;
      }
      buffer += chunk;
      drainLines(false, events);
      checkOversized(events);
      return events;
    },
    end(): RawSseEvent[] {
      if (ended) {
        return [];
      }
      ended = true;
      const events: RawSseEvent[] = [];
      drainLines(true, events);
      if (buffer.length > 0) {
        const line = buffer;
        buffer = "";
        processLine(line, events);
      }
      dispatch(events);
      return events;
    },
  };
}
