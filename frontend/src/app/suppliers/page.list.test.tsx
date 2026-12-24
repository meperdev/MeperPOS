import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";

/** S12 and S15: the supplier list at 704px, its failed request and its empty states. */

const useSuppliersMock = vi.fn();
const refetchMock = vi.fn();

vi.mock("@/components/layout/DashboardLayout", () => ({
  DashboardLayout: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

vi.mock("@/hooks/useSuppliers", () => {
  const mutation = () => ({ mutateAsync: vi.fn(), isPending: false });
  return {
    useSuppliers: (params: unknown) => useSuppliersMock(params),
    useCreateSupplier: mutation,
    useUpdateSupplier: mutation,
    useDeactivateSupplier: mutation,
    useReactivateSupplier: mutation,
  };
});

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ user: { id: "admin-1", role: "ADMIN", name: "Admin" } }),
}));

vi.mock("@/contexts/ToastContext", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }),
}));

vi.mock("@/lib/api", () => ({
  getApiErrorMessage: (_error: unknown, fallback: string) => fallback,
}));

import SuppliersPage from "./page";

const NAME = "Distribuidora Andina";
const EMPTY_REGISTRY = "No hay proveedores registrados";

function supplier(overrides: Record<string, unknown> = {}) {
  return {
    id: "supplier-1",
    name: NAME,
    documentNumber: "900123456-1",
    contactName: "Pedro Gómez",
    phone: "6012345678",
    email: "ventas@andina.com",
    address: "Zona Industrial Km 2",
    bank: "Davivienda",
    accountType: "CHECKING",
    accountNumber: "3012345678",
    active: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function answer(rows: Record<string, unknown>[]) {
  useSuppliersMock.mockReturnValue({
    data: {
      data: rows,
      meta: { total: rows.length, page: 1, limit: 10, totalPages: 1 },
    },
    isLoading: false,
    isError: false,
    refetch: refetchMock,
  });
}

function lastQuery() {
  return useSuppliersMock.mock.calls.at(-1)![0] as {
    search?: string;
    status: string;
    page: number;
  };
}

function renderView(view: "grid" | "table") {
  window.localStorage.setItem("meperpos:view-mode:suppliers", view);
  return render(<SuppliersPage />);
}

beforeEach(() => {
  answer([supplier()]);
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  useSuppliersMock.mockReset();
  refetchMock.mockReset();
});

describe("Suppliers failed request (S12.5)", () => {
  it("shows the error with a retry, never the empty state", async () => {
    useSuppliersMock.mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: true,
      error: new Error("boom"),
      refetch: refetchMock,
    });
    renderView("table");

    expect(screen.getByRole("alert")).toHaveTextContent("No se pudieron cargar los proveedores.");
    expect(screen.queryByText(EMPTY_REGISTRY)).toBeNull();
    expect(screen.queryByText(/No hay proveedores|Sin resultados/)).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Reintentar" }));
    expect(refetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("Suppliers empty states (S12.5)", () => {
  it("does not claim nothing is registered under the default Activos filter", async () => {
    answer([]);
    renderView("table");

    expect(screen.getByText("No hay proveedores activos")).toBeInTheDocument();
    expect(screen.queryByText(EMPTY_REGISTRY)).toBeNull();
    expect(lastQuery().status).toBe("active");

    await userEvent.click(screen.getByRole("button", { name: "Ver todos" }));
    expect(lastQuery().status).toBe("all");
    // Nothing is filtered now, so this is the truly empty list and there is nothing to clear.
    expect(screen.getByText(EMPTY_REGISTRY)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Limpiar filtros|Ver todos/ })).toBeNull();
  });

  it("claims nothing about the list while the previous answer is still on screen", () => {
    useSuppliersMock.mockReturnValue({
      data: { data: [], meta: { total: 0, page: 1, limit: 10, totalPages: 1 } },
      isLoading: false,
      isFetching: true,
      isPlaceholderData: true,
      refetch: refetchMock,
    });
    renderView("table");

    expect(screen.queryByText(/No hay proveedores/)).toBeNull();
  });

  it("offers to clear a search and a status filter back to Activos", async () => {
    answer([]);
    renderView("table");

    await userEvent.click(screen.getByRole("button", { name: "Inactivos" }));
    expect(screen.getByText("No hay proveedores inactivos")).toBeInTheDocument();
    await userEvent.type(screen.getByRole("searchbox"), "zzz");
    expect(screen.getByText("Sin resultados para tu búsqueda")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Limpiar filtros" }));
    expect(screen.getByRole("searchbox")).toHaveValue("");
    expect(lastQuery()).toMatchObject({ status: "active", page: 1 });
    expect(lastQuery().search).toBeUndefined();
  });
});

describe("Suppliers table (S12, S15)", () => {
  it("fits 704px: no minimum width, location and avatar only from xl", () => {
    renderView("table");

    const table = screen.getByRole("table");
    expect(table.className).not.toMatch(/min-w-\[/);

    const header = screen.getByRole("columnheader", { name: "Ubicación" });
    const cell = screen.getByText("Zona Industrial Km 2").closest("td")!;
    for (const node of [header, cell]) {
      expect(node.className).toContain("hidden");
      expect(node.className).toContain("xl:table-cell");
    }
    const avatar = within(table).getByText("DA").parentElement!.parentElement!;
    expect(avatar.className).toContain("hidden");
    expect(avatar.className).toContain("xl:block");

    // What the row keeps: NIT, contact, account, status and actions.
    for (const name of ["Proveedor", "Contacto", "Cuenta bancaria", "Estado", "Acciones"]) {
      expect(screen.getByRole("columnheader", { name }).className).not.toContain("hidden");
    }
  });

  it("never cuts the NIT, the phone or the account", () => {
    renderView("table");

    expect(screen.getByRole("button", { name: `Editar ${NAME}` }).className).not.toContain("truncate");
    for (const text of ["NIT · 900123456-1", "6012345678", "3012345678"]) {
      const node = screen.getByText(text);
      expect(node.className).toContain("whitespace-nowrap");
      expect(node.className).not.toContain("truncate");
    }
  });

  it("wraps a long account key instead of widening the table or cutting it", () => {
    const key = "pagos@distribuidora.com.co";
    answer([supplier({ bank: "Bre-B", accountNumber: key })]);
    renderView("table");

    const node = screen.getByText(key);
    expect(node.className).toContain("wrap-anywhere");
    expect(node.className).not.toContain("truncate");
  });

  it("puts the bank chip above one line with the account type, number and copy button", () => {
    renderView("table");

    const number = screen.getByText("3012345678");
    const line = number.parentElement!;
    expect(line).toContainElement(screen.getByText("Corriente"));
    expect(line).toContainElement(screen.getByRole("button", { name: `Copiar cuenta de ${NAME}` }));
    expect(line.className).not.toContain("flex-wrap");

    const chip = screen.getByText("Davivienda");
    expect(line).not.toContainElement(chip);
    expect(chip.parentElement).toBe(line.parentElement);
    expect(line.parentElement!.className).toContain("flex-col");
  });

  it("gives the phone and the email one line each", () => {
    renderView("table");

    const phone = screen.getByText("6012345678");
    const email = screen.getByText("ventas@andina.com");
    expect(phone.tagName).toBe("P");
    expect(email.tagName).toBe("P");
    expect(phone.parentElement).toBe(email.parentElement);
  });

  it("keeps the status column for active and inactive suppliers", () => {
    answer([supplier(), supplier({ id: "supplier-2", name: "Otra Marca", active: false })]);
    renderView("table");

    const table = screen.getByRole("table");
    expect(within(table).getByText("Activo")).toBeInTheDocument();
    expect(within(table).getByText("Inactivo")).toBeInTheDocument();
  });

  it("keeps Reactivar named while it is icon-only below xl", () => {
    answer([supplier({ active: false })]);
    renderView("table");

    const reactivate = screen.getByRole("button", { name: "Reactivar" });
    const label = within(reactivate).getByText("Reactivar");
    expect(label.className).toContain("sr-only");
    expect(label.className).toContain("xl:not-sr-only");
    // 36px target while the icon stands alone.
    expect(reactivate.className).toMatch(/(^|\s)h-9(\s|$)/);
    expect(reactivate.className).toMatch(/(^|\s)w-9(\s|$)/);
  });

  it("ends the table card at its last row (S12.3)", () => {
    renderView("table");

    const card = screen.getByRole("table").parentElement!.parentElement!;
    expect(card.className).not.toContain("flex-1");
  });
});

describe("Suppliers cards (S12, S15)", () => {
  it("shows the status only for an inactive supplier", () => {
    answer([supplier(), supplier({ id: "supplier-2", name: "Otra Marca", active: false })]);
    renderView("grid");

    const cardOf = (name: string) => screen.getByRole("heading", { name }).closest<HTMLElement>("div.group")!;
    expect(within(cardOf(NAME)).queryByText(/^(Activo|Inactivo)$/)).toBeNull();
    expect(within(cardOf("Otra Marca")).getByText("Inactivo")).toBeInTheDocument();
  });

  it("says the bank is missing when only the account is known", () => {
    answer([supplier({ bank: null })]);
    renderView("grid");

    expect(screen.getByText("Sin banco")).toBeInTheDocument();
    expect(screen.getByText("3012345678")).toBeInTheDocument();
  });

  it("never cuts the NIT", () => {
    renderView("grid");

    const nit = screen.getByText("900123456-1");
    expect(nit.className).not.toContain("truncate");
    expect(nit.className).toContain("whitespace-nowrap");
    expect(nit.parentElement!.className).toContain("flex-wrap");
  });
});
