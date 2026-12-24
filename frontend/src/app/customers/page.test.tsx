import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import type { Customer } from "@/types";

const useCustomersMock = vi.fn();
const { pushMock, authState } = vi.hoisted(() => ({
  pushMock: vi.fn(),
  authState: { role: "ADMIN" },
}));
const moduleState = vi.hoisted(() => ({ enabled: false }));

vi.mock("@/components/layout/DashboardLayout", () => ({
  DashboardLayout: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushMock, replace: vi.fn() }),
}));

vi.mock("@/hooks/useCustomers", () => {
  const mutation = () => ({ mutateAsync: vi.fn(), isPending: false });
  return {
    useCustomers: (params: unknown) => useCustomersMock(params),
    useCreateCustomer: mutation,
    useUpdateCustomer: mutation,
    useDeleteCustomer: mutation,
  };
});

vi.mock("@/hooks/useBusinessModules", () => ({
  useVehiclesModule: () => ({ data: moduleState }),
}));

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ user: { id: "admin-1", role: authState.role, name: "Admin" } }),
}));

vi.mock("@/contexts/ToastContext", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }),
}));

vi.mock("@/lib/api", () => ({
  getApiErrorMessage: () => "Error",
}));

import CustomersPage from "./page";

const CUSTOMER_NAME = "Cliente Smoke";
const CUSTOMER_ID = "customer-1";

function makeCustomer(overrides: Partial<Customer> = {}): Customer {
  return {
    id: CUSTOMER_ID,
    name: CUSTOMER_NAME,
    documentType: "CC",
    documentNumber: "SMOKE005123",
    email: "asasas@gmail.com",
    phone: null,
    address: null,
    referencia: null,
    placaMoto: null,
    segment: "OCCASIONAL",
    active: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function stubWideViewport(matches: boolean) {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: vi.fn(() => ({
      matches,
      media: "(min-width: 640px)",
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  });
}

describe("Customers collection on a phone (S3.1, S3.3)", () => {
  beforeEach(() => {
    useCustomersMock.mockReturnValue({
      data: {
        data: [makeCustomer()],
        meta: { total: 1, page: 1, limit: 12, totalPages: 1 },
      },
      isLoading: false,
    });
  });

  afterEach(() => {
    window.localStorage.clear();
    Reflect.deleteProperty(window, "matchMedia");
    cleanup();
  });

  it("renders cards on a phone even with a persisted table preference", () => {
    stubWideViewport(false);
    window.localStorage.setItem("meperpos:view-mode:customers", "table");

    render(<CustomersPage />);

    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.getByRole("button", { name: `Editar ${CUSTOMER_NAME}` })).toBeTruthy();
    // The stored preference stays as it was; it is honoured again at sm.
    expect(window.localStorage.getItem("meperpos:view-mode:customers")).toBe("table");
  });

  it("keeps the persisted table on a wide viewport", () => {
    stubWideViewport(true);
    window.localStorage.setItem("meperpos:view-mode:customers", "table");

    render(<CustomersPage />);

    expect(screen.getByRole("table")).toBeTruthy();
  });

  it("hugs its contact lines instead of stretching them to a fixed height", () => {
    window.localStorage.setItem("meperpos:view-mode:customers", "grid");

    render(<CustomersPage />);

    const card = screen.getByRole("button", { name: `Editar ${CUSTOMER_NAME}` })
      .parentElement as HTMLElement;

    // The gap came from a grid-stretched card that spread its content apart and
    // reserved a magic min height for the contact block.
    expect(card.className).not.toContain("justify-between");
    expect(card.className).not.toContain("min-h-[4.25rem]");
    expect(card.className).not.toContain("flex-1");
  });

  it("shows a pressed state on the card's tap target", () => {
    window.localStorage.setItem("meperpos:view-mode:customers", "grid");

    render(<CustomersPage />);

    const card = screen.getByRole("button", { name: `Editar ${CUSTOMER_NAME}` })
      .parentElement as HTMLElement;
    expect(card.className).toContain("active:bg-muted/60");
    expect(screen.getByRole("button", { name: `Editar ${CUSTOMER_NAME}` }).className).toContain(
      "active:bg-muted/20",
    );
  });
});

function listResult(customers: Customer[], extra: Record<string, unknown> = {}) {
  return {
    data: {
      data: customers,
      meta: { total: customers.length, page: 1, limit: 12, totalPages: 1 },
    },
    isLoading: false,
    ...extra,
  };
}

function renderAs(view: "grid" | "table") {
  window.localStorage.setItem("meperpos:view-mode:customers", view);
  return render(<CustomersPage />);
}

function customerCard(name = CUSTOMER_NAME) {
  return screen.getByRole("button", { name: `Editar ${name}` }).parentElement as HTMLElement;
}

const FULL_CUSTOMER = {
  phone: "3145678901",
  email: "oscar.villalba@mail.com",
  address: "Calle 33 #21-07",
  referencia: "Portón azul",
  placaMoto: "ABC-12D",
} satisfies Partial<Customer>;

/** jsdom has no layout: "never cut" means nowrap and no truncating ancestor in the cell. */
function expectNeverCut(element: HTMLElement) {
  expect(element.className).toContain("whitespace-nowrap");
  for (let node: HTMLElement | null = element; node; node = node.parentElement) {
    expect(node.className).not.toMatch(/\btruncate\b|overflow-hidden/);
    if (node.tagName === "TD" || node.tagName === "H3" || node.className.includes("group")) break;
  }
}

describe("Customers list polish (S12, S14)", () => {
  beforeEach(() => {
    moduleState.enabled = true;
    useCustomersMock.mockReturnValue(listResult([makeCustomer(FULL_CUSTOMER)]));
  });

  afterEach(() => {
    moduleState.enabled = false;
    authState.role = "ADMIN";
    useCustomersMock.mockReset();
    pushMock.mockReset();
    window.localStorage.clear();
    cleanup();
  });

  it("folds the document under the customer name in the table", () => {
    renderAs("table");

    expect(screen.queryByRole("columnheader", { name: "Documento" })).toBeNull();
    const [customerCell] = within(screen.getAllByRole("row")[1]).getAllByRole("cell");
    expect(within(customerCell).getByText(CUSTOMER_NAME)).toBeTruthy();
    expectNeverCut(within(customerCell).getByText("SMOKE005123"));
  });

  it("leaves address and plate or reference out of the table below xl", () => {
    renderAs("table");

    const header = screen.getByRole("columnheader", { name: "Placa / Ref" });
    const plateCell = screen.getByText("ABC-12D").closest("td") as HTMLElement;
    for (const cell of [header, plateCell]) {
      expect(cell.className).toContain("hidden");
      expect(cell.className).toContain("xl:table-cell");
    }
    const address = screen.getByText("Calle 33 #21-07");
    expect(address.className).toContain("hidden");
    expect(address.className).toContain("xl:inline");
    expect(address.getAttribute("title")).toBe("Calle 33 #21-07");
  });

  it("truncates a long email with its title and never the phone", () => {
    renderAs("table");

    const email = screen.getByText("oscar.villalba@mail.com");
    expect(email.className).toContain("truncate");
    expect(email.getAttribute("title")).toBe("oscar.villalba@mail.com");
    expectNeverCut(screen.getByText("3145678901"));
  });

  it("ends the table card at its last row", () => {
    renderAs("table");

    const tableCard = screen.getByRole("table").parentElement?.parentElement as HTMLElement;
    expect(tableCard.className).toContain("rounded-xl");
    expect(tableCard.className).not.toContain("flex-1");
  });

  it("keeps the segment badge out of the name row and the card identifiers whole", () => {
    renderAs("grid");

    const card = customerCard();
    const name = within(card).getByRole("heading", { name: CUSTOMER_NAME });
    const badge = within(card).getByText("Ocasional");
    const documentNumber = within(card).getByText("SMOKE005123");
    // Same column as name and document, on its own line: it takes no width from them.
    expect(badge.parentElement?.parentElement).toBe(name.parentElement);
    expect(badge.parentElement).not.toBe(documentNumber.parentElement);
    expectNeverCut(documentNumber);
    expectNeverCut(within(card).getByText("3145678901"));
    expect(within(card).getByText("oscar.villalba@mail.com").getAttribute("title")).toBe(
      "oscar.villalba@mail.com",
    );
    for (const value of ["Calle 33 #21-07", "ABC-12D", "Ref: Portón azul"]) {
      expect(within(card).getByText(value)).toBeTruthy();
    }
  });

  it.each(["grid", "table"] as const)(
    "tints only the VIP segment and never paints a status color (%s)",
    (view) => {
      useCustomersMock.mockReturnValue(
        listResult([
          makeCustomer({ id: "v", name: "Uno", segment: "VIP" }),
          makeCustomer({ id: "f", name: "Dos", segment: "FREQUENT" }),
          makeCustomer({ id: "o", name: "Tres", segment: "OCCASIONAL" }),
          makeCustomer({ id: "i", name: "Cuatro", segment: "INACTIVE" }),
        ]),
      );
      renderAs(view);

      const badge = (name: string, label: string) => {
        const edit = screen.getByRole("button", { name: `Editar ${name}` });
        const scope = (view === "table" ? edit.closest("tr") : edit.parentElement) as HTMLElement;
        return within(scope).getByText(label).className;
      };

      expect(badge("Uno", "VIP")).toContain("bg-primary/10");
      for (const [name, label] of [["Dos", "Frecuente"], ["Tres", "Ocasional"], ["Cuatro", "Inactivo"]]) {
        expect(badge(name, label)).toContain("bg-muted");
        expect(badge(name, label)).not.toMatch(/success|warning|danger|primary/);
      }
      expect(badge("Cuatro", "Inactivo")).toContain("text-muted-foreground");
      expect(badge("Tres", "Ocasional")).not.toContain("text-muted-foreground");
    },
  );

  it.each([
    ["search", async (user: ReturnType<typeof userEvent.setup>) => user.type(screen.getByRole("searchbox"), "zz")],
    ["segment", async (user: ReturnType<typeof userEvent.setup>) => user.click(screen.getByRole("button", { name: "VIP" }))],
  ])("says a list emptied by the %s has no results, not no customers", async (_, narrow) => {
    useCustomersMock.mockImplementation((params: { search?: string; segment?: string }) =>
      listResult(params.search || params.segment ? [] : [makeCustomer()]),
    );
    const user = userEvent.setup();
    renderAs("grid");

    await narrow(user);

    expect(screen.getByText("Sin resultados")).toBeTruthy();
    expect(screen.queryByText("No hay clientes")).toBeNull();
    expect(screen.getByRole("button", { name: "Limpiar filtros" })).toBeTruthy();
  });

  it("resets both the search and the segment when clearing", async () => {
    useCustomersMock.mockImplementation((params: { search?: string; segment?: string }) =>
      listResult(params.search || params.segment ? [] : [makeCustomer()]),
    );
    const user = userEvent.setup();
    renderAs("grid");
    await user.type(screen.getByRole("searchbox"), "zz");
    await user.click(screen.getByRole("button", { name: "VIP" }));

    await user.click(screen.getByRole("button", { name: "Limpiar filtros" }));

    expect((screen.getByRole("searchbox") as HTMLInputElement).value).toBe("");
    expect(screen.getByRole("button", { name: "Todos" }).getAttribute("aria-pressed")).toBe("true");
    expect(useCustomersMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 1, search: undefined, segment: undefined }),
    );
    expect(customerCard()).toBeTruthy();
  });

  it("says there are no customers only for a truly empty list", () => {
    useCustomersMock.mockReturnValue(listResult([]));

    renderAs("grid");

    expect(screen.getByText("No hay clientes")).toBeTruthy();
    expect(screen.queryByText("Sin resultados")).toBeNull();
    expect(screen.queryByRole("button", { name: "Limpiar filtros" })).toBeNull();
  });

  it("shows a failed request with retry instead of an empty list", async () => {
    const refetch = vi.fn();
    useCustomersMock.mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: true,
      error: new Error("boom"),
      refetch,
    });
    renderAs("grid");

    expect(screen.queryByText("No hay clientes")).toBeNull();
    await userEvent.setup().click(screen.getByRole("button", { name: "Reintentar" }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it.each(["grid", "table"] as const)(
    "keeps the history link, and edit and delete for ADMIN only (%s)",
    async (view) => {
      authState.role = "CASHIER";
      renderAs(view);

      expect(screen.queryByRole("button", { name: `Editar ${CUSTOMER_NAME}` })).toBeNull();
      expect(screen.queryByRole("button", { name: `Eliminar ${CUSTOMER_NAME}` })).toBeNull();
      await userEvent.setup().click(screen.getByRole("button", { name: /historial/i }));
      expect(pushMock).toHaveBeenCalledWith(
        `/sales?customerId=${CUSTOMER_ID}&customerName=Cliente%20Smoke`,
      );
    },
  );
});
