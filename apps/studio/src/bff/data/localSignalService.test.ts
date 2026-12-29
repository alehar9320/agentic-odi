/**
 * The local catch-up inbox (#1290): with no sidecar the browser records the same
 * facts, at the same moments, with the same titles — so the Studio's bell fills
 * without a server to ask.
 */
import { describe, expect, it } from "vitest";

import { MemoryLocalStore } from "../store/memoryStore";
import { LocalDataService } from "./localDataService";
import { LocalSignalService, opportunityCrossing } from "./localSignalService";

function makeService() {
  const store = new MemoryLocalStore();
  return { store, data: new LocalDataService(store), signals: new LocalSignalService(store) };
}

describe("opportunityCrossing", () => {
  it("treats a score strictly above 10 as underserved, as the sidecar does", () => {
    // isUnderserved: score > UNDERSERVED_THRESHOLD (10), so 10 has crossed nothing.
    expect(opportunityCrossing(10, 11)).toEqual({ direction: "up", severity: "urgent" });
    expect(opportunityCrossing(9, 10)).toBeNull();
    expect(opportunityCrossing(11, 10)).toEqual({ direction: "down", severity: "notice" });
    expect(opportunityCrossing(11, 12)).toBeNull();
    expect(opportunityCrossing(null, 11)).toEqual({ direction: "up", severity: "urgent" });
  });
});

describe("LocalSignalService", () => {
  it("records a job-added signal when a job is created", async () => {
    const { data, signals } = makeService();
    const job = await data.createJob({ name: "Reduce onboarding time" });

    const feed = await signals.list();
    expect(feed).toHaveLength(1);
    expect(feed[0]).toMatchObject({
      kind: "job_added",
      title: 'Job added: "Reduce onboarding time"',
      subject_kind: "job",
      subject_id: job.id,
      severity: "info",
      read_at: null,
      dismissed_at: null,
      suppressed: false,
    });
  });

  it("records a re-score and the crossing it caused, in that order", async () => {
    const { store, data, signals } = makeService();
    const job = await data.createJob({ name: "Job" });
    const outcome = await data.addOutcome({
      job_id: job.id,
      statement: "Ship faster",
      importance: 5,
      satisfaction: 5,
    });

    const outcomeId = outcome.id;
    if (!outcomeId) {
      throw new Error("addOutcome returned an outcome with no id");
    }

    await data.updateOutcome(outcomeId, { importance: 9, satisfaction: 2 });

    // Public list is newest-first; snapshot preserves oldest-first order.
    const feed = await signals.list();
    expect(feed.map((signal) => signal.kind)).toEqual([
      "opportunity_crossed",
      "outcome_scored",
      "job_added",
    ]);
    expect(feed[0]).toMatchObject({
      severity: "urgent",
      detail: "5 -> 16",
      subject_id: outcomeId,
    });
    expect(feed[1].detail).toBe("importance 5 -> 9, satisfaction 5 -> 2");

    const snapshot = await store.snapshot();
    expect(snapshot.signals?.map((signal) => signal.kind)).toEqual([
      "job_added",
      "outcome_scored",
      "opportunity_crossed",
    ]);
  });

  it("records evidence ingestion", async () => {
    const { data, signals } = makeService();
    const job = await data.createJob({ name: "Job" });
    await data.addEvidence({
      source_name: "Interview 3",
      name: "Quote",
      content: "It takes too long.",
      job_id: job.id,
    });

    const feed = await signals.list();
    expect(feed.map((signal) => signal.kind)).toEqual(["evidence_ingested", "job_added"]);
    expect(feed[0].title).toBe('Evidence from "Interview 3": Quote');
  });

  it("dedupes a fact by its fingerprint, including dismissed signals", async () => {
    const { signals } = makeService();
    const first = await signals.record({ kind: "job_added", title: "once", discriminator: "j1" });
    await signals.dismiss(first.id);
    const second = await signals.record({ kind: "job_added", title: "once", discriminator: "j1" });

    expect(second.id).toBe(first.id);
    expect(await signals.list()).toEqual([]);
  });

  it("counts unread signals and clears the count on mark-read", async () => {
    const { data, signals } = makeService();
    await data.createJob({ name: "A" });
    await data.createJob({ name: "B" });
    expect(await signals.unreadCount()).toBe(2);

    const a = (await signals.list()).find((signal) => signal.title === 'Job added: "A"');
    if (!a) {
      throw new Error("Expected signal for Job A");
    }
    await signals.markRead(a.id);

    expect(await signals.unreadCount()).toBe(1);
    expect((await signals.list({ unreadOnly: true }))[0].title).toBe('Job added: "B"');
  });

  it("dismisses a signal, excludes it from the public list, and keeps it in snapshots", async () => {
    const { store, data, signals } = makeService();
    await data.createJob({ name: "A" });
    await data.createJob({ name: "B" });
    const feedBefore = await signals.list();
    const signalA = feedBefore.find((item) => item.title === 'Job added: "A"')!;
    const signalB = feedBefore.find((item) => item.title === 'Job added: "B"')!;

    const dismissed = await signals.dismiss(signalA.id);

    expect(dismissed.dismissed_at).not.toBeNull();
    expect(dismissed.read_at).not.toBeNull();
    expect(await signals.unreadCount()).toBe(1);
    const feedAfter = await signals.list();
    expect(feedAfter.map((item) => item.id)).toEqual([signalB.id]);
    expect((await store.snapshot()).signals).toHaveLength(2);
  });

  it("returns the newest signals when a limit is applied rather than starving behind older read rows", async () => {
    const { signals } = makeService();
    for (let i = 1; i <= 55; i += 1) {
      const created = await signals.record({
        kind: "job_added",
        title: `Job ${i}`,
        discriminator: `j-${i}`,
      });
      if (i <= 52) {
        await signals.markRead(created.id);
      }
    }

    const page = await signals.list({ limit: 50 });
    expect(page).toHaveLength(50);
    expect(page[0].title).toBe("Job 55");
    expect(page.slice(0, 3).map((item) => item.title)).toEqual(["Job 55", "Job 54", "Job 53"]);
  });

  it("preserves dismissal when markRead lands after dismiss", async () => {
    const { signals } = makeService();
    const created = await signals.record({
      kind: "job_added",
      title: "Race check",
      discriminator: "race-1",
    });

    const dismissed = await signals.dismiss(created.id);
    const afterMarkRead = await signals.markRead(created.id);

    expect(afterMarkRead.dismissed_at).toBe(dismissed.dismissed_at);
    expect(afterMarkRead.read_at).not.toBeNull();
    expect(await signals.list()).toEqual([]);
  });

  it("survives a snapshot round trip", async () => {
    const { store, data } = makeService();
    await data.createJob({ name: "A" });
    const snapshot = await store.snapshot();

    const restored = new MemoryLocalStore();
    await restored.restore(snapshot);

    expect(await new LocalSignalService(restored).list()).toHaveLength(1);
  });
});
