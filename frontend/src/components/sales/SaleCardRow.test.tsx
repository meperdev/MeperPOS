import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { SaleCardRow } from "@/components/sales/SaleCardRow";
import { PaymentStateBadge } from "@/components/sales/PaymentState";

afterEach(cleanup);

describe("SaleCardRow (S13)", () => {
  it("is one quiet line without a label, readable in full from its title", () => {
    const { container } = render(
      <SaleCardRow title="Sucursal del centro comercial">Sucursal del centro comercial</SaleCardRow>,
    );

    const line = screen.getByText("Sucursal del centro comercial");
    expect(line).toHaveClass("truncate", "text-muted-foreground");
    expect(line).toHaveAttribute("title", "Sucursal del centro comercial");
    expect(container.children).toHaveLength(1);
    expect(container.firstElementChild).toBe(line);
  });

  it("never abbreviates the payment label it sits next to", () => {
    render(<PaymentStateBadge payments={[{ method: "CASH" }]} />);

    expect(screen.getByText("Efectivo")).toBeTruthy();
    expect(screen.queryByText("Efec")).toBeNull();
  });
});
