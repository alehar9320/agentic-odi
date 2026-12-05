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
    const { data, signals } = makeService();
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

    const feed = await signals.list();
    expect(feed.map((signal) => signal.kind)).toEqual([
      "job_added",
      "outcome_scored",
      "opportunity_crossed",
    ]);
    expect(feed[1].detail).toBe("importance 5 -> 9, satisfaction 5 -> 2");
    expect(feed[2]).toMatchObject({
      severity: "urgent",
      detail: "5 -> 16",
      subject_id: outcomeId,
    });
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
    expect(feed.map((signal) => signal.kind)).toEqual(["job_added", "evidence_ingested"]);
    expect(feed[1].title).toBe('Evidence from "Interview 3": Quote');
  });

  it("dedupes a fact by its fingerprint", async () => {
    const { signals } = makeService();
    const first = await signals.record({ kind: "job_added", title: "once", discriminator: "j1" });
    const second = await signals.record({ kind: "job_added", title: "once", discriminator: "j1" });

    expect(second.id).toBe(first.id);
    expect(await signals.list()).toHaveLength(1);
  });

  it("counts unread signals and clears the count on mark-read", async () => {
    const { data, signals } = makeService();
    await data.createJob({ name: "A" });
    await data.createJob({ name: "B" });
    expect(await signals.unreadCount()).toBe(2);

    const [first] = await signals.list();
    await signals.markRead(first.id);

    expect(await signals.unreadCount()).toBe(1);
    expect((await signals.list({ unreadOnly: true }))[0].title).toBe('Job added: "B"');
  });

  it("dismisses a signal and keeps it out of the unread count", async () => {
    const { data, signals } = makeService();
    await data.createJob({ name: "A" });
    const [signal] = await signals.list();

    const dismissed = await signals.dismiss(signal.id);

    expect(dismissed.dismissed_at).not.toBeNull();
    expect(await signals.unreadCount()).toBe(0);
    expect(await signals.list()).toHaveLength(1);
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
