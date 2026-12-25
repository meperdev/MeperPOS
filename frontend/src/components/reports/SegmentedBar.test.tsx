import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { SegmentedBar } from "./SegmentedBar";

const segments = [
  { key: "a", value: 990, color: "var(--chart-1)", title: "A: 99%" },
  { key: "b", value: 10, color: "var(--chart-2)", title: "B: 1%" },
];

function drawn() {
  return Array.from(screen.getByRole("img", { name: "Mezcla" }).children) as HTMLElement[];
}

afterEach(cleanup);

describe("SegmentedBar", () => {
  it("separates its segments by 2px with soft corners and keeps a small one visible", () => {
    render(<SegmentedBar label="Mezcla" segments={segments} active={null} />);

    expect(screen.getByRole("img", { name: "Mezcla" })).toHaveClass("gap-0.5");
    const [big, small] = drawn();
    // Widths share what the gaps leave, in proportion to each amount.
    expect(big.style.flexGrow).toBe("990");
    expect(small.style.flexGrow).toBe("10");
    expect(small).toHaveClass("basis-0", "min-w-0.5", "rounded-[2px]");
    expect(big).toHaveClass("first:rounded-l-[5px]", "last:rounded-r-[5px]");
  });

  it("dims every segment but the active one", () => {
    const { rerender } = render(
      <SegmentedBar label="Mezcla" segments={segments} active={null} />,
    );
    for (const segment of drawn()) expect(segment).not.toHaveClass("opacity-30");

    rerender(<SegmentedBar label="Mezcla" segments={segments} active="b" />);

    const [big, small] = drawn();
    expect(big).toHaveClass("opacity-30");
    expect(small).not.toHaveClass("opacity-30");
  });
});
