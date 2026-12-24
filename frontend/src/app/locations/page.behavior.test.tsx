import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import type { CashRegister, LocationSite, PlanLimitsStatus } from "@/types";

const {
  createMutateAsync,
  updateMutateAsync,
  chooseMutateAsync,
  toastSuccess,
  toastError,
  planLimitsRefetch,
  state,
  registerState,
} = vi.hoisted(() => {
  const state = {
    sites: [] as LocationSite[],
    planLimits: undefined as PlanLimitsStatus | undefined,
    planLimitsError: false,
    choosePending: false,
    isLoading: false,
    isError: false,
  };
  return {
    createMutateAsync: vi.fn(),
    updateMutateAsync: vi.fn(),
    chooseMutateAsync: vi.fn(),
    toastSuccess: vi.fn(),
    toastError: vi.fn(),
    planLimitsRefetch: vi.fn(),
    state,
    registerState: {
      registers: [] as CashRegister[],
      status: "ready" as "ready" | "pending" | "failed",
      refetch: vi.fn(),
      createMutateAsync: vi.fn(),
      updateMutateAsync: vi.fn(),
    },
  };
});

vi.mock("@/components/layout/DashboardLayout", () => ({
  DashboardLayout: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

vi.mock("@/contexts/ToastContext", () => ({
  useToast: () => ({ success: toastSuccess, error: toastError }),
}));

vi.mock("@/hooks/useLocations", () => ({
  useLocations: () => ({
    data: state.isLoading || state.isError ? undefined : state.sites,
    isLoading: state.isLoading,
    isError: state.isError,
    refetch: vi.fn(),
  }),
  useCreateLocation: () => ({ mutateAsync: createMutateAsync, isPending: false }),
  useUpdateLocation: () => ({ mutateAsync: updateMutateAsync, isPending: false }),
  useChooseSitesToKeep: () => ({ mutateAsync: chooseMutateAsync, isPending: state.choosePending }),
}));

vi.mock("@/hooks/usePlanLimits", () => ({
  usePlanLimits: () => ({
    data: state.planLimitsError ? undefined : state.planLimits,
    isLoading: false,
    isError: state.planLimitsError,
    refetch: planLimitsRefetch,
  }),
}));

vi.mock("@/hooks/useCashRegisters", () => ({
  useCashRegisters: () => ({
    data: registerState.status === "ready" ? registerState.registers : undefined,
    isError: registerState.status === "failed",
    refetch: registerState.refetch,
  }),
  useCreateCashRegister: () => ({
    mutateAsync: registerState.createMutateAsync,
    isPending: false,
  }),
  useUpdateCashRegister: () => ({
    mutateAsync: registerState.updateMutateAsync,
    isPending: false,
  }),
}));

import LocationsPage from "./page";

async function chooseRegisterAction(
  user: ReturnType<typeof userEvent.setup>,
  register: string,
  action: string,
) {
  await user.click(
    screen.getByRole("button", { name: `Acciones de caja ${register}` }),
  );
  await user.click(screen.getByRole("menuitem", { name: action }));
}

const principal: LocationSite = {
  id: "site-a",
  name: "Sede centro",
  type: "STORE",
  isDefault: true,
};
const warehouse: LocationSite = {
  id: "site-b",
  name: "Bodega norte",
  type: "WAREHOUSE",
  isDefault: false,
};

beforeEach(() => {
  state.sites = [];
  state.planLimits = undefined;
  state.planLimitsError = false;
  state.choosePending = false;
  state.isLoading = false;
  state.isError = false;
  registerState.registers = [];
  registerState.status = "ready";
  registerState.createMutateAsync.mockResolvedValue({});
  registerState.updateMutateAsync.mockResolvedValue({});
  vi.clearAllMocks();
  window.localStorage.clear();
  createMutateAsync.mockResolvedValue({});
  updateMutateAsync.mockResolvedValue({});
  chooseMutateAsync.mockResolvedValue([]);
});

afterEach(cleanup);

describe("site management page", () => {
  it("lists each site with its type and marks the principal one", () => {
    state.sites = [principal, warehouse];
    render(<LocationsPage />);

    expect(screen.getByText("Sede centro")).toBeInTheDocument();
    expect(screen.getByText("Bodega norte")).toBeInTheDocument();
    expect(screen.getByText("Sucursal")).toBeInTheDocument();
    expect(screen.getByText("Bodega")).toBeInTheDocument();
    expect(screen.getByText("Principal")).toBeInTheDocument();
    expect(screen.getByText("2 sedes")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Editar sede Bodega norte" }),
    ).toBeInTheDocument();
  });

  it("splits the directory by type and prints no empty contact lines", () => {
    state.sites = [principal, warehouse];
    render(<LocationsPage />);

    expect(screen.getByText("sucursal")).toBeInTheDocument();
    expect(screen.getByText("bodega")).toBeInTheDocument();
    expect(screen.queryByText("Sin dirección")).toBeNull();
    expect(screen.queryByText("Sin teléfono")).toBeNull();
  });

  it("invites the first site when the organization has none", () => {
    render(<LocationsPage />);

    expect(screen.getByText("Sin sedes todavía")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Nueva sede/ }),
    ).toBeInTheDocument();
  });

  it("offers a retry when the directory cannot be read", () => {
    state.isError = true;
    render(<LocationsPage />);

    expect(screen.getByRole("alert")).toHaveTextContent(
      "No se pudieron cargar las sedes.",
    );
    expect(
      screen.getByRole("button", { name: "Reintentar" }),
    ).toBeInTheDocument();
  });

  it("creates a warehouse from the new-site dialog", async () => {
    const user = userEvent.setup();
    render(<LocationsPage />);

    await user.click(screen.getByRole("button", { name: /Nueva sede/ }));
    const dialog = screen.getByRole("dialog");
    await user.type(within(dialog).getByRole("textbox", { name: /Nombre/ }), "  Bodega sur  ");
    await user.click(within(dialog).getByRole("button", { name: "Tipo" }));
    await user.click(await screen.findByRole("option", { name: "Bodega" }));
    await user.click(within(dialog).getByRole("button", { name: "Crear sede" }));

    await waitFor(() =>
      expect(createMutateAsync).toHaveBeenCalledWith({
        name: "Bodega sur",
        type: "WAREHOUSE",
        address: "",
        phone: "",
      }),
    );
    expect(toastSuccess).toHaveBeenCalledWith(
      "Sede creada",
      expect.objectContaining({
        description: "Asigna el acceso a cada persona desde Usuarios.",
      }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("renames the principal site without offering a type change", async () => {
    state.sites = [principal];
    const user = userEvent.setup();
    render(<LocationsPage />);

    await user.click(
      screen.getByRole("button", { name: "Editar sede Sede centro" }),
    );
    const dialog = screen.getByRole("dialog");
    const nameField = within(dialog).getByRole("textbox", { name: /Nombre/ });
    expect(nameField).toHaveValue("Sede centro");
    expect(within(dialog).getByRole("button", { name: "Tipo" })).toBeDisabled();
    expect(dialog).toHaveTextContent(
      "La sede principal opera el punto de venta, así que se mantiene como sucursal.",
    );

    await user.clear(nameField);
    await user.type(nameField, "Sede principal");
    await user.click(within(dialog).getByRole("button", { name: "Guardar" }));

    await waitFor(() =>
      expect(updateMutateAsync).toHaveBeenCalledWith({
        id: principal.id,
        data: { name: "Sede principal", address: "", phone: "" },
      }),
    );
    expect(toastSuccess).toHaveBeenCalledWith("Sede actualizada", {
      description: "Sede principal",
    });
  });

  it("changes the type of a non-principal site", async () => {
    state.sites = [warehouse];
    const user = userEvent.setup();
    render(<LocationsPage />);

    await user.click(
      screen.getByRole("button", { name: "Editar sede Bodega norte" }),
    );
    const dialog = screen.getByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Tipo" }));
    await user.click(await screen.findByRole("option", { name: "Sucursal" }));
    await user.click(within(dialog).getByRole("button", { name: "Guardar" }));

    await waitFor(() =>
      expect(updateMutateAsync).toHaveBeenCalledWith({
        id: warehouse.id,
        data: { name: "Bodega norte", type: "STORE", address: "", phone: "" },
      }),
    );
  });

  it("keeps the dialog open and reports a rejected save", async () => {
    createMutateAsync.mockRejectedValueOnce(new Error("conflict"));
    const user = userEvent.setup();
    render(<LocationsPage />);

    await user.click(screen.getByRole("button", { name: /Nueva sede/ }));
    const dialog = screen.getByRole("dialog");
    await user.type(within(dialog).getByRole("textbox", { name: /Nombre/ }), "Bodega norte");
    await user.click(within(dialog).getByRole("button", { name: "Crear sede" }));

    await waitFor(() => expect(toastError).toHaveBeenCalled());
    expect(toastError).toHaveBeenCalledWith("No se pudo guardar la sede", {
      description: "Revisa el nombre y el tipo de sede.",
    });
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("creates a site with its address and phone, trimmed", async () => {
    const user = userEvent.setup();
    render(<LocationsPage />);

    await user.click(screen.getByRole("button", { name: /Nueva sede/ }));
    const dialog = screen.getByRole("dialog");
    await user.type(within(dialog).getByRole("textbox", { name: /Nombre/ }), "Sucursal norte");
    await user.type(
      within(dialog).getByRole("textbox", { name: /Dirección/ }),
      "  Calle 10 # 5-20  ",
    );
    await user.type(
      within(dialog).getByRole("textbox", { name: /Teléfono/ }),
      " +57 604 444 5566 ",
    );
    await user.click(within(dialog).getByRole("button", { name: "Crear sede" }));

    await waitFor(() =>
      expect(createMutateAsync).toHaveBeenCalledWith({
        name: "Sucursal norte",
        type: "STORE",
        address: "Calle 10 # 5-20",
        phone: "+57 604 444 5566",
      }),
    );
  });

  it("prefills the stored contact details and shows them in the list", async () => {
    state.sites = [
      {
        ...principal,
        address: "Calle 10 # 5-20",
        phone: "+57 604 444 5566",
      },
    ];
    const user = userEvent.setup();
    render(<LocationsPage />);

    expect(screen.getByText("Calle 10 # 5-20")).toBeInTheDocument();
    expect(screen.getByText("+57 604 444 5566")).toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: "Editar sede Sede centro" }),
    );
    const dialog = screen.getByRole("dialog");
    expect(
      within(dialog).getByRole("textbox", { name: /Dirección/ }),
    ).toHaveValue("Calle 10 # 5-20");
    expect(
      within(dialog).getByRole("textbox", { name: /Teléfono/ }),
    ).toHaveValue("+57 604 444 5566");

    // Clearing the phone sends a blank value, which the API stores as null.
    await user.clear(within(dialog).getByRole("textbox", { name: /Teléfono/ }));
    await user.click(within(dialog).getByRole("button", { name: "Guardar" }));

    await waitFor(() =>
      expect(updateMutateAsync).toHaveBeenCalledWith({
        id: principal.id,
        data: { name: "Sede centro", address: "Calle 10 # 5-20", phone: "" },
      }),
    );
  });

  it("badges a site paused by the plan and leaves active sites unbadged (S11)", () => {
    state.sites = [
      { ...principal, active: true },
      { ...warehouse, active: false, deactivatedByPlan: true },
    ];
    render(<LocationsPage />);

    expect(screen.getAllByText("Pausada por el plan")).toHaveLength(1);
  });

  it("offers no new site beyond the plan limit and shows the limit (S9)", () => {
    state.sites = [
      { ...principal, active: true },
      { ...warehouse, active: true },
    ];
    state.planLimits = {
      organizationId: "org-1",
      limits: [
        {
          type: "locations",
          current: 2,
          limit: 2,
          exceeded: true,
          warningAt: 2,
          mustChoose: false,
        },
      ],
    };
    render(<LocationsPage />);

    expect(
      screen.queryByRole("button", { name: /Nueva sede/ }),
    ).toBeNull();
    expect(screen.getByText("Máximo de sedes: 2")).toBeInTheDocument();
  });

  it("asks the admin to choose sites to keep while over the limit (S12)", async () => {
    const norte: LocationSite = {
      id: "site-c",
      name: "Sucursal norte",
      type: "STORE",
      isDefault: false,
      active: true,
    };
    state.sites = [
      { ...principal, active: true },
      norte,
      { ...warehouse, active: true },
    ];
    state.planLimits = {
      organizationId: "org-1",
      limits: [
        {
          type: "locations",
          current: 3,
          limit: 2,
          exceeded: true,
          warningAt: 2,
          mustChoose: true,
        },
      ],
    };
    const user = userEvent.setup();
    render(<LocationsPage />);

    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent(/supera el máximo de sedes de tu plan/i);
    expect(dialog).toHaveTextContent(/solo opera la sede principal/i);
    expect(dialog).toHaveTextContent(/quedarán pausadas por el plan/i);
    expect(dialog).toHaveTextContent("Solo se puede elegir una vez.");

    const principalBox = within(dialog).getByRole("checkbox", {
      name: /Sede centro/,
    });
    const norteBox = within(dialog).getByRole("checkbox", {
      name: /Sucursal norte/,
    });
    const warehouseBox = within(dialog).getByRole("checkbox", {
      name: /Bodega norte/,
    });
    expect(principalBox).toBeChecked();
    expect(norteBox).not.toBeChecked();

    await user.click(norteBox);
    // At the keep limit (2), a third site cannot be added.
    expect(warehouseBox).toBeDisabled();
    expect(warehouseBox).not.toBeChecked();

    await user.click(
      within(dialog).getByRole("button", { name: "Confirmar elección" }),
    );

    await waitFor(() =>
      expect(chooseMutateAsync).toHaveBeenCalledTimes(1),
    );
    expect(chooseMutateAsync).toHaveBeenCalledWith([
      principal.id,
      norte.id,
    ]);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("requires at least one sucursal among the sites to keep (S12)", async () => {
    state.sites = [
      { ...principal, active: true },
      {
        id: "site-c",
        name: "Sucursal norte",
        type: "STORE",
        isDefault: false,
        active: true,
      },
      { ...warehouse, active: true },
    ];
    state.planLimits = {
      organizationId: "org-1",
      limits: [
        {
          type: "locations",
          current: 3,
          limit: 2,
          exceeded: true,
          warningAt: 2,
          mustChoose: true,
        },
      ],
    };
    const user = userEvent.setup();
    render(<LocationsPage />);

    const dialog = screen.getByRole("dialog");
    await user.click(
      within(dialog).getByRole("checkbox", { name: /Sede centro/ }),
    );
    await user.click(
      within(dialog).getByRole("checkbox", { name: /Bodega norte/ }),
    );

    expect(
      within(dialog).getByRole("button", { name: "Confirmar elección" }),
    ).toBeDisabled();
    expect(chooseMutateAsync).not.toHaveBeenCalled();
  });

  it("can be cancelled and reopened from the page while mustChoose stands", async () => {
    state.sites = [
      { ...principal, active: true },
      { ...warehouse, active: true },
      {
        id: "site-c",
        name: "Sucursal norte",
        type: "STORE",
        isDefault: false,
        active: true,
      },
    ];
    state.planLimits = {
      organizationId: "org-1",
      limits: [
        {
          type: "locations",
          current: 3,
          limit: 2,
          exceeded: true,
          warningAt: 2,
          mustChoose: true,
        },
      ],
    };
    const user = userEvent.setup();
    render(<LocationsPage />);

    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Cancelar",
      }),
    );
    expect(screen.queryByRole("dialog")).toBeNull();

    await user.click(
      screen.getByRole("button", { name: "Elegir sedes a conservar" }),
    );
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(chooseMutateAsync).not.toHaveBeenCalled();
  });

  it("preselects the principal site when the sites arrive after the dialog mounted (B6)", () => {
    state.sites = [];
    state.planLimits = {
      organizationId: "org-1",
      limits: [
        {
          type: "locations",
          current: 3,
          limit: 2,
          exceeded: true,
          warningAt: 2,
          mustChoose: true,
        },
      ],
    };
    const { rerender } = render(<LocationsPage />);
    const dialog = screen.getByRole("dialog");
    expect(
      within(dialog).getByRole("button", { name: "Confirmar elección" }),
    ).toBeDisabled();

    state.sites = [
      { ...principal, active: true },
      { ...warehouse, active: true },
    ];
    rerender(<LocationsPage />);

    const arrived = screen.getByRole("dialog");
    expect(
      within(arrived).getByRole("checkbox", { name: /Sede centro/ }),
    ).toBeChecked();
    expect(
      within(arrived).getByRole("button", { name: "Confirmar elección" }),
    ).not.toBeDisabled();
  });

  it("keeps the choice dialog open with an error when the choice is rejected (B6)", async () => {
    state.sites = [
      { ...principal, active: true },
      { ...warehouse, active: true },
      {
        id: "site-c",
        name: "Sucursal norte",
        type: "STORE",
        isDefault: false,
        active: true,
      },
    ];
    state.planLimits = {
      organizationId: "org-1",
      limits: [
        {
          type: "locations",
          current: 3,
          limit: 2,
          exceeded: true,
          warningAt: 2,
          mustChoose: true,
        },
      ],
    };
    chooseMutateAsync.mockRejectedValueOnce(new Error("Network Error"));
    const user = userEvent.setup();
    render(<LocationsPage />);

    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Confirmar elección",
      }),
    );

    await waitFor(() => expect(toastError).toHaveBeenCalled());
    expect(toastError).toHaveBeenCalledWith(
      "No se pudo guardar la elección",
      expect.anything(),
    );
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("disables Cancelar while the choice request is in flight (B6)", () => {
    state.sites = [
      { ...principal, active: true },
      { ...warehouse, active: true },
    ];
    state.planLimits = {
      organizationId: "org-1",
      limits: [
        {
          type: "locations",
          current: 3,
          limit: 2,
          exceeded: true,
          warningAt: 2,
          mustChoose: true,
        },
      ],
    };
    state.choosePending = true;
    render(<LocationsPage />);

    expect(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Cancelar",
      }),
    ).toBeDisabled();
  });

  it("shows choice dialog names whole and types in neutral badges (S31, S35)", () => {
    state.sites = [
      { ...principal, active: true },
      { ...warehouse, active: true },
    ];
    state.planLimits = {
      organizationId: "org-1",
      limits: [
        {
          type: "locations",
          current: 2,
          limit: 1,
          exceeded: true,
          warningAt: 1,
          mustChoose: true,
        },
      ],
    };
    render(<LocationsPage />);

    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByText("Bodega norte")).not.toHaveClass("truncate");
    expect(dialog.getByText("Bodega norte")).toHaveClass("break-words");
    expect(dialog.getByText("Bodega")).not.toHaveClass("text-info-text");
  });

  it("offers a retry when the plan limits cannot be verified (B6)", async () => {
    state.sites = [{ ...principal, active: true }];
    state.planLimitsError = true;
    const user = userEvent.setup();
    render(<LocationsPage />);

    expect(screen.getByRole("alert")).toHaveTextContent(
      "No se pudo verificar el límite de sedes de tu plan.",
    );
    await user.click(screen.getByRole("button", { name: "Reintentar" }));
    expect(planLimitsRefetch).toHaveBeenCalledOnce();
  });
});

describe("per-site cash registers (S13)", () => {
  const register = (overrides: Partial<CashRegister> = {}): CashRegister => ({
    id: "cr-1",
    name: "Caja principal",
    organizationId: "org-1",
    locationId: principal.id,
    isDefault: true,
    active: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  });

  it("lists each site's registers on its card, with the principal and inactive marks", () => {
    const branch = {
      ...principal,
      id: "site-branch",
      name: "Sucursal norte",
      isDefault: false,
    };
    state.sites = [principal, branch];
    registerState.registers = [
      register(),
      register({
        id: "cr-2",
        name: "Caja norte",
        locationId: branch.id,
        isDefault: false,
        active: false,
      }),
    ];
    render(<LocationsPage />);

    expect(screen.getByText("Caja principal")).toBeInTheDocument();
    expect(screen.getByText("Caja norte")).toBeInTheDocument();
    expect(screen.getByText("Inactiva")).toBeInTheDocument();
    // The branch register carries its own toggle, back to active.
    fireEvent.click(
      screen.getByRole("button", { name: "Acciones de caja Caja norte" }),
    );
    expect(screen.getByRole("menuitem", { name: "Activar" })).toBeInTheDocument();
  });

  it("does not claim a site has no registers while they load (S35)", () => {
    state.sites = [principal];
    registerState.status = "pending";
    render(<LocationsPage />);

    expect(screen.queryByText("Sin cajas en esta sede.")).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("Cargando cajas…");
  });

  it("offers a retry instead of an empty list when the registers fail (S31, S35)", async () => {
    state.sites = [principal];
    registerState.status = "failed";
    const user = userEvent.setup();
    render(<LocationsPage />);

    expect(screen.queryByText("Sin cajas en esta sede.")).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "No se pudieron cargar las cajas.",
    );
    await user.click(screen.getByRole("button", { name: "Reintentar" }));
    expect(registerState.refetch).toHaveBeenCalledOnce();
  });

  it("creates a register at the site whose card asked for it", async () => {
    state.sites = [principal];
    const user = userEvent.setup();
    render(<LocationsPage />);

    await user.click(screen.getByRole("button", { name: /Nueva caja/ }));
    const dialog = screen.getByRole("dialog");
    await user.type(
      within(dialog).getByRole("textbox", { name: /Nombre/ }),
      "Caja lateral",
    );
    await user.click(within(dialog).getByRole("button", { name: "Crear caja" }));

    await waitFor(() =>
      expect(registerState.createMutateAsync).toHaveBeenCalledWith({
        name: "Caja lateral",
        locationId: principal.id,
      }),
    );
    expect(toastSuccess).toHaveBeenCalledWith("Caja creada", {
      description: "Caja lateral",
    });
  });

  it("makes a register the site default and toggles activation from the card", async () => {
    state.sites = [principal];
    registerState.registers = [
      register({
        id: "cr-9",
        name: "Caja secundaria",
        isDefault: false,
      }),
    ];
    const user = userEvent.setup();
    render(<LocationsPage />);

    await chooseRegisterAction(user, "Caja secundaria", "Hacer principal");
    await waitFor(() =>
      expect(registerState.updateMutateAsync).toHaveBeenCalledWith({
        id: "cr-9",
        data: { isDefault: true },
      }),
    );

    await chooseRegisterAction(user, "Caja secundaria", "Desactivar");
    await waitFor(() =>
      expect(registerState.updateMutateAsync).toHaveBeenCalledWith({
        id: "cr-9",
        data: { active: false },
      }),
    );
  });

  it("renames a register from its card", async () => {
    state.sites = [principal];
    registerState.registers = [register()];
    const user = userEvent.setup();
    render(<LocationsPage />);

    await chooseRegisterAction(user, "Caja principal", "Renombrar");
    const dialog = screen.getByRole("dialog");
    const nameField = within(dialog).getByRole("textbox", { name: /Nombre/ });
    await user.clear(nameField);
    await user.type(nameField, "Caja mostrador");
    await user.click(within(dialog).getByRole("button", { name: "Guardar" }));

    await waitFor(() =>
      expect(registerState.updateMutateAsync).toHaveBeenCalledWith({
        id: "cr-1",
        data: { name: "Caja mostrador" },
      }),
    );
  });
});

describe("sites as cards or list (S44)", () => {
  const till: CashRegister = {
    id: "cr-1",
    name: "Caja principal",
    organizationId: "org-1",
    locationId: principal.id,
    isDefault: true,
    active: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  const stored = "meperpos:view-mode:locations";
  const inList = () => window.localStorage.setItem(stored, "table");

  beforeEach(() => {
    state.sites = [
      { ...principal, address: "Calle 10 # 5-20", phone: "+57 604 444 5566" },
      warehouse,
    ];
    registerState.registers = [till];
  });

  it("switches between cards and list on the counting strip and remembers it", async () => {
    const user = userEvent.setup();
    const first = render(<LocationsPage />);

    const toggle = screen.getByRole("group", { name: "Cambiar vista" });
    expect(toggle.parentElement).toHaveTextContent("1sucursal");
    expect(screen.queryByRole("table")).toBeNull();

    await user.click(screen.getByRole("button", { name: "Vista en lista" }));
    expect(screen.getByRole("table")).toBeInTheDocument();
    expect(window.localStorage.getItem(stored)).toBe("table");

    first.unmount();
    render(<LocationsPage />);
    expect(screen.getByRole("table")).toBeInTheDocument();
  });

  it("lists site, type, address, phone and registers, folding below the desktop width", () => {
    inList();
    render(<LocationsPage />);

    const headers = screen.getAllByRole("columnheader");
    expect(headers.map((header) => header.textContent)).toEqual([
      "Sede",
      "Tipo",
      "Dirección",
      "Teléfono",
      "Cajas",
    ]);
    for (const header of headers.slice(1, 4)) {
      expect(header).toHaveClass("hidden", "xl:table-cell");
    }

    const [, store, depot] = screen.getAllByRole("row");
    // The site's mark and its register's.
    expect(within(store).getAllByText("Principal")).toHaveLength(2);
    // Once in its column and once folded under the name.
    expect(within(store).getAllByText("Calle 10 # 5-20")).toHaveLength(2);
    expect(within(store).getAllByText("+57 604 444 5566")).toHaveLength(2);
    expect(within(store).getByText("Caja principal")).toBeInTheDocument();
    expect(
      within(store).getByRole("button", { name: "Acciones de caja Caja principal" }),
    ).toBeInTheDocument();
    expect(
      within(store).getByRole("button", { name: /Nueva caja/ }),
    ).toBeInTheDocument();
    expect(within(depot).getByText("—")).toHaveAttribute("aria-hidden", "true");
    expect(within(depot).getByText("Las bodegas no manejan cajas")).toHaveClass("sr-only");
    expect(within(depot).queryByRole("button", { name: /Nueva caja/ })).toBeNull();
  });

  it("opens the site from the whole card, with no Editar button, by keyboard", async () => {
    const user = userEvent.setup();
    render(<LocationsPage />);

    expect(screen.queryByText("Editar")).toBeNull();
    const target = screen.getByRole("button", { name: "Editar sede Sede centro" });
    expect(target).toHaveClass("absolute", "inset-0", "focus-visible:ring-2");
    expect(target.parentElement).toHaveClass("relative");
    expect(target.querySelector("button")).toBeNull();
    // Register controls sit above the stretched target.
    for (const name of ["Acciones de caja Caja principal", /Nueva caja/]) {
      expect(screen.getByRole("button", { name }).closest(".z-10")).not.toBeNull();
    }

    target.focus();
    await user.keyboard("{Enter}");
    expect(
      screen.getByRole("dialog", { name: /Editar sede/ }),
    ).toBeInTheDocument();
  });

  it("opens the site from its row, by click or keyboard", async () => {
    inList();
    const user = userEvent.setup();
    render(<LocationsPage />);

    await user.click(screen.getByRole("cell", { name: /^Sucursal$/ }));
    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "Cancelar" }),
    );

    screen.getByRole("button", { name: "Editar sede Sede centro" }).focus();
    await user.keyboard("{Enter}");
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
  });

  it.each(["cards", "list"])(
    "never opens the site from a register control (%s)",
    async (view) => {
      if (view === "list") inList();
      const user = userEvent.setup();
      render(<LocationsPage />);
      const siteDialog = () =>
        screen.queryByRole("dialog", { name: /Editar sede/ });
      const closeDialog = () =>
        user.click(
          within(screen.getByRole("dialog")).getByRole("button", { name: "Cancelar" }),
        );

      await chooseRegisterAction(user, "Caja principal", "Desactivar");
      expect(siteDialog()).toBeNull();
      expect(registerState.updateMutateAsync).toHaveBeenCalledWith({
        id: "cr-1",
        data: { active: false },
      });

      await chooseRegisterAction(user, "Caja principal", "Renombrar");
      await user.click(
        within(screen.getByRole("dialog")).getByRole("textbox", { name: /Nombre/ }),
      );
      expect(siteDialog()).toBeNull();
      await closeDialog();
      expect(siteDialog()).toBeNull();

      await user.click(screen.getByRole("button", { name: /Nueva caja/ }));
      await closeDialog();
      expect(screen.queryByRole("dialog")).toBeNull();
    },
  );

  it("keeps a card as tall as its content", () => {
    render(<LocationsPage />);

    const card = screen.getByRole("button", { name: "Editar sede Bodega norte" })
      .parentElement as HTMLElement;
    expect(card.parentElement).toHaveClass("items-start");
  });
});
