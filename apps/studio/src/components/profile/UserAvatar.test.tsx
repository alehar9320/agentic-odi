import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { UserAvatar } from "./UserAvatar";

describe("UserAvatar", () => {
  it("renders the uppercased initial and tone attribute when no photo is set", () => {
    const { container } = render(<UserAvatar displayName="Ada Lovelace" tone="indigo" size="md" />);
    const root = container.firstElementChild as HTMLElement;
    expect(root).toHaveClass("user-avatar", "user-avatar--md");
    expect(root).toHaveAttribute("data-avatar-tone", "indigo");
    expect(screen.getByText("A")).toBeInTheDocument();
  });

  it("falls back to Y when displayName is empty", () => {
    render(<UserAvatar displayName="" />);
    expect(screen.getByText("Y")).toBeInTheDocument();
  });

  it("renders the uploaded photo and falls back to initial on image error", () => {
    render(<UserAvatar displayName="Grace" avatarDataUrl="data:image/jpeg;base64,/9j/4AAQ=" />);
    const img = screen.getByRole("img", { name: "Grace avatar" });
    expect(img).toHaveAttribute("src", "data:image/jpeg;base64,/9j/4AAQ=");

    fireEvent.error(img);
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.getByText("G")).toBeInTheDocument();
  });
});
