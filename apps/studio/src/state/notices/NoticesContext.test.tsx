// A toast's auto-dismiss timer must not outlive the provider: a timer left
// running past unmount updates state into a torn-down window, which is the
// unhandled error that turned the Studio job red with every test passing.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NoticesProvider, useNoticesActions, useToasts } from "./NoticesContext";

function Toasts() {
  const toasts = useToasts();
  return (
    <ul>
      {toasts.map((toast) => (
        <li key={toast.id}>{toast.message}</li>
      ))}
    </ul>
  );
}

function Controls() {
  const { pushToast, dismissToast } = useNoticesActions();
  return (
    <>
      <button type="button" onClick={() => pushToast("info", "Saved.", { durationMs: 1000 })}>
        push
      </button>
      <button type="button" onClick={() => pushToast("error", "Could not save.", { durationMs: 30_000 })}>
        push-slow
      </button>
      <button type="button" onClick={() => dismissToast(1)}>
        dismiss-first
      </button>
    </>
  );
}

function renderNotices() {
  return render(
    <NoticesProvider>
      <Controls />
      <Toasts />
    </NoticesProvider>,
  );
}

describe("NoticesProvider auto-dismiss timers", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("removes a toast once its duration elapses", () => {
    vi.useFakeTimers();
    renderNotices();

    fireEvent.click(screen.getByText("push"));
    expect(screen.getByText("Saved.")).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.queryByText("Saved.")).not.toBeInTheDocument();
  });

  it("cancels a toast's timer when it is dismissed early", () => {
    vi.useFakeTimers();
    renderNotices();
    const before = vi.getTimerCount();

    fireEvent.click(screen.getByText("push"));
    expect(vi.getTimerCount()).toBe(before + 1);

    fireEvent.click(screen.getByText("dismiss-first"));
    expect(vi.getTimerCount()).toBe(before);
  });

  it("leaves no timer behind when the provider unmounts", () => {
    vi.useFakeTimers();
    const { unmount } = renderNotices();
    const before = vi.getTimerCount();

    fireEvent.click(screen.getByText("push"));
    fireEvent.click(screen.getByText("push-slow"));
    expect(vi.getTimerCount()).toBe(before + 2);

    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
