import { describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MetricCard } from "./MetricCard";

const rechartsLoaded = vi.hoisted(() => vi.fn());

vi.mock("recharts", async (importOriginal) => {
  rechartsLoaded();
  return await importOriginal();
});

// Order matters: these two run before any other test has loaded the chart chunk.
describe("MetricCard sparkline loading (S9.9)", () => {
  it("does not load Recharts for a card without a sparkline", () => {
    render(<MetricCard label="Ventas" value="$ 100" helper="hoy" />);

    expect(rechartsLoaded).not.toHaveBeenCalled();
  });

  it("holds a placeholder of the sparkline's height while the chart loads", async () => {
    render(
      <MetricCard label="Ventas" value="$ 100" helper="hoy" sparkline={[1, 2]} />,
    );

    expect(screen.getByTestId("metric-sparkline-placeholder")).toHaveClass("mt-2", "h-8");
    expect(await screen.findByTestId("metric-sparkline")).toHaveClass("mt-2", "h-8");
    expect(screen.queryByTestId("metric-sparkline-placeholder")).toBeNull();
  });
});

describe("MetricCard (DIA-5)", () => {
  it("renders label, value and helper", () => {
    render(
      <MetricCard label="Ventas hoy" value="$ 250.000" helper="del día" />,
    );

    expect(screen.getByText("Ventas hoy")).toBeTruthy();
    expect(screen.getByText("$ 250.000")).toBeTruthy();
    expect(screen.getByText("del día")).toBeTruthy();
  });

  it("renders a positive delta pill with its percentage", () => {
    render(
      <MetricCard
        label="Ventas"
        value="$ 100"
        helper="hoy"
        delta={{ percentage: 12.5 }}
      />,
    );

    expect(screen.getByText("+12,5%")).toBeTruthy();
  });

  it("does not render a delta pill when delta is absent", () => {
    render(<MetricCard label="Ventas" value="$ 100" helper="hoy" />);

    expect(screen.queryByText("+12,5%")).toBeNull();
    expect(screen.queryByText("Sin base")).toBeNull();
  });

  it("renders 'Sin base' with no trend arrow when the delta percentage is null", () => {
    const { container } = render(
      <MetricCard
        label="Ventas"
        value="$ 100"
        helper="hoy"
        delta={{ percentage: null }}
      />,
    );

    expect(screen.getByText("Sin base")).toBeTruthy();
    // With no baseline there is no direction to imply, so the pill must not
    // render a trend arrow (an up-arrow would read as growth).
    expect(container.querySelectorAll("svg")).toHaveLength(0);
  });

  it("applies the requested tone (data-tone) and defaults to neutral", () => {
    const { container } = render(
      <MetricCard label="A" value="1" helper="h" tone="rose" />,
    );
    const { container: neutral } = render(<MetricCard label="B" value="2" helper="h" />);

    expect(container.querySelector('[data-tone="rose"]')).toBeTruthy();
    expect(neutral.querySelector('[data-tone="neutral"]')).toBeTruthy();
  });

  it("renders a sparkline only when the sparkline prop is provided", async () => {
    const { container: withSpark } = render(
      <MetricCard
        label="Ventas"
        value="$ 100"
        helper="hoy"
        tone="green"
        sparkline={[1, 2, 3, 4, 5, 6, 7]}
      />,
    );
    const { container: withoutSpark } = render(
      <MetricCard label="Ventas" value="$ 100" helper="hoy" tone="green" />,
    );

    await waitFor(() =>
      expect(withSpark.querySelector('[data-testid="metric-sparkline"]')).toBeTruthy(),
    );
    expect(withoutSpark.querySelector('[data-testid="metric-sparkline"]')).toBeNull();
  });

  it("paints the income, count and ticket sparklines with the sand series ink", async () => {
    // The neon success green and info blue are gone from the KPI row: every
    // non-negative series shares one warm ink token.
    for (const tone of ["green", "accent", "blue"] as const) {
      const { container, unmount } = render(
        <MetricCard
          label="Ventas"
          value="$ 100"
          helper="hoy"
          tone={tone}
          sparkline={[1, 2, 3, 4]}
        />,
      );

      await waitFor(() =>
        expect(
          container.querySelector('[stroke="var(--chart-ink)"]'),
        ).toBeTruthy(),
      );
      expect(container.querySelector('[stroke="var(--success)"]')).toBeNull();
      expect(container.querySelector('[stroke="var(--info)"]')).toBeNull();
      unmount();
    }
  });

  it("keeps a softened danger ink for the outflow sparkline", async () => {
    const { container } = render(
      <MetricCard
        label="Salidas"
        value="$ 100"
        helper="hoy"
        tone="rose"
        sparkline={[1, 2, 3, 4]}
      />,
    );

    await waitFor(() =>
      expect(container.querySelector('[stroke="var(--chart-danger)"]')).toBeTruthy(),
    );
    // The status red stays for text and pills; the sparkline must not use it.
    expect(container.querySelector('[stroke="var(--danger)"]')).toBeNull();
  });

  it("keeps the sparkline fill subtle", async () => {
    const { container } = render(
      <MetricCard
        label="Ventas"
        value="$ 100"
        helper="hoy"
        tone="green"
        sparkline={[1, 2, 3, 4]}
      />,
    );

    await waitFor(() =>
      expect(container.querySelector("[fill-opacity]")).toBeTruthy(),
    );
    const fillOpacity = Number(
      container
        .querySelector("[fill-opacity]")
        ?.getAttribute("fill-opacity"),
    );
    expect(fillOpacity).toBeGreaterThanOrEqual(0.1);
    expect(fillOpacity).toBeLessThanOrEqual(0.14);
  });

  it("renders the neutral path with a sparkline without requiring a tone", async () => {
    const { container } = render(
      <MetricCard label="Ventas" value="$ 100" helper="hoy" sparkline={[3, 1, 4]} />,
    );

    expect(container.querySelector('[data-tone="neutral"]')).toBeTruthy();
    await waitFor(() =>
      expect(container.querySelector('[data-testid="metric-sparkline"]')).toBeTruthy(),
    );
  });

  it("renders an action button and invokes its handler on click", async () => {
    const onClick = vi.fn();
    render(
      <MetricCard
        label="Stock crítico"
        value="2"
        helper="por reordenar"
        tone="rose"
        action={{ label: "Reordenar", onClick }}
      />,
    );

    await userEvent.click(screen.getByRole("button", { name: "Reordenar" }));

    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("does not render an action button when no action is provided", () => {
    render(<MetricCard label="Ventas" value="$ 100" helper="hoy" />);

    expect(screen.queryByRole("button")).toBeNull();
  });

  it("keeps the value as plain text when the counter is not opted in", () => {
    const { container } = render(
      <MetricCard label="Ventas" value="$ 250.000" helper="hoy" />,
    );

    expect(container.querySelector('[data-testid="animated-number"]')).toBeNull();
    expect(screen.getByText("$ 250.000").tagName).toBe("P");
    expect(screen.getByText("$ 250.000")).not.toHaveClass("sr-only");
  });

  it("rolls the value through AnimatedNumber when animateValue is enabled", () => {
    const { container } = render(
      <MetricCard label="Ventas" value="$ 250.000" helper="hoy" animateValue />,
    );

    const counter = container.querySelector('[data-testid="animated-number"]');
    expect(counter).toBeTruthy();
    // The full string still reaches the reader once, from the sr-only node.
    expect(screen.getAllByText("$ 250.000")).toHaveLength(1);
    expect(screen.getByText("$ 250.000")).toHaveClass("sr-only");
    expect(
      container.querySelector('[data-testid="animated-number-strips"]'),
    ).toHaveAttribute("aria-hidden", "true");
    expect(container.querySelector('[title="$ 250.000"]')).toBeTruthy();
  });

  it("anchors the value under its label and pushes the helper footer to the bottom", () => {
    const { container } = render(
      <MetricCard label="Ventas hoy" value="$ 250.000" helper="del día" />,
    );

    // The defect was a stretched card that floated the value in the middle:
    // the root distributed the free space instead of anchoring label+value.
    const root = container.firstElementChild as HTMLElement;
    expect(root.className).not.toContain("justify-between");

    const footer = screen.getByText("del día").closest("div") as HTMLElement;
    expect(footer.className).toContain("mt-auto");
  });

  it("writes the delta with es-CO decimals (S9.2)", () => {
    render(
      <MetricCard label="Ventas" value="$ 100" helper="hoy" delta={{ percentage: -46.21 }} />,
    );

    expect(screen.getByText("-46,2%")).toBeTruthy();
  });

  it("paints a neutral delta without good or bad colour, rising or falling (S9.1)", () => {
    for (const [percentage, text] of [[30, "+30,0%"], [-30, "-30,0%"]] as const) {
      const { unmount } = render(
        <MetricCard label="Salidas" value="$ 100" helper="gastos" delta={{ percentage, neutral: true }} />,
      );

      const pill = screen.getByText(text);
      expect(pill).toHaveClass("text-muted-foreground");
      expect(pill.className).not.toMatch(/success|danger/);
      unmount();
    }
  });

  it("has no hover effect on a toned card, which does nothing on click (S9.7)", () => {
    for (const tone of ["primary", "accent", "rose", "green", "blue"] as const) {
      const { container, unmount } = render(
        <MetricCard label="A" value="1" helper="h" tone={tone} />,
      );

      expect((container.firstElementChild as HTMLElement).className).not.toContain("hover:");
      unmount();
    }
  });

  it("reserves the sparkline height, drawing nothing, for an empty series (S9.3)", () => {
    render(<MetricCard label="Ventas" value="—" helper="Cargando…" sparkline={[]} />);

    expect(screen.getByTestId("metric-sparkline-placeholder")).toHaveClass("mt-2", "h-8");
    expect(screen.queryByTestId("metric-sparkline")).toBeNull();
  });

  it("keeps the footer of a card without the new delta options as it was", () => {
    render(
      <MetricCard label="Ventas" value="$ 100" helper="del mes" delta={{ percentage: 10 }} />,
    );

    const footer = screen.getByText("del mes").parentElement as HTMLElement;
    expect(footer.className).toBe(
      "mt-auto flex items-center justify-between gap-2 pt-3 text-[13px]",
    );
    const pill = screen.getByText("+10,0%");
    expect(pill.parentElement).toBe(footer);
    expect(pill).toHaveClass("text-success-text");
  });
});
