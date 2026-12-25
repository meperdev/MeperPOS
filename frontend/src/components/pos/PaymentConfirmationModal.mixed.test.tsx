import { useState, type ComponentProps } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PaymentConfirmationModal } from "./PaymentConfirmationModal";

type Props = ComponentProps<typeof PaymentConfirmationModal>;
type Methods = Props["paymentMethods"];

/** The dialog with the caller's state, as the POS page keeps it. */
function Dialog({ initial, total = 83300 }: { initial: Methods; total?: number }) {
  const [methods, setMethods] = useState<Methods>(initial);
  return (
    <PaymentConfirmationModal
      isOpen
      onClose={vi.fn()}
      onConfirm={vi.fn()}
      cart={[]}
      subtotal={total}
      discountTotal={0}
      taxAmount={0}
      total={total}
      selectedMethod={initial[0].type}
      paymentMethods={methods}
      onPaymentMethodChange={setMethods}
      customerName="Paola Mendoza"
    />
  );
}

const amount = (name: string) => screen.getByLabelText<HTMLInputElement>(`Importe en ${name}`);
const add = (name: string) => userEvent.click(screen.getByRole("button", { name: `Agregar ${name}` }));
const write = (name: string, value: string) => fireEvent.change(amount(name), { target: { value } });
const kind = () => within(screen.getByTestId("payment-order")).getByTestId("payment-kind").textContent;

afterEach(cleanup);

describe("mixed payments (S48)", () => {
  it("moves the rest to the method nobody wrote in", async () => {
    render(<Dialog initial={[{ type: "CASH", amount: 0 }]} />);
    await userEvent.click(screen.getByRole("button", { name: /Completar con efectivo/ }));
    await add("Tarjeta");
    expect(amount("Tarjeta")).toHaveFocus();

    write("Tarjeta", "20.000");
    expect(amount("Efectivo")).toHaveValue("63.300");
    expect(screen.getByText("Toma el resto")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Confirmar pago" })).toBeEnabled();
  });

  it("gives an added method what is missing and never changes a written amount", async () => {
    render(<Dialog initial={[{ type: "CASH", amount: 0 }]} />);
    write("Efectivo", "50.000");
    await add("Tarjeta");
    expect(amount("Tarjeta")).toHaveValue("33.300");

    write("Tarjeta", "10.000");
    expect(amount("Efectivo")).toHaveValue("50.000");
    expect(screen.getByRole("button", { name: "Confirmar pago" })).toBeDisabled();

    await userEvent.click(screen.getByRole("button", { name: /Poner .*33\.300 en Tarjeta/ }));
    expect(amount("Tarjeta")).toHaveValue("33.300");
    expect(screen.getByRole("button", { name: "Confirmar pago" })).toBeEnabled();
  });

  it("splits three methods and returns the amount of the one removed", async () => {
    render(<Dialog initial={[{ type: "CARD", amount: 83300 }]} />);
    await add("Efectivo");
    write("Efectivo", "30.000");
    await add("Transferencia");
    write("Transferencia", "13.300");
    expect(amount("Tarjeta")).toHaveValue("40.000");

    await userEvent.click(screen.getByRole("button", { name: "Quitar Transferencia" }));
    expect(amount("Tarjeta")).toHaveValue("53.300");
  });

  it("names the kind of payment by where the money is", async () => {
    render(<Dialog initial={[{ type: "CASH", amount: 83300 }]} />);
    expect(kind()).toBe("Efectivo");
    await add("Tarjeta");
    // Added and still empty: the money is all cash.
    expect(kind()).toBe("Efectivo");
    write("Tarjeta", "20.000");
    expect(kind()).toBe("Mixto");
  });

  it("does not let a method left at zero block the change", async () => {
    render(<Dialog initial={[{ type: "CASH", amount: 100000 }]} />);
    await add("Tarjeta");
    expect(screen.queryByText(/Sobra un pago/)).toBeNull();
    expect(screen.getByRole("button", { name: "Confirmar pago" })).toBeEnabled();
  });

  it("puts methods and bill on top, the order below both, and the buttons in the footer", () => {
    render(<Dialog initial={[{ type: "CASH", amount: 0 }]} />);
    const order = screen.getByTestId("payment-order");
    const methods = screen.getByRole("heading", { name: "Métodos de pago" });
    expect(methods.compareDocumentPosition(order) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(order).getByText("Paola Mendoza")).toBeInTheDocument();
    const content = document.querySelector("[data-modal-content]")!;
    expect(content).toContainElement(order);
    expect(content).not.toContainElement(screen.getByRole("button", { name: "Confirmar pago" }));
  });
});
