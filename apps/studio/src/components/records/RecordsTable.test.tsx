import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { CanvasData } from "../../types";
import { buildRecords } from "../../lib/records";
import { RecordsTable } from "./RecordsTable";
import { UNSCORED_LABEL } from "../../lib/odi";

const tableProps = {
  selectedKey: null,
  onSelect: vi.fn(),
  registerButton: vi.fn(),
};

function canvas(overrides: Partial<CanvasData> = {}): CanvasData {
  return { jobs: [], steps: [], outcomes: [], source: "mcp", ...overrides };
}

describe("RecordsTable", () => {
  it("renders one section per kind that has rows", () => {
    const rows = buildRecords(
      canvas({
        jobs: [{ id: "J-1", name: "Activation" }],
        outcomes: [{ id: "O-1", job_id: "J-1", statement: "Get to first value" }],
      }),
    );
    render(<RecordsTable rows={rows} {...tableProps} />);
    expect(screen.getByRole("heading", { name: /jobs/i })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /desired outcomes/i })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: /steps/i })).toBeNull();
    expect(screen.queryByRole("heading", { name: /evidence/i })).toBeNull();
  });

  it("says unscored rather than showing a number it did not get", () => {
    const rows = buildRecords(canvas({ outcomes: [{ id: "O-1", importance: 8, satisfaction: 4 }] }));
    const { container } = render(<RecordsTable rows={rows} {...tableProps} />);
    expect(screen.getByText(UNSCORED_LABEL)).toBeInTheDocument();
    expect(container.textContent).not.toContain("12");
  });

  it("renders no Id column and no id code cells", () => {
    const rows = buildRecords(
      canvas({
        jobs: [{ id: "J-1", name: "Activation" }],
        steps: [{ id: "S-1", job_id: "J-1", name: "Configure", order: 1 }],
      }),
    );
    render(<RecordsTable rows={rows} />);
    expect(screen.queryByText("Id")).toBeNull();
    expect(screen.queryByText("J-1")).toBeNull();
    expect(screen.getByText("Configure")).toBeInTheDocument();
  });

  it("puts the record id in the row title attribute", () => {
    const rows = buildRecords(
      canvas({ outcomes: [{ id: "O-1", job_id: "J-1", statement: "Get to first value" }] }),
    );
    render(<RecordsTable rows={rows} />);
    const row = screen.getByRole("row", { name: /Get to first value/ });
    expect(row).toHaveAttribute("title", "O-1");
  });

  it("omits the title attribute when the record has no id", () => {
    const rows = buildRecords(canvas({ steps: [{ name: "Onboarding", order: 1 }] }));
    render(<RecordsTable rows={rows} />);
    const row = screen.getByRole("row", { name: /Onboarding/ });
    expect(row).not.toHaveAttribute("title");
  });

  it("puts the dangling parent id in the foreign-key cell title", () => {
    const rows = buildRecords(
      canvas({
        steps: [{ id: "S-1", job_id: "J-9", name: "Configure", order: 1 }],
      }),
    );
    render(<RecordsTable rows={rows} />);
    const row = screen.getByRole("row", { name: /Configure/ });
    const cells = row.querySelectorAll("td");
    expect(cells[2]).toHaveTextContent("—");
    expect(cells[2]).toHaveAttribute("title", "J-9");
  });

  it("distinguishes two records with the same name via hover and row key", () => {
    const rows = buildRecords(
      canvas({
        jobs: [{ id: "J-1", name: "Same Name" }, { id: "J-2", name: "Same Name" }],
      }),
    );
    render(<RecordsTable rows={rows} />);
    const rowsEls = screen.getAllByRole("row");
    // One header row + two data rows
    expect(rowsEls).toHaveLength(3);
    const dataRows = rowsEls.slice(1);
    expect(dataRows[0]).toHaveAttribute("title", "J-1");
    expect(dataRows[1]).toHaveAttribute("title", "J-2");
  });

  it("caps a section at 200 rows and says how many it hid", () => {
    const outcomes = Array.from({ length: 250 }, (_, index) => ({
      id: `O-${index}`,
      statement: `Outcome ${index}`,
    }));
    const { container } = render(<RecordsTable rows={buildRecords(canvas({ outcomes }))} {...tableProps} />);
    expect(container.querySelectorAll("tbody tr")).toHaveLength(200);
    expect(container.querySelectorAll("code.records__id")).toHaveLength(0);
    expect(screen.queryByText("O-0")).toBeNull();
    expect(screen.getByText(/showing first 200 of 250/i)).toBeInTheDocument();
  });

  it("explains an empty store instead of rendering an empty table", () => {
    render(<RecordsTable rows={[]} {...tableProps} />);
    expect(screen.getByText(/no records yet/i)).toBeInTheDocument();
    expect(screen.queryByRole("table")).toBeNull();
  });
});
