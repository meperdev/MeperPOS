import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { PaymentStateBadge } from "@/components/sales/PaymentState";

afterEach(cleanup);

describe("PaymentStateBadge ink (S13, S12.4)", () => {
  it.each([
    ["CASH", "Efectivo"],
    ["CARD", "Tarjeta"],
  ] as const)("prints %s in neutral ink, with its text and icon", (method, label) => {
    render(<PaymentStateBadge payments={[{ method }]} />);

    const badge = screen.getByText(label).parentElement!;
    expect(badge).toHaveClass("text-foreground");
    expect(badge).not.toHaveClass("text-success-text");
    expect(badge).not.toHaveClass("text-info-text");
    expect(badge.querySelector("svg")).not.toBeNull();
  });

  it("keeps the financed state in its own tone", () => {
    render(<PaymentStateBadge payments={[]} financed />);

    const badge = screen.getByText("Financiado").parentElement!;
    expect(badge).toHaveClass("text-info-text");
    expect(badge.querySelector("svg")).not.toBeNull();
  });
});
