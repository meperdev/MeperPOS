import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  CategoryDayDetailModal,
  CategoryStackedChart,
  CategoryTooltipContent,
} from "./CategoryStackedChart";
import type { SaleByCategoryDaily } from "@/types";

const useSalesByCategoryDailyMock = vi.fn();

vi.mock("@/hooks/useReports", () => ({
  useSalesByCategoryDaily: (startDate: string, endDate: string) =>
    useSalesByCategoryDailyMock(startDate, endDate),
}));

const rows: SaleByCategoryDaily[] = [
  { date: "2026-08-21", category: "Bebidas", total: 100000, quantity: 2 },
  { date: "2026-08-21", category: "Snacks", total: 50000, quantity: 1 },
  { date: "2026-08-22", category: "Bebidas", total: 25000, quantity: 1 },
];

describe("CategoryStackedChart (Recharts stacked by category)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useSalesByCategoryDailyMock.mockReturnValue({ data: { data: rows } });
  });

  afterEach(() => {
    cleanup();
  });

  it("fetches its own window from the range props", () => {
    render(<CategoryStackedChart startDate="2026-08-16" endDate="2026-08-22" />);

    expect(useSalesByCategoryDailyMock).toHaveBeenCalledWith(
      "2026-08-16",
      "2026-08-22",
    );
  });

  it("renders one bar slot per day, including days with no sales", () => {
    render(<CategoryStackedChart startDate="2026-08-16" endDate="2026-08-22" />);

    // 7 days in the window, only 2 have rows — every day still gets a slot.
    expect(screen.getByTestId("category-stacked-chart")).toHaveAttribute(
      "data-day-count",
      "7",
    );
  });

  it("shows a range-driven title instead of a hardcoded month", () => {
    const { unmount } = render(
      <CategoryStackedChart startDate="2026-08-16" endDate="2026-08-22" />,
    );
    expect(screen.getByTestId("category-chart-title").textContent).toBe(
      "Ingresos por categoría",
    );
    expect(screen.getByTestId("category-chart-range").textContent).toBe(
      "Últimos 7 días",
    );
    expect(screen.queryByText(/Ingresos de agosto/)).toBeNull();
    unmount();

    render(<CategoryStackedChart startDate="2026-08-08" endDate="2026-08-22" />);
    expect(screen.getByTestId("category-chart-range").textContent).toBe(
      "Últimos 15 días",
    );
  });

  it("labels the x-axis with real dates, not a month-bound modulo", () => {
    const { container } = render(
      <CategoryStackedChart startDate="2026-08-16" endDate="2026-08-22" />,
    );

    const ticks = Array.from(
      container.querySelectorAll(".recharts-xAxis .recharts-cartesian-axis-tick-value"),
    ).map((node) => node.textContent);

    // First tick always carries the month; later same-month ticks are bare days.
    expect(ticks[0]).toBe("16 ago");
    expect(ticks).toContain("22");
  });

  it("thins a 30-day x-axis to a readable subset that still names the month change", () => {
    useSalesByCategoryDailyMock.mockReturnValue({
      data: {
        data: [{ date: "2026-11-02", category: "Bebidas", total: 1000, quantity: 1 }],
      },
    });
    const { container } = render(
      <CategoryStackedChart startDate="2026-10-17" endDate="2026-11-15" />,
    );

    const ticks = Array.from(
      container.querySelectorAll(".recharts-xAxis .recharts-cartesian-axis-tick-value"),
    ).map((node) => node.textContent);

    // jsdom has no layout, so the chart keeps its 500px default width.
    expect(ticks.length).toBeLessThanOrEqual(12);
    expect(ticks[0]).toBe("17 oct");
    expect(ticks).toContain("1 nov");
  });

  it("keeps x-axis labels horizontal (no rotation)", () => {
    const { container } = render(
      <CategoryStackedChart startDate="2026-08-01" endDate="2026-08-30" />,
    );

    const tickTexts = Array.from(
      container.querySelectorAll(".recharts-xAxis .recharts-cartesian-axis-tick-value"),
    );
    expect(tickTexts.length).toBeGreaterThan(0);
    for (const node of tickTexts) {
      expect(node.getAttribute("transform") ?? "").not.toMatch(/rotate/);
    }
  });
});

describe("CategoryTooltipContent (Recharts custom tooltip)", () => {
  it("shows the day total plus the per-category breakdown", () => {
    render(
      <CategoryTooltipContent
        active
        payload={[
          {
            dataKey: "Bebidas",
            name: "Bebidas",
            value: 100000,
            color: "#C25E36",
            payload: {
              date: "2026-08-21",
              total: 150000,
              Bebidas: 100000,
              Snacks: 50000,
            },
          },
          {
            dataKey: "Snacks",
            name: "Snacks",
            value: 50000,
            color: "#3B82F6",
            payload: {
              date: "2026-08-21",
              total: 150000,
              Bebidas: 100000,
              Snacks: 50000,
            },
          },
        ]}
      />,
    );

    expect(screen.getByTestId("category-tooltip")).toBeTruthy();
    expect(screen.getByText(/21 de ago/)).toBeTruthy();
    expect(screen.getByText(/\$\s150\.000/)).toBeTruthy();
    expect(screen.getByText("Bebidas")).toBeTruthy();
    expect(screen.getByText("Snacks")).toBeTruthy();
  });

  it("renders nothing until the tooltip is active", () => {
    render(<CategoryTooltipContent active={false} payload={[]} />);

    expect(screen.queryByTestId("category-tooltip")).toBeNull();
  });
});

describe("CategoryDayDetailModal", () => {
  const day = {
    date: "2026-08-21",
    total: 150000,
    segments: [
      { category: "Bebidas", total: 100000, quantity: 4 },
      { category: "Snacks", total: 50000, quantity: 2 },
    ],
  };
  const colorMap = new Map([
    ["Bebidas", "#C25E36"],
    ["Snacks", "#2563EB"],
  ]);

  it("renders full category breakdown and total for the clicked day", () => {
    const onClose = vi.fn();
    render(
      <CategoryDayDetailModal day={day} onClose={onClose} colorMap={colorMap} />,
    );

    expect(screen.getByTestId("category-day-detail-modal")).toBeTruthy();
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(screen.getByText(/\$\s150\.000/)).toBeTruthy();
    expect(screen.getByText(/6 unidades/)).toBeTruthy();
    expect(screen.getByText("Bebidas")).toBeTruthy();
    expect(screen.getByText("Snacks")).toBeTruthy();
  });

  it("says each figure once and lists the categories from most to least sold", () => {
    const segments = [
      { category: "Aseo", total: 20000, quantity: 1 },
      { category: "Bebidas", total: 30000, quantity: 4 },
      { category: "Cables", total: 0, quantity: 0 },
      { category: "Snacks", total: 100000, quantity: 2 },
    ];
    render(
      <CategoryDayDetailModal day={{ ...day, segments }} onClose={vi.fn()} colorMap={colorMap} />,
    );

    expect(screen.getByText("7 unidades en 3 categorías")).toBeTruthy();
    expect(screen.queryAllByText(/activas?$/)).toHaveLength(0);
    expect(screen.getAllByRole("listitem").map((row) => row.textContent)).toEqual([
      expect.stringMatching(/^Snacks.*2 und\..*67%.*\$\s100\.000$/),
      expect.stringMatching(/^Bebidas.*4 und\..*20%.*\$\s30\.000$/),
      expect.stringMatching(/^Aseo.*1 und\..*13%.*\$\s20\.000$/),
    ]);
  });

  it("never says 0% for something that sold", () => {
    const segments = [
      { category: "Bebidas", total: 149500, quantity: 4 },
      { category: "Snacks", total: 500, quantity: 1 },
    ];
    render(
      <CategoryDayDetailModal day={{ ...day, segments }} onClose={vi.fn()} colorMap={colorMap} />,
    );

    expect(screen.getAllByRole("listitem")[1]).toHaveTextContent("<1%");
  });

  it("has no scroll of its own and does not open with the close button outlined", () => {
    render(<CategoryDayDetailModal day={day} onClose={vi.fn()} colorMap={colorMap} />);

    const content = screen.getByTestId("category-day-detail-modal");
    expect(content.innerHTML).not.toMatch(/max-h-|overflow-y-auto/);
    expect(document.activeElement).toBe(content);
  });

  it("calls onClose when the close button is clicked", () => {
    const onClose = vi.fn();
    render(
      <CategoryDayDetailModal day={day} onClose={onClose} colorMap={colorMap} />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Cerrar" }));
    expect(onClose).toHaveBeenCalled();
  });

  it("renders nothing when day is null", () => {
    render(<CategoryDayDetailModal day={null} onClose={vi.fn()} colorMap={colorMap} />);
    expect(screen.queryByTestId("category-day-detail-modal")).toBeNull();
  });
});

const WEEK = { startDate: "2026-08-16", endDate: "2026-08-22" };
const BEBIDAS = "var(--chart-1)";
const SNACKS = "var(--chart-2)";

const chart = () => <CategoryStackedChart {...WEEK} />;

const bars = (container: HTMLElement) =>
  Array.from(
    container.querySelectorAll<SVGPathElement>(".recharts-bar-rectangle path"),
  );

const isDimmed = (node: Element) => getComputedStyle(node).opacity === "0.3";

/** Points the mouse at one drawn bar, the way a user hovers a day. */
function hoverBar(container: HTMLElement, bar: Element) {
  const center = (axis: string, size: string) =>
    Number(bar.getAttribute(axis)) + Number(bar.getAttribute(size)) / 2;
  const wrapper = container.querySelector<HTMLElement>(".recharts-wrapper")!;
  // jsdom has no layout and Recharts divides by these to place the pointer.
  Object.defineProperties(wrapper, {
    offsetWidth: { configurable: true, value: 1 },
    offsetHeight: { configurable: true, value: 1 },
  });
  wrapper.getBoundingClientRect = () => new DOMRect(0, 0, 1, 1);
  fireEvent.mouseMove(wrapper, {
    clientX: center("x", "width"),
    clientY: center("y", "height"),
  });
}

function stubReducedMotion(matches: boolean) {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches, media: query }));
}

describe("CategoryStackedChart behaviour", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useSalesByCategoryDailyMock.mockReturnValue({ data: { data: rows } });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("draws nothing for a category without sales and 2px for a tiny amount", () => {
    useSalesByCategoryDailyMock.mockReturnValue({
      data: {
        data: [
          { date: "2026-08-21", category: "Bebidas", total: 10000000, quantity: 2 },
          { date: "2026-08-21", category: "Snacks", total: 1, quantity: 1 },
          { date: "2026-08-22", category: "Bebidas", total: 25000, quantity: 1 },
        ],
      },
    });
    const { container } = render(chart());

    expect(bars(container)).toHaveLength(3);
    const snacks = bars(container).filter((b) => b.getAttribute("fill") === SNACKS);
    expect(snacks).toHaveLength(1);
    expect(Number(snacks[0].getAttribute("height"))).toBe(2);
  });

  it("draws the plot at the measured size of its container", () => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(private callback: ResizeObserverCallback) {}
        observe(target: Element) {
          // Recharts observes its own nodes too: only answer for the chart box.
          if (target.getAttribute("data-testid") !== "category-stacked-chart") return;
          this.callback(
            [{ target, contentRect: { width: 600, height: 420 } } as ResizeObserverEntry],
            this as unknown as ResizeObserver,
          );
        }
        unobserve() {}
        disconnect() {}
      },
    );
    const { container } = render(chart());

    const svg = container.querySelector(".recharts-surface")!;
    expect(svg.getAttribute("width")).toBe("600");
    expect(svg.getAttribute("height")).toBe("420");
  });

  it("dims the other days while one is hovered, without redrawing the bars", async () => {
    const { container } = render(chart());
    const before = bars(container);
    const [aug21Bebidas, aug22Bebidas, aug21Snacks] = before;
    expect(before.some(isDimmed)).toBe(false);

    hoverBar(container, aug22Bebidas);

    await waitFor(() => expect(isDimmed(aug21Bebidas)).toBe(true));
    expect(isDimmed(aug21Snacks)).toBe(true);
    expect(isDimmed(aug22Bebidas)).toBe(false);
    // Same DOM nodes: the opacity transition has something to animate.
    bars(container).forEach((bar, i) => expect(bar).toBe(before[i]));
    expect(aug21Bebidas.getAttribute("class")).toContain("transition-opacity");

    fireEvent.mouseLeave(container.querySelector(".recharts-wrapper")!);
    await waitFor(() => expect(before.some(isDimmed)).toBe(false));
  });

  it("dims the other days for the keyboard-active day and opens it with Enter or Space", async () => {
    const { container } = render(chart());
    const surface = container.querySelector(".recharts-surface")!;

    for (const key of ["Enter", " "]) {
      fireEvent.focusIn(surface);
      fireEvent.keyDown(surface, { key: "ArrowRight" });
      // Arrows move onto a day without sales: every sold day dims.
      await waitFor(() => expect(bars(container).every(isDimmed)).toBe(true));

      fireEvent.keyDown(surface, { key });
      expect(screen.getByTestId("category-day-detail-modal")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Cerrar" }));
    }
  });

  it("does not take the focus from a mouse press, which left the chart outlined", () => {
    const { container } = render(
      <CategoryStackedChart startDate="2026-08-16" endDate="2026-08-22" />,
    );

    expect(fireEvent.mouseDown(container.querySelector("svg.recharts-surface")!)).toBe(false);
  });

  it("opens the day detail when a bar is clicked", () => {
    const { container } = render(chart());

    fireEvent.click(bars(container)[1]);

    expect(screen.getByRole("dialog")).toHaveTextContent("22 de ago");
  });

  it("highlights a category from the legend on hover and on focus", () => {
    const { container } = render(chart());
    const snacks = screen.getByRole("button", { name: "Snacks" });
    const othersDimmed = () =>
      bars(container).map((bar) => [bar.getAttribute("fill"), isDimmed(bar)]);
    const snacksOnly = [
      [BEBIDAS, true],
      [BEBIDAS, true],
      [SNACKS, false],
    ];

    fireEvent.mouseEnter(snacks);
    expect(othersDimmed()).toEqual(snacksOnly);
    fireEvent.mouseLeave(snacks);
    expect(bars(container).some(isDimmed)).toBe(false);

    fireEvent.focus(snacks);
    expect(othersDimmed()).toEqual(snacksOnly);
    fireEvent.blur(snacks);
    expect(bars(container).some(isDimmed)).toBe(false);
  });

  it("pins a category on click and releases it on the second one, without opening the dialog", () => {
    const { container } = render(chart());
    const snacks = screen.getByRole("button", { name: "Snacks" });
    expect(snacks).toHaveAttribute("aria-pressed", "false");

    fireEvent.mouseEnter(snacks);
    fireEvent.click(snacks);
    fireEvent.mouseLeave(snacks);
    expect(snacks).toHaveAttribute("aria-pressed", "true");
    expect(bars(container).filter(isDimmed)).toHaveLength(2);

    // A second tap releases it even while the pointer or focus stays on it.
    fireEvent.mouseEnter(snacks);
    fireEvent.click(snacks);
    expect(snacks).toHaveAttribute("aria-pressed", "false");
    expect(bars(container).some(isDimmed)).toBe(false);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("names every category in the legend with the color of its bars", () => {
    render(chart());

    const legend = screen.getByRole("list", { name: "Categorías" });
    const swatches = Array.from(legend.querySelectorAll("button")).map((button) => [
      button.textContent,
      button.querySelector("span")!.style.backgroundColor,
    ]);
    expect(swatches).toEqual([
      ["Bebidas", BEBIDAS],
      ["Snacks", SNACKS],
    ]);
  });

  it("writes axis text at 12px or more", () => {
    const { container } = render(chart());

    const ticks = Array.from(
      container.querySelectorAll(".recharts-cartesian-axis-tick-value"),
    );
    expect(ticks.length).toBeGreaterThan(7);
    for (const tick of ticks) {
      expect(Number(tick.getAttribute("font-size"))).toBeGreaterThanOrEqual(12);
    }
  });

  it("shows a skeleton while loading, not empty axes", () => {
    useSalesByCategoryDailyMock.mockReturnValue({ data: undefined });
    const { container } = render(chart());

    expect(screen.getByRole("status")).toHaveTextContent("Cargando ventas por categoría");
    expect(container.querySelector(".recharts-wrapper")).toBeNull();
    expect(screen.queryByText(/\$\s0/)).toBeNull();
  });

  it("offers a retry when the request fails, not empty axes", () => {
    const refetch = vi.fn();
    useSalesByCategoryDailyMock.mockReturnValue({
      data: undefined,
      isError: true,
      refetch,
    });
    const { container } = render(chart());

    expect(screen.getByRole("alert")).toHaveTextContent(
      "No pudimos cargar las ventas por categoría.",
    );
    expect(container.querySelector(".recharts-wrapper")).toBeNull();
    expect(screen.queryByText(/\$\s0/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Reintentar" }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("says a window without sales is empty instead of drawing axes", () => {
    useSalesByCategoryDailyMock.mockReturnValue({ data: { data: [] } });
    const { container } = render(chart());

    expect(screen.getByText("Sin ventas en los últimos 7 días")).toBeTruthy();
    expect(container.querySelector(".recharts-wrapper")).toBeNull();
  });

  it("grows the bars once per loaded range, within 400ms", () => {
    vi.useFakeTimers();
    stubReducedMotion(false);
    const { container, rerender } = render(chart());
    const height = () =>
      bars(container).reduce((sum, b) => sum + Number(b.getAttribute("height")), 0);

    act(() => vi.advanceTimersByTime(100));
    const early = height();
    act(() => vi.advanceTimersByTime(320));
    const grown = height();
    expect(early).toBeLessThan(grown);

    // A refetch of the same range lands at full height at once.
    useSalesByCategoryDailyMock.mockReturnValue({
      data: {
        data: rows.map((row) => ({ ...row, total: row.date.endsWith("21") ? row.total : 150000 })),
      },
    });
    rerender(chart());
    const refetched = height();
    act(() => vi.advanceTimersByTime(500));
    expect(refetched).toBeGreaterThan(grown);
    expect(height()).toBe(refetched);
  });

  it("keeps bars and tooltip still under reduced motion", async () => {
    stubReducedMotion(true);
    const { container } = render(chart());

    // Full height on the very first paint.
    expect(bars(container)).toHaveLength(3);
    const wrapper = container.querySelector<HTMLElement>(".recharts-tooltip-wrapper")!;
    hoverBar(container, bars(container)[1]);
    await waitFor(() => expect(wrapper.style.visibility).toBe("visible"));
    expect(wrapper.style.transition).toBe("");
  });
});

describe("CategoryTooltipContent reading order", () => {
  const row = { date: "2026-11-27", total: 150000, Bebidas: 100000, Snacks: 50000 };
  const payload = [
    { dataKey: "Bebidas", name: "Bebidas", value: 100000, payload: row },
    { dataKey: "Snacks", name: "Snacks", value: 50000, payload: row },
  ];

  afterEach(() => {
    cleanup();
  });

  it("lists categories from the top of the stack down, with each share of the day", () => {
    render(<CategoryTooltipContent active payload={payload} />);

    const items = screen.getAllByRole("listitem").map((li) => li.textContent);
    expect(items).toHaveLength(2);
    expect(items[0]).toMatch(/^Snacks.*\$\s50\.000.*33\s?%$/);
    expect(items[1]).toMatch(/^Bebidas.*\$\s100\.000.*67\s?%$/);
  });

  it("writes the date as es-CO does, without capitalizing each word", () => {
    render(<CategoryTooltipContent active payload={payload} />);

    const date = screen.getByText("27 de nov");
    expect(date.className).not.toContain("capitalize");
  });
});

describe("CategoryStackedChart separated blocks", () => {
  const day = (date: string, category: string, total: number) => ({
    date,
    category,
    total,
    quantity: 1,
  });
  const serve = (data: SaleByCategoryDaily[]) =>
    useSalesByCategoryDailyMock.mockReturnValue({ data: { data } });

  /** Delivers one measured size to the chart box; jsdom has no layout. */
  function stubWidth(width: number) {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(private callback: ResizeObserverCallback) {}
        observe(target: Element) {
          if (target.getAttribute("data-testid") !== "category-stacked-chart") return;
          this.callback(
            [{ target, contentRect: { width, height: 300 } } as ResizeObserverEntry],
            this as unknown as ResizeObserver,
          );
        }
        unobserve() {}
        disconnect() {}
      },
    );
  }

  const blocks = (container: HTMLElement) =>
    bars(container).map((path) => {
      const read = (name: string) => Number(path.getAttribute(name));
      return {
        date: path.getAttribute("data-date"),
        fill: path.getAttribute("fill"),
        width: read("width"),
        height: read("height"),
        top: read("y"),
        bottom: read("y") + read("height"),
        // Arcs come clockwise from the top left corner.
        corners: Array.from(
          path.getAttribute("d")!.matchAll(/A\s*([\d.]+),/g),
          (arc) => Number(arc[1]),
        ),
      };
    });

  /** One day's segments, from the baseline up. */
  const stack = (container: HTMLElement, date: string) =>
    blocks(container)
      .filter((block) => block.date === date)
      .sort((a, b) => b.bottom - a.bottom);

  const baseline = (container: HTMLElement) =>
    Number(
      container
        .querySelector(".recharts-xAxis .recharts-cartesian-axis-line")!
        .getAttribute("y1"),
    );

  const totals = (container: HTMLElement) =>
    Array.from(container.querySelectorAll(".recharts-bar-rectangle text"));

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("stacks from the best seller up, ties by name, keeping each category's color", async () => {
    serve([
      day("2026-08-21", "Alimentos", 100),
      day("2026-08-21", "Aseo", 10),
      day("2026-08-21", "Bebidas", 100),
      day("2026-08-21", "Zumos", 500),
    ]);
    const { container, rerender } = render(chart());
    const fills = () => stack(container, "2026-08-21").map((block) => block.fill);
    const legend = () =>
      Array.from(
        screen.getByRole("list", { name: "Categorías" }).querySelectorAll("button"),
        (button) => button.textContent,
      );
    // Colors stay alphabetical: Alimentos 1, Aseo 2, Bebidas 3, Zumos 4.
    const color = (n: number) => `var(--chart-${n})`;

    expect(legend()).toEqual(["Zumos", "Alimentos", "Bebidas", "Aseo"]);
    expect(fills()).toEqual([color(4), color(1), color(3), color(2)]);
    hoverBar(container, bars(container)[0]);
    const tooltip = await screen.findByTestId("category-tooltip");
    expect(
      Array.from(tooltip.querySelectorAll("li"), (item) =>
        item.textContent!.split("$")[0],
      ),
    ).toEqual(["Aseo", "Bebidas", "Alimentos", "Zumos"]);

    // A new ranking restacks the bars that are already on screen.
    serve([
      day("2026-08-21", "Alimentos", 100),
      day("2026-08-21", "Aseo", 900),
      day("2026-08-21", "Bebidas", 100),
      day("2026-08-21", "Zumos", 500),
    ]);
    rerender(chart());
    expect(legend()).toEqual(["Aseo", "Zumos", "Alimentos", "Bebidas"]);
    expect(fills()).toEqual([color(2), color(4), color(1), color(3)]);
    const restacked = stack(container, "2026-08-21");
    // Recharts restacked too: contiguous blocks, 900 drawn nine times as tall as 100.
    restacked.slice(1).forEach((block, i) => {
      expect(restacked[i].top - block.bottom).toBeCloseTo(2);
    });
    const [aseo, , alimentos] = restacked;
    expect(aseo.height / (alimentos.height + 2)).toBeCloseTo(9);
  });

  it("gives a bar 56% of its day up to 52px in a week, and 68% over longer ranges", () => {
    serve([day("2026-08-21", "Bebidas", 1000)]);
    // 500px wide, 432px of plot: 7 days of 61.7px, then 15 days of 28.8px.
    const week = render(chart());
    expect(blocks(week.container)[0].width).toBe(34);
    week.unmount();

    const fortnight = render(
      <CategoryStackedChart startDate="2026-08-08" endDate="2026-08-22" />,
    );
    expect(blocks(fortnight.container)[0].width).toBe(19);
    fortnight.unmount();

    stubWidth(900);
    const wide = render(chart());
    expect(blocks(wide.container)[0].width).toBe(52);
  });

  it("separates the segments by 2px and rounds the top of each day's bar", () => {
    serve([
      day("2026-08-21", "Bebidas", 100000),
      day("2026-08-21", "Snacks", 60000),
      day("2026-08-22", "Bebidas", 40000),
    ]);
    const { container } = render(chart());

    const [base, top] = stack(container, "2026-08-21");
    expect(base.bottom).toBeCloseTo(baseline(container));
    expect(base.top - top.bottom).toBeCloseTo(2);
    expect(base.corners).toEqual([2, 2, 2, 2]);
    expect(top.corners).toEqual([5, 5, 2, 2]);
    // Snacks sold nothing this day, so Bebidas ends the bar.
    expect(stack(container, "2026-08-22")[0].corners).toEqual([5, 5, 2, 2]);
  });

  it("uses a 1px gap with 1px and 3px corners over longer ranges", () => {
    serve([
      day("2026-08-21", "Bebidas", 100000),
      day("2026-08-21", "Snacks", 60000),
    ]);
    const { container } = render(
      <CategoryStackedChart startDate="2026-08-08" endDate="2026-08-22" />,
    );

    const [base, top] = stack(container, "2026-08-21");
    expect(base.top - top.bottom).toBeCloseTo(1);
    expect(base.corners).toEqual([1, 1, 1, 1]);
    expect(top.corners).toEqual([3, 3, 1, 1]);
  });

  it("keeps a tiny sale visible under the segment above it", () => {
    serve([
      day("2026-08-21", "Bebidas", 1),
      day("2026-08-21", "Snacks", 100000),
      day("2026-08-22", "Bebidas", 10000000),
    ]);
    const { container } = render(chart());

    const [tiny, above] = stack(container, "2026-08-21");
    expect(tiny.fill).toBe(BEBIDAS);
    expect(tiny.bottom).toBeCloseTo(baseline(container));
    expect(tiny.height).toBeCloseTo(2);
    expect(tiny.top - above.bottom).toBeCloseTo(2);
  });

  it("writes each day's total above its bar in a week, inside the plot", () => {
    serve([
      day("2026-08-20", "Bebidas", 98000),
      day("2026-08-21", "Bebidas", 1000000),
      day("2026-08-21", "Snacks", 400000),
      day("2026-08-22", "Snacks", 500),
    ]);
    stubWidth(900);
    const { container } = render(chart());

    const labels = totals(container);
    expect(labels.map((node) => node.textContent).sort()).toEqual(
      ["$1,4M", "$500", "$98k"],
    );
    for (const label of labels) {
      expect(label).toHaveAttribute("aria-hidden", "true");
      // 12px text grows upwards from its baseline.
      expect(Number(label.getAttribute("y"))).toBeGreaterThanOrEqual(12);
    }
    const highest = labels.find((node) => node.textContent === "$1,4M")!;
    expect(Number(highest.getAttribute("y"))).toBeLessThan(
      stack(container, "2026-08-21")[1].top,
    );
  });

  it("drops the totals when the widest does not fit its day, or past a week", () => {
    serve([
      day("2026-08-21", "Bebidas", 11600000),
      day("2026-08-22", "Bebidas", 98000),
    ]);
    stubWidth(326);
    const phone = render(chart());
    expect(totals(phone.container)).toHaveLength(0);
    phone.unmount();

    stubWidth(1200);
    const fortnight = render(
      <CategoryStackedChart startDate="2026-08-08" endDate="2026-08-22" />,
    );
    expect(totals(fortnight.container)).toHaveLength(0);
  });

  it("draws solid faint grid lines, a clearer baseline and a plain range text", () => {
    serve([day("2026-08-21", "Bebidas", 100000)]);
    const { container } = render(chart());

    const grid = Array.from(
      container.querySelectorAll(".recharts-cartesian-grid-horizontal line"),
    );
    expect(grid.length).toBeGreaterThan(1);
    for (const line of grid) {
      expect(line).not.toHaveAttribute("stroke-dasharray");
      expect(line).toHaveAttribute("stroke-opacity", "0.45");
    }
    expect(
      container.querySelector(".recharts-xAxis .recharts-cartesian-axis-line"),
    ).toHaveAttribute("stroke-opacity", "1");

    const range = screen.getByTestId("category-chart-range");
    expect(range.className).toContain("text-muted-foreground");
    expect(range.className).not.toMatch(/\bborder|\bbg-|\brounded/);
  });
});
