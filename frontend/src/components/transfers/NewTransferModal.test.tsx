import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { NewTransferModal } from "./NewTransferModal";

const createMock = vi.hoisted(() => vi.fn());

vi.mock("@/hooks/useTransfers", () => ({
  useCreateTransfer: () => ({ mutateAsync: createMock, isPending: false }),
}));
vi.mock("@/hooks/useLocations", () => ({
  useLocations: () => ({
    data: [
      { id: "site-a", name: "Sede principal", type: "STORE" },
      { id: "site-b", name: "Bodega norte", type: "WAREHOUSE" },
    ],
    isError: false,
  }),
}));
vi.mock("@/hooks/useProducts", () => ({
  useProducts: () => ({
    data: { data: [{ id: "p1", name: "Arroz", sku: "ARR-1", availableStock: 5 }] },
    isError: false,
    isFetching: false,
  }),
}));
vi.mock("@/contexts/ToastContext", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn() }),
}));

describe("NewTransferModal", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  // A barcode reader ends every scan with Enter: it must never send stock away.
  it("never dispatches on Enter in an input, only from its button", async () => {
    createMock.mockResolvedValue({ number: 7 });
    const user = userEvent.setup();
    render(<NewTransferModal isOpen onClose={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: /sede de origen/i }));
    await user.click(screen.getByRole("option", { name: /Sede principal/ }));
    await user.click(screen.getByRole("button", { name: /sede de destino/i }));
    await user.click(screen.getByRole("option", { name: /Bodega norte/ }));
    const search = screen.getByRole("searchbox", { name: "Buscar producto" });
    await user.type(search, "arroz");
    await user.click(screen.getByRole("option", { name: /Arroz/ }));

    // `fireEvent` answers false when the Enter's default action was cancelled.
    expect(fireEvent.keyDown(search, { key: "Enter" })).toBe(false);
    expect(fireEvent.keyDown(screen.getByRole("textbox", { name: "Cantidad" }), { key: "Enter" })).toBe(false);
    expect(createMock).not.toHaveBeenCalled();

    // Buttons and the notes keep their own Enter.
    expect(fireEvent.keyDown(screen.getByRole("textbox", { name: "Notas" }), { key: "Enter" })).toBe(true);
    const dispatch = screen.getByRole("button", { name: "Despachar transferencia" });
    expect(fireEvent.keyDown(dispatch, { key: "Enter" })).toBe(true);

    await user.click(dispatch);
    await waitFor(() => expect(createMock).toHaveBeenCalledOnce());
  });
});
