import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { reportPeriodPresets } from "@/lib/reportPresentation";
import { PeriodFilter } from "./PeriodFilter";

afterEach(cleanup);

// A mid-month date keeps each preset window distinct.
const presets = reportPeriodPresets("2026-03-15");

function renderFilter(overrides: Partial<Parameters<typeof PeriodFilter>[0]> = {}) {
  const onChange = vi.fn();
  render(
    <PeriodFilter
      presets={presets}
      startDate={presets[2].startDate}
      endDate={presets[2].endDate}
      onChange={onChange}
      {...overrides}
    />,
  );
  return { onChange };
}

describe("filtro de período", () => {
  it("puts Desde and Hasta in two equal tracks on phones so no date leaves the screen", () => {
    renderFilter();
    const from = screen.getByLabelText("Desde");
    const to = screen.getByLabelText("Hasta");
    const grid = from.closest<HTMLElement>(".grid")!;

    expect(grid).toContainElement(to);
    expect(grid).toHaveClass("grid", "w-full", "grid-cols-2", "gap-2");
    expect(grid).toHaveClass("sm:flex", "sm:w-auto");
    for (const input of [from, to]) {
      expect(input).toHaveClass("min-w-0", "w-full");
      expect(input).not.toHaveClass("min-w-[10.5rem]");
    }
  });

  it("offers only ranges with an explicit window and marks Este mes as active", () => {
    renderFilter();

    for (const preset of presets) {
      expect(screen.getByRole("button", { name: preset.label })).toBeInTheDocument();
    }
    expect(screen.queryByRole("button", { name: "Todo" })).toBeNull();
    expect(screen.getByRole("button", { name: "Este mes" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("names a window only when the server adjusted the requested one", () => {
    renderFilter();
    expect(screen.queryByText(/Período aplicado/)).toBeNull();
    cleanup();

    renderFilter({ adjustedLabel: "1 mar 2026 - 10 mar 2026" });
    expect(screen.getByText(/Período aplicado/)).toHaveTextContent(
      "Período aplicado: 1 mar 2026 - 10 mar 2026",
    );
  });

  it("sends the preset window when a preset is chosen", () => {
    const { onChange } = renderFilter();

    fireEvent.click(screen.getByRole("button", { name: "Últimos 30 días" }));

    const last30 = presets.find((preset) => preset.id === "last30")!;
    expect(onChange).toHaveBeenCalledWith({
      startDate: last30.startDate,
      endDate: last30.endDate,
    });
  });

  it("keeps a custom range ordered instead of sending an inverted window", () => {
    const { onChange } = renderFilter({
      startDate: "2026-03-10",
      endDate: "2026-03-15",
    });

    fireEvent.change(screen.getByLabelText("Hasta"), {
      target: { value: "2026-03-01" },
    });

    expect(onChange).toHaveBeenCalledWith({
      startDate: "2026-03-01",
      endDate: "2026-03-10",
    });
  });
});
