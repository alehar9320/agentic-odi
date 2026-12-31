// A toast's auto-dismiss timer must not outlive the provider: a timer left
// running past unmount updates state into a torn-down window, which is the
// unhandled error that turned the Studio job red with every test passing.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BannerProvider } from "../../banners/BannerProvider";
import { BannerStack } from "../../banners/BannerStack";
import { BannerToasts } from "../../banners/BannerToasts";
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
      <button type="button" onClick={() => pushToast("info", "Slow.", { durationMs: 30_000 })}>
        push-slow
      </button>
      <button type="button" onClick={() => pushToast("error", "boom")}>
        fail
      </button>
      <button type="button" onClick={() => pushToast("success", "ok")}>
        succeed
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

describe("NoticesProvider toast timers", () => {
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

  it("keeps an error toast until it is dismissed, not for six seconds", () => {
    vi.useFakeTimers();
    renderNotices();

    fireEvent.click(screen.getByText("fail"));
    expect(screen.getByText("boom")).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(screen.getByText("boom")).toBeInTheDocument();

    fireEvent.click(screen.getByText("dismiss-first"));
    expect(screen.queryByText("boom")).not.toBeInTheDocument();
  });

  it("still expires a success toast on its own", () => {
    vi.useFakeTimers();
    renderNotices();

    fireEvent.click(screen.getByText("succeed"));
    expect(screen.getByText("ok")).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(6000);
    });
    expect(screen.queryByText("ok")).not.toBeInTheDocument();
  });

  it("does not expire a queued confirmation while three persistent errors hold the visible slots", () => {
    vi.useFakeTimers();
    renderNotices();

    fireEvent.click(screen.getByText("fail"));
    fireEvent.click(screen.getByText("fail"));
    fireEvent.click(screen.getByText("fail"));
    act(() => {
      vi.advanceTimersByTime(10_000);
    });

    fireEvent.click(screen.getByText("succeed"));
    expect(screen.getByText("ok")).toBeInTheDocument();

    // Hidden behind 3 persistent errors, the confirmation must not expire unseen.
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(screen.getByText("ok")).toBeInTheDocument();

    // Once one error is dismissed, the confirmation takes the open slot and
    // gets its full six-second display window before expiring.
    fireEvent.click(screen.getByText("dismiss-first"));
    act(() => {
      vi.advanceTimersByTime(5999);
    });
    expect(screen.getByText("ok")).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.queryByText("ok")).not.toBeInTheDocument();
  });

  it("shows a queued export confirmation for its full window once a persistent error is dismissed in the banner stack", () => {
    vi.useFakeTimers();
    function StackControls() {
      const { pushToast, dismissToast } = useNoticesActions();
      return (
        <>
          <button type="button" onClick={() => pushToast("error", "Request failed")}>
            err
          </button>
          <button type="button" onClick={() => pushToast("success", "Saved chat.md")}>
            export
          </button>
          <button type="button" onClick={() => dismissToast(1)}>
            clear-err-1
          </button>
        </>
      );
    }

    render(
      <NoticesProvider>
        <BannerProvider>
          <BannerToasts />
          <StackControls />
          <BannerStack />
        </BannerProvider>
      </NoticesProvider>,
    );

    fireEvent.click(screen.getByText("err"));
    fireEvent.click(screen.getByText("err"));
    fireEvent.click(screen.getByText("err"));
    act(() => {
      vi.advanceTimersByTime(10_000);
    });

    fireEvent.click(screen.getByText("export"));
    expect(screen.queryByText("Saved chat.md")).not.toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(15_000);
    });
    expect(screen.queryByText("Saved chat.md")).not.toBeInTheDocument();

    fireEvent.click(screen.getByText("clear-err-1"));
    expect(screen.getByText("Saved chat.md")).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(5999);
    });
    expect(screen.getByText("Saved chat.md")).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.queryByText("Saved chat.md")).not.toBeInTheDocument();
  });
});
