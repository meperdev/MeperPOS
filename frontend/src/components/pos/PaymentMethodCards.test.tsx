import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PaymentMethodCards } from "@/components/pos/PaymentMethodCards";

afterEach(() => {
  cleanup();
});

describe("PaymentMethodCards layout", () => {
  it("lists the three methods as lines, icon beside label, and marks the chosen one (S40)", () => {
    render(<PaymentMethodCards selectedMethod="CASH" onMethodChange={vi.fn()} />);

    expect(screen.getByRole("group", { name: "Método de pago" })).toBeInTheDocument();
    const cash = screen.getByRole("button", { name: "Efectivo" });
    const others = ["Tarjeta", "Transferencia"].map((name) => screen.getByRole("button", { name }));

    expect(cash).toHaveAttribute("aria-pressed", "true");
    expect(cash.className).toContain("bg-primary-light");
    expect(cash.className).not.toMatch(/success|emerald|green/);
    // The icon and the check: the choice does not rest on color alone.
    expect(cash.querySelectorAll("svg")).toHaveLength(2);
    for (const other of others) {
      expect(other).toHaveAttribute("aria-pressed", "false");
      expect(other.querySelectorAll("svg")).toHaveLength(1);
      expect(other.className).not.toContain("flex-col");
    }
  });

  it("keeps labels from truncating and notifies on method switch", async () => {
    const user = userEvent.setup();
    const onMethodChange = vi.fn();
    render(<PaymentMethodCards selectedMethod="CASH" onMethodChange={onMethodChange} />);

    const label = screen.getByText("Transferencia");
    expect(label.className).not.toContain("truncate");
    expect(label.className).toContain("whitespace-nowrap");

    await user.click(screen.getByRole("button", { name: "Tarjeta" }));
    expect(onMethodChange).toHaveBeenCalledWith("CARD");
  });
});
