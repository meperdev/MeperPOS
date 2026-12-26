import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";

const {
  createCustomerMutateAsyncMock,
  updateCustomerMutateAsyncMock,
  deleteCustomerMutateAsyncMock,
  toastSuccessMock,
  toastErrorMock,
  moduleState,
} = vi.hoisted(() => ({
  createCustomerMutateAsyncMock: vi.fn(),
  updateCustomerMutateAsyncMock: vi.fn(),
  deleteCustomerMutateAsyncMock: vi.fn(),
  toastSuccessMock: vi.fn(),
  toastErrorMock: vi.fn(),
  moduleState: { enabled: true },
}));

vi.mock("./customer-vehicles", () => ({
  CustomerVehicles: ({ children }: { children?: ReactNode }) => (
    <div role="group" aria-label="Vehículos">{children}</div>
  ),
}));

vi.mock("@/hooks/useBusinessModules", () => ({
  useVehiclesModule: () => ({ data: moduleState, isLoading: false }),
}));

vi.mock("@/components/layout/DashboardLayout", () => ({
  DashboardLayout: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

vi.mock("@/hooks/useCustomers", () => ({
  useCustomers: () => ({
    data: {
      data: [
        {
          id: "cust-1",
          name: "Ana Perez",
          documentType: "CC",
          documentNumber: "123456",
          email: null,
          phone: null,
          address: null,
          segment: "OCCASIONAL" as const,
          active: true,
          referencia: "REF-001",
          placaMoto: "ABC-12D",
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
      ],
    },
    isLoading: false,
  }),
  useCreateCustomer: () => ({
    mutateAsync: createCustomerMutateAsyncMock,
    isPending: false,
  }),
  useUpdateCustomer: () => ({
    mutateAsync: updateCustomerMutateAsyncMock,
    isPending: false,
  }),
  useDeleteCustomer: () => ({
    mutateAsync: deleteCustomerMutateAsyncMock,
    isPending: false,
  }),
}));

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({
    user: {
      id: "admin-1",
      role: "ADMIN",
      name: "Admin",
      email: "admin@example.com",
    },
  }),
}));

vi.mock("@/contexts/ToastContext", () => ({
  useToast: () => ({
    success: toastSuccessMock,
    error: toastErrorMock,
    info: vi.fn(),
  }),
}));

vi.mock("@/lib/api", () => ({
  getApiErrorMessage: () => "Error",
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
}));

import CustomersPage from "./page";

describe("Customers page modal — customer-supplier-info-fields (T18)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    moduleState.enabled = true;
    createCustomerMutateAsyncMock.mockResolvedValue({} as never);
    updateCustomerMutateAsyncMock.mockResolvedValue({} as never);
    deleteCustomerMutateAsyncMock.mockResolvedValue({} as never);
  });

  afterEach(() => {
    cleanup();
  });

  it("drops the pencil: the card's edit target is a real button named Editar <name>", async () => {
    const user = userEvent.setup();
    render(<CustomersPage />);

    // One "Editar" target per customer: the card's overlay button, not a nested pencil.
    const targets = screen.getAllByRole("button", { name: "Editar Ana Perez" });
    expect(targets).toHaveLength(1);
    const edit = targets[0];
    expect(edit.tagName).toBe("BUTTON");
    expect(edit.parentElement!.getAttribute("role")).toBeNull();
    expect(edit.parentElement!.className).toContain("relative");

    edit.focus();
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("heading", { name: "Editar cliente" })).toBeTruthy();
  });

  it("keeps the table row free of tab stops and opens the edit form from its name button", async () => {
    window.localStorage.setItem("meperpos:view-mode:customers", "table");
    try {
      const user = userEvent.setup();
      render(<CustomersPage />);

      const row = within(screen.getByRole("table")).getByRole("button", { name: "Editar Ana Perez" }).closest("tr")!;
      expect(row).not.toHaveAttribute("tabindex");

      await user.click(within(row).getByRole("button", { name: "Editar Ana Perez" }));
      expect(await screen.findByRole("heading", { name: "Editar cliente" })).toBeTruthy();
    } finally {
      window.localStorage.removeItem("meperpos:view-mode:customers");
    }
  });

  it("hides the motorcycle plate when the vehicles module is disabled", async () => {
    moduleState.enabled = false;
    const user = userEvent.setup();
    render(<CustomersPage />);
    expect(screen.queryByText("ABC-12D")).toBeNull();
    await user.click(screen.getByRole("button", { name: /nuevo cliente/i }));
    expect(screen.queryByLabelText(/Placa de la moto/i)).toBeNull();
    expect(screen.getByLabelText(/Referencia/i)).toBeTruthy();
  });

  it("sends Referencia and the plate typed for a new customer", async () => {
    const user = userEvent.setup();
    render(<CustomersPage />);

    await user.click(screen.getByRole("button", { name: /nuevo cliente/i }));

    const referenciaInput = await screen.findByLabelText(/Referencia/i);
    expect(referenciaInput).toBeTruthy();
    // Vehicles need a saved customer, so a new one records its plate here.
    const vehicles = within(screen.getByRole("group", { name: "Vehículos" }));
    await userEvent.type(vehicles.getByLabelText("Placa de la moto"), "XYZ-98A");
    expect(screen.queryByText("Placa anterior; se conserva por compatibilidad.")).toBeNull();

    await user.type(screen.getByLabelText(/Nombre/i), "Maria Test");
    await user.type(screen.getByLabelText(/Número de Documento/i), "9000");
    await user.type(referenciaInput, "REF-777");
    await user.click(screen.getByRole("button", { name: /^crear$/i }));

    await waitFor(() => {
      expect(createCustomerMutateAsyncMock).toHaveBeenCalled();
    });
    expect(createCustomerMutateAsyncMock).toHaveBeenCalledWith(
      expect.objectContaining({
        referencia: "REF-777",
        placaMoto: "XYZ-98A",
      })
    );
    expect(toastSuccessMock).toHaveBeenCalledWith("Cliente creado correctamente");
  });

  it("seeds referencia and placaMoto values when editing an existing customer", async () => {
    const user = userEvent.setup();
    render(<CustomersPage />);

    // The card's edit target is its overlay button named Editar <name> (an ADMIN can edit).
    await user.click(screen.getByRole("button", { name: "Editar Ana Perez" }));

    const referenciaInput = await screen.findByLabelText(/Referencia/i);
    expect(referenciaInput).toHaveValue("REF-001");
    expect(screen.getByLabelText(/Placa de la moto/i)).toHaveValue("ABC-12D");
  });

  const groupLabels = (name: string) =>
    Array.from(screen.getByRole("group", { name }).querySelectorAll("label")).map((label) =>
      label.textContent!.replace("*", ""),
    );

  it.each(["new", "edit"])("groups the %s form by what is being filled in, in one order", async (mode) => {
    const user = userEvent.setup();
    render(<CustomersPage />);
    await user.click(
      screen.getByRole("button", { name: mode === "new" ? /nuevo cliente/i : "Editar Ana Perez" }),
    );

    expect(groupLabels("Datos personales")).toEqual(["Nombre", "Tipo de documento", "Número de documento"]);
    expect(groupLabels("Contacto")).toEqual(["Teléfono", "Email", "Dirección"]);
    expect(groupLabels("Clasificación")).toEqual(["Segmento", "Referencia"]);
    // Nombre has a row to itself: it shares no grid.
    expect(screen.getByLabelText(/Nombre/).closest(".grid")).toBeNull();
    expect(screen.getByLabelText("Dirección").closest(".sm\\:col-span-2")).not.toBeNull();
  });

  it("keeps the legacy plate inside Vehículos and saves it unchanged", async () => {
    const user = userEvent.setup();
    render(<CustomersPage />);
    await user.click(screen.getByRole("button", { name: "Editar Ana Perez" }));

    const plate = within(screen.getByRole("group", { name: "Vehículos" })).getByLabelText("Placa de la moto");
    expect(screen.getByText("Placa anterior; se conserva por compatibilidad.")).toBeTruthy();
    // Clearing it must not make the field vanish while it is being edited.
    await user.clear(plate);
    expect(plate).toBeInTheDocument();
    await user.type(plate, "ABC-12D");

    await user.click(screen.getByRole("button", { name: "Actualizar" }));
    await waitFor(() => expect(updateCustomerMutateAsyncMock).toHaveBeenCalledWith({
      id: "cust-1",
      data: expect.objectContaining({ placaMoto: "ABC-12D" }),
    }));
  });

  it("renders Referencia and Placa de la moto on the customer card", () => {
    render(<CustomersPage />);
    expect(screen.getByText("Ref: REF-001")).toBeTruthy();
    expect(screen.getByText("ABC-12D")).toBeTruthy();
  });
});
