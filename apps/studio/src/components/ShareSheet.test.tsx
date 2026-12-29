import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ShareSheet } from "./ShareSheet";
import type { ShareLink, SharedArtifactPayload } from "../types";

const DAY = 24 * 60 * 60 * 1000;

function link(overrides: Partial<ShareLink> = {}): ShareLink {
  return {
    id: "share-1",
    token: "odi_sh_abc123",
    url: "http://127.0.0.1:8100/s/odi_sh_abc123",
    expires_at: new Date(Date.now() + 7 * DAY).toISOString(),
    shareable: true,
    ...overrides,
  };
}

let writeText: ReturnType<typeof vi.fn>;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.mocked(currentShareOrigin).mockReturnValue("http://localhost:3000");
});

function stubClipboard(): void {
  writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText },
    configurable: true,
  });
}

const mockCurrentShareOrigin = vi.hoisted(() => vi.fn(() => "http://localhost:3000"));

vi.mock("../lib/shareUrl", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/shareUrl")>();
  return {
    ...actual,
    currentShareOrigin: mockCurrentShareOrigin,
  };
});

import { currentShareOrigin } from "../lib/shareUrl";

describe("ShareSheet", () => {
  it("renders nothing while closed", () => {
    const { container } = render(
      <ShareSheet isOpen={false} onClose={() => undefined} onCreate={vi.fn()} />,
    );

    expect(container).toBeEmptyDOMElement();
  });

  it("exposes an accessible name through the dialog role", () => {
    render(<ShareSheet isOpen onClose={() => undefined} onCreate={vi.fn()} />);

    expect(
      screen.getByRole("dialog", { name: "Share a read-only link" }),
    ).toBeInTheDocument();
  });

  it("mints a link for the chosen duration and offers it to copy", async () => {
    stubClipboard();
    const onCreate = vi.fn(async () => link());
    render(<ShareSheet isOpen onClose={() => undefined} onCreate={onCreate} />);

    fireEvent.change(screen.getByLabelText(/expires/i), { target: { value: "14" } });
    fireEvent.click(screen.getByRole("button", { name: /create link/i }));

    await waitFor(() => expect(onCreate).toHaveBeenCalledWith(14));
    const copy = await screen.findByRole("button", { name: /copy link/i });
    fireEvent.click(copy);

    expect(writeText).toHaveBeenCalledWith(
      expect.stringContaining("/shared/odi_sh_abc123"),
    );
  });

  it("says the link cannot be revoked when the store offers no revoke", async () => {
    const onCreate = vi.fn(async () => link());
    render(<ShareSheet isOpen onClose={() => undefined} onCreate={onCreate} />);

    fireEvent.click(screen.getByRole("button", { name: /create link/i }));

    expect(
      await screen.findByText(/cannot be revoked from this build/i),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /revoke/i })).toBeNull();
  });

  it("offers revoke when the store supports it, and says so", async () => {
    const onCreate = vi.fn(async () => link());
    const onRevoke = vi.fn(async () => {});
    render(
      <ShareSheet isOpen onClose={() => undefined} onCreate={onCreate} onRevoke={onRevoke} />,
    );

    fireEvent.click(screen.getByRole("button", { name: /create link/i }));
    const revoke = await screen.findByRole("button", { name: /revoke link/i });
    fireEvent.click(revoke);

    await waitFor(() => expect(onRevoke).toHaveBeenCalledWith("share-1"));
    expect(await screen.findByText(/no longer works/i)).toBeInTheDocument();
  });

  it("says the link only opens on this machine when it is not shareable, and keeps the copy button", async () => {
    const onCreate = vi.fn(async () => link({ shareable: false }));
    render(<ShareSheet isOpen onClose={() => undefined} onCreate={onCreate} />);

    fireEvent.click(screen.getByRole("button", { name: /create link/i }));

    expect(
      await screen.findByText(/This link only opens on this machine/i),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /copy link/i }),
    ).toBeInTheDocument();
  });

  it("reports a failure instead of promising a link it did not mint", async () => {
    const onCreate = vi.fn(async () => {
      throw new Error("The sidecar is unreachable.");
    });
    render(<ShareSheet isOpen onClose={() => undefined} onCreate={onCreate} />);

    fireEvent.click(screen.getByRole("button", { name: /create link/i }));

    expect((await screen.findByRole("alert")).textContent).toMatch(/unreachable/i);
    expect(screen.queryByRole("button", { name: /copy link/i })).toBeNull();
  });

  it("closes on Escape", () => {
    const onClose = vi.fn();
    render(<ShareSheet isOpen onClose={onClose} onCreate={vi.fn()} />);

    // The primitive dismisses on a keydown it receives from the document,
    // which is where a real Escape lands before it bubbles to the window.
    fireEvent.keyDown(document, { key: "Escape" });

    expect(onClose).toHaveBeenCalled();
  });

  it("renders Download as file with no link input or Copy link under tauri://localhost", async () => {
    stubClipboard();
    vi.mocked(currentShareOrigin).mockReturnValue("tauri://localhost");
    const payload: SharedArtifactPayload = {
      kind: "landscape",
      expires_at: "",
      generated_at: new Date().toISOString(),
      source: "local",
      jobs: [{ id: "J-1", name: "Deploy Service" }],
      outcomes: [
        {
          id: "O-101",
          statement: "Minimize time spent syncing secrets",
          importance: 9,
          satisfaction: 2,
          opportunity_score: 16,
        },
      ],
    };

    render(
      <ShareSheet
        isOpen
        onClose={() => undefined}
        onCreate={vi.fn()}
        snapshotSource={payload}
      />,
    );

    expect(
      await screen.findByText(/Sharing links need the web Studio/i),
    ).toBeInTheDocument();
    expect(
      await screen.findByRole("button", { name: /download as file/i }),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText(/shareable link/i)).toBeNull();
    expect(screen.queryByRole("button", { name: /copy link/i })).toBeNull();
    expect(screen.queryByText(/tauri/i)).toBeNull();
  });

  it("renders Download as file with no link input or Copy link under http://tauri.localhost", async () => {
    stubClipboard();
    vi.mocked(currentShareOrigin).mockReturnValue("http://tauri.localhost");
    const payload: SharedArtifactPayload = {
      kind: "landscape",
      expires_at: "",
      generated_at: new Date().toISOString(),
      source: "local",
      jobs: [{ id: "J-1", name: "Deploy Service" }],
    };

    render(
      <ShareSheet
        isOpen
        onClose={() => undefined}
        onCreate={vi.fn()}
        snapshotSource={payload}
      />,
    );

    expect(
      await screen.findByText(/Sharing links need the web Studio/i),
    ).toBeInTheDocument();
    expect(
      await screen.findByRole("button", { name: /download as file/i }),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText(/shareable link/i)).toBeNull();
    expect(screen.queryByRole("button", { name: /copy link/i })).toBeNull();
    expect(screen.queryByText(/tauri/i)).toBeNull();
  });

  it("offers Download as file instead of Create link for a minted body on a non-shareable origin", async () => {
    vi.mocked(currentShareOrigin).mockReturnValue("tauri://localhost");
    const payload: SharedArtifactPayload = {
      kind: "landscape",
      expires_at: "",
      generated_at: new Date().toISOString(),
      source: "local",
      jobs: [{ id: "J-1", name: "Deploy Service" }],
    };

    render(
      <ShareSheet
        isOpen
        onClose={() => undefined}
        onCreate={vi.fn()}
        payload={payload}
      />,
    );

    expect(
      await screen.findByText(/Sharing links need the web Studio/i),
    ).toBeInTheDocument();
    expect(
      await screen.findByRole("button", { name: /download as file/i }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /create link/i })).toBeNull();
    expect(screen.queryByLabelText(/shareable link/i)).toBeNull();
  });

  it("shows and copies the public /shared/<token> URL for a shareable link, with no local-only note", async () => {
    stubClipboard();
    vi.mocked(currentShareOrigin).mockReturnValue("http://localhost:3000");
    const onCreate = vi.fn(async () =>
      link({
        shareable: true,
        url: "https://odi.example/base/api/share/tok",
        token: "tok",
      }),
    );
    render(<ShareSheet isOpen onClose={() => undefined} onCreate={onCreate} />);

    fireEvent.click(screen.getByRole("button", { name: /create link/i }));

    await waitFor(() => expect(onCreate).toHaveBeenCalledWith(7));
    const input = (await screen.findByLabelText(/shareable link/i)) as HTMLInputElement;
    expect(input.value).toBe("https://odi.example/shared/tok");

    fireEvent.click(screen.getByRole("button", { name: /copy link/i }));
    expect(writeText).toHaveBeenCalledWith("https://odi.example/shared/tok");

    expect(screen.queryByText(/only opens on this machine/i)).toBeNull();
  });
});
