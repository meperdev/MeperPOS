import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { CashRegister, LocationSite } from "@/types";

const { toastSuccess, toastError, createMutateAsync, updateMutateAsync } =
  vi.hoisted(() => ({
    toastSuccess: vi.fn(),
    toastError: vi.fn(),
    createMutateAsync: vi.fn(),
    updateMutateAsync: vi.fn(),
  }));

vi.mock("@/contexts/ToastContext", () => ({
  useToast: () => ({
    success: toastSuccess,
    error: toastError,
    warning: vi.fn(),
    info: vi.fn(),
  }),
}));

vi.mock("@/hooks/useCashRegisters", () => ({
  useCreateCashRegister: () => ({
    mutateAsync: createMutateAsync,
    isPending: false,
  }),
  useUpdateCashRegister: () => ({
    mutateAsync: updateMutateAsync,
    isPending: false,
  }),
}));

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return {
    ...actual,
    getApiErrorMessage: (_error: unknown, fallback: string) => fallback,
  };
});

import { SiteCashRegisters } from "./SiteCashRegisters";

const register: CashRegister = {
  id: "cr-1",
  name: "Caja principal",
  organizationId: "org-1",
  locationId: "site-a",
  isDefault: true,
  active: true,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

const store: LocationSite = {
  id: "site-a",
  name: "Sede centro",
  type: "STORE",
  isDefault: true,
  active: true,
};

function renderRegisters() {
  return render(<SiteCashRegisters site={store} registers={[register]} />);
}

beforeEach(() => {
  vi.clearAllMocks();
  createMutateAsync.mockResolvedValue({ id: "cr-2" });
  updateMutateAsync.mockResolvedValue({ id: "cr-1" });
});

afterEach(cleanup);

describe("cash register create/rename dialog (S16 B7)", () => {
  it("shows a validation message instead of silently returning on a whitespace-only new name", async () => {
    renderRegisters();
    await userEvent.click(screen.getByRole("button", { name: /Nueva caja/ }));

    const name = screen.getByLabelText(/Nombre/);
    await userEvent.type(name, "   ");
    await userEvent.click(screen.getByRole("button", { name: "Crear caja" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Ingresa un nombre válido",
    );
    expect(name).toHaveAccessibleDescription("Ingresa un nombre válido");
    expect(createMutateAsync).not.toHaveBeenCalled();
    // The dialog stays open so the name can be corrected.
    expect(screen.getByRole("button", { name: "Crear caja" })).toBeInTheDocument();
  });

  it("shows a validation message instead of silently returning on a whitespace-only rename", async () => {
    renderRegisters();
    await userEvent.click(
      screen.getByRole("button", { name: "Renombrar caja Caja principal" }),
    );

    const name = screen.getByLabelText(/Nombre/);
    await userEvent.clear(name);
    await userEvent.type(name, "   ");
    await userEvent.click(screen.getByRole("button", { name: "Guardar" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Ingresa un nombre válido",
    );
    expect(updateMutateAsync).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Guardar" })).toBeInTheDocument();
  });

  it("trims a valid rename, reports it and closes the dialog", async () => {
    renderRegisters();
    await userEvent.click(
      screen.getByRole("button", { name: "Renombrar caja Caja principal" }),
    );

    const name = screen.getByLabelText(/Nombre/);
    await userEvent.clear(name);
    await userEvent.type(name, "  Caja renombrada  ");
    await userEvent.click(screen.getByRole("button", { name: "Guardar" }));

    await waitFor(() =>
      expect(updateMutateAsync).toHaveBeenCalledWith({
        id: "cr-1",
        data: { name: "Caja renombrada" },
      }),
    );
    expect(toastSuccess).toHaveBeenCalledWith("Caja actualizada", {
      description: "Caja renombrada",
    });
    expect(screen.queryByRole("button", { name: "Guardar" })).toBeNull();
  });

  it("reports a failed rename with the shared update error message", async () => {
    updateMutateAsync.mockRejectedValue(new Error("servidor"));
    renderRegisters();
    await userEvent.click(
      screen.getByRole("button", { name: "Renombrar caja Caja principal" }),
    );

    const name = screen.getByLabelText(/Nombre/);
    await userEvent.clear(name);
    await userEvent.type(name, "Caja renombrada");
    await userEvent.click(screen.getByRole("button", { name: "Guardar" }));

    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith("No se pudo guardar la caja", {
        description: "Inténtalo de nuevo.",
      }),
    );
    // The dialog stays open on failure.
    expect(screen.getByRole("button", { name: "Guardar" })).toBeInTheDocument();
  });
});

describe("register row on a narrow card (S35)", () => {
  const second: CashRegister = {
    ...register,
    id: "cr-2",
    name: "Caja secundaria",
    isDefault: false,
  };

  it("shows the register name whole, on a line apart from actions that wrap", () => {
    render(<SiteCashRegisters site={store} registers={[second]} />);

    const name = screen.getByText("Caja secundaria");
    const actions = screen.getByRole("button", {
      name: "Renombrar caja Caja secundaria",
    }).parentElement as HTMLElement;
    expect(name).not.toHaveClass("truncate");
    expect(name).toHaveClass("break-words");
    expect(actions).toHaveClass("flex-wrap");
    expect(name.parentElement).not.toContainElement(actions);
  });

  it("names the register in the make-default action and sends the same request", async () => {
    render(<SiteCashRegisters site={store} registers={[second]} />);

    await userEvent.click(
      screen.getByRole("button", {
        name: "Hacer principal caja Caja secundaria",
      }),
    );

    await waitFor(() =>
      expect(updateMutateAsync).toHaveBeenCalledWith({
        id: "cr-2",
        data: { isDefault: true },
      }),
    );
  });
});
