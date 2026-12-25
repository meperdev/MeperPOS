import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

// Before any import: lib/utils builds its date formatters when it loads, and a
// calendar day read a day early cannot be seen in UTC.
vi.hoisted(() => {
  process.env.TZ = "America/Bogota";
});

const { statusMock, limitsMock, paymentsMock, registerMutateMock, toastErrorMock } = vi.hoisted(() => ({
  statusMock: vi.fn(),
  limitsMock: vi.fn(),
  paymentsMock: vi.fn(),
  registerMutateMock: vi.fn(),
  toastErrorMock: vi.fn(),
}));

const statusRefetchMock = vi.fn();
const limitsRefetchMock = vi.fn();
const paymentsRefetchMock = vi.fn();

vi.mock("@/hooks/useBilling", () => ({
  useBillingStatus: () => statusMock(),
  useBillingPayments: () => paymentsMock(),
  useRegisterPayment: () => ({
    mutateAsync: registerMutateMock,
    isPending: false,
  }),
}));

vi.mock("@/hooks/usePlanLimits", () => ({
  usePlanLimits: () => limitsMock(),
}));

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({
    user: {
      id: "u_1",
      name: "Admin",
      email: "admin@meper.app",
      role: "SUPER_ADMIN",
      active: true,
    },
  }),
}));

vi.mock("@/contexts/ToastContext", () => ({
  useToast: () => ({
    success: vi.fn(),
    error: toastErrorMock,
    info: vi.fn(),
  }),
}));

import BillingSettingsPage from "./page";

const statusData = {
  id: "org_1",
  plan: "PRO" as const,
  status: "ACTIVE" as const,
  trialEndsAt: null,
  paidUntil: null,
  planPrice: null as number | null,
  billingStatus: "PAID" as const,
};

const limitsData = {
  organizationId: "org_1",
  limits: [
    { type: "users" as const, current: 2, limit: 5, exceeded: false, warningAt: 4 },
    { type: "products" as const, current: 3, limit: 10, exceeded: false, warningAt: 8 },
    { type: "customers" as const, current: 123, limit: -1, exceeded: false, warningAt: 0 },
    { type: "locations" as const, current: 1, limit: 3, exceeded: false, warningAt: 2 },
  ],
};

const paymentsData = [
  {
    id: "pay_1",
    organizationId: "org_1",
    amount: 1500000,
    method: "CASH" as const,
    date: "2026-01-15",
    status: "PAID" as const,
    createdAt: "2026-01-15T00:00:00.000Z",
    updatedAt: "2026-01-15T00:00:00.000Z",
  },
];

type QueryState = {
  data?: unknown;
  isLoading?: boolean;
  isError?: boolean;
  error?: Error | null;
};

const okState = (data: unknown): QueryState => ({
  data,
  isLoading: false,
  isError: false,
  error: null,
});

const failedState = (): QueryState => ({
  data: undefined,
  isLoading: false,
  isError: true,
  error: new Error("Network error"),
});

function mockQueries(
  status: QueryState = okState(statusData),
  limits: QueryState = okState(limitsData),
  payments: QueryState = okState(paymentsData),
) {
  registerMutateMock.mockReset();
  toastErrorMock.mockReset();
  statusRefetchMock.mockReset();
  limitsRefetchMock.mockReset();
  paymentsRefetchMock.mockReset();
  statusMock.mockReturnValue({ ...status, refetch: statusRefetchMock });
  limitsMock.mockReturnValue({ ...limits, refetch: limitsRefetchMock });
  paymentsMock.mockReturnValue({ ...payments, refetch: paymentsRefetchMock });
}

describe("Billing settings page", () => {
  afterEach(() => {
    cleanup();
  });

  it("is its own page with one title, and keeps it while failing (S45)", () => {
    mockQueries();
    render(<BillingSettingsPage />);
    expect(
      screen.getByRole("heading", { level: 1, name: "Suscripción" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("heading", { level: 2 })).toBeNull();
    cleanup();

    mockQueries(failedState());
    render(<BillingSettingsPage />);
    expect(
      screen.getByRole("heading", { level: 1, name: "Suscripción" }),
    ).toBeInTheDocument();
  });

  it("shows a full-page error when billing status fails, hiding plan/status defaults and the register form (S5)", async () => {
    mockQueries(failedState(), okState(limitsData), okState([]));
    render(<BillingSettingsPage />);

    expect(
      screen.getByText("No se pudo cargar la información de facturación."),
    ).toBeInTheDocument();
    expect(screen.queryByText("Básico")).toBeNull();
    expect(screen.queryByText("Activo")).toBeNull();
    expect(screen.queryByRole("button", { name: "Registrar pago" })).toBeNull();
    expect(screen.queryByText("No hay pagos registrados.")).toBeNull();

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Reintentar" }));

    expect(statusRefetchMock).toHaveBeenCalled();
  });

  it("renders the authoritative plan and status returned by billing status (S6)", () => {
    mockQueries();
    render(<BillingSettingsPage />);

    expect(screen.getByText("Profesional")).toBeInTheDocument();
    expect(screen.getByText("Activo")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Registrar pago" }),
    ).toBeInTheDocument();
  });

  it("shows the sites usage bar and Ilimitado for an unlimited limit (S9)", () => {
    mockQueries();
    render(<BillingSettingsPage />);

    expect(screen.getByText("Sedes")).toBeInTheDocument();
    expect(screen.getByText("1 / 3")).toBeInTheDocument();
    expect(screen.getByText("Clientes")).toBeInTheDocument();
    expect(screen.getByText("Ilimitado")).toBeInTheDocument();
  });

  it("shows a limits error card when only plan-limits fail while plan and payments still render (S9)", async () => {
    mockQueries(okState(statusData), failedState(), okState(paymentsData));
    render(<BillingSettingsPage />);

    expect(
      screen.getByText("No se pudo cargar los límites del plan."),
    ).toBeInTheDocument();
    expect(screen.getByText("Uso y límites")).toBeInTheDocument();
    expect(screen.getByText("Profesional")).toBeInTheDocument();
    expect(screen.getByText("Pagado")).toBeInTheDocument();
    expect(screen.queryByText("Usuarios")).toBeNull();

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Reintentar" }));

    expect(limitsRefetchMock).toHaveBeenCalled();
  });

  it("shows a payments error card when only payments fail while plan and limits still render (S10)", async () => {
    mockQueries(okState(statusData), okState(limitsData), failedState());
    render(<BillingSettingsPage />);

    expect(
      screen.getByText("No se pudo cargar el historial de pagos."),
    ).toBeInTheDocument();
    expect(screen.getByText("Profesional")).toBeInTheDocument();
    expect(screen.getByText("Usuarios")).toBeInTheDocument();
    expect(screen.getByText("Productos")).toBeInTheDocument();
    expect(screen.queryByText("No hay pagos registrados.")).toBeNull();

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Reintentar" }));

    expect(paymentsRefetchMock).toHaveBeenCalled();
  });

  it("never shows the empty-history message when the payments query failed (S7)", async () => {
    mockQueries(okState(statusData), okState(limitsData), failedState());
    render(<BillingSettingsPage />);

    expect(
      screen.getByText("No se pudo cargar el historial de pagos."),
    ).toBeInTheDocument();
    expect(screen.queryByText("No hay pagos registrados.")).toBeNull();

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Reintentar" }));

    expect(paymentsRefetchMock).toHaveBeenCalled();
  });

  it("keeps the empty-history message only when payments succeed with zero payments (S8)", () => {
    mockQueries(okState(statusData), okState(limitsData), okState([]));
    render(<BillingSettingsPage />);

    expect(screen.getByText("No hay pagos registrados.")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("recovers to the full page when a retried billing-status query succeeds", () => {
    mockQueries(failedState(), okState(limitsData), okState([]));
    const { rerender } = render(<BillingSettingsPage />);

    expect(
      screen.getByText("No se pudo cargar la información de facturación."),
    ).toBeInTheDocument();

    mockQueries(okState(statusData), okState(limitsData), okState([]));
    rerender(<BillingSettingsPage />);

    expect(
      screen.queryByText("No se pudo cargar la información de facturación."),
    ).toBeNull();
    expect(screen.getByText("Profesional")).toBeInTheDocument();
    expect(screen.getByText("Activo")).toBeInTheDocument();
  });

  it("shows the downgrade banner only for BASIC with a real flag set (S5)", () => {
    mockQueries(
      okState({
        ...statusData,
        plan: "BASIC" as const,
        settings: {
          downgradeFlags: {
            usersOverLimit: true,
            cashRegistersDisabled: ["cr-2", "cr-3"],
          },
        },
      }),
      okState(limitsData),
      okState(paymentsData),
    );
    render(<BillingSettingsPage />);

    expect(screen.getByText("Ajuste de plan requerido")).toBeInTheDocument();
    expect(screen.getByText(/2 caja\(s\) excedentes deshabilitadas/)).toBeInTheDocument();
  });

  it("hides the downgrade banner on PRO even when flags persist (S5)", () => {
    mockQueries(
      okState({
        ...statusData,
        settings: {
          downgradeFlags: { cashRegistersDisabled: ["cr-2"] },
        },
      }),
      okState(limitsData),
      okState(paymentsData),
    );
    render(<BillingSettingsPage />);

    expect(screen.queryByText("Ajuste de plan requerido")).toBeNull();
  });

  it("hides the downgrade banner on BASIC when no flag is actually set (S5)", () => {
    mockQueries(
      okState({
        ...statusData,
        plan: "BASIC" as const,
        settings: {
          downgradeFlags: {
            usersOverLimit: false,
            productsOverLimit: false,
            customersOverLimit: false,
            cashRegistersDisabled: [],
          },
        },
      }),
      okState(limitsData),
      okState(paymentsData),
    );
    render(<BillingSettingsPage />);

    expect(screen.queryByText("Ajuste de plan requerido")).toBeNull();
  });

  it("shows the plan price as pending while it is null (S3)", () => {
    mockQueries();
    render(<BillingSettingsPage />);

    expect(screen.getByText("Por definir")).toBeInTheDocument();
  });

  it("shows the plan price when the backend exposes one (S3)", () => {
    mockQueries(
      okState({ ...statusData, planPrice: 150000 }),
      okState(limitsData),
      okState(paymentsData),
    );
    render(<BillingSettingsPage />);

    expect(screen.getByText(/150\.000/)).toBeInTheDocument();
    expect(screen.queryByText("Por definir")).toBeNull();
  });

  it("pre-fills the covered period from paidUntil and reuses the idempotency key on retry (S3/S-04)", async () => {
    mockQueries(
      okState({
        ...statusData,
        paidUntil: "2099-03-15T00:00:00.000Z",
      }),
      okState(limitsData),
      okState([]),
    );
    registerMutateMock
      .mockRejectedValueOnce(new Error("network"))
      .mockResolvedValueOnce({ id: "pay_1" });
    render(<BillingSettingsPage />);

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Registrar pago" }));

    expect(screen.getByLabelText(/Inicio del periodo/, { selector: "input" })).toHaveValue("2099-03-15");
    expect(screen.getByLabelText(/Fin del periodo/, { selector: "input" })).toHaveValue("2099-04-15");

    await user.type(screen.getByLabelText(/Monto/, { selector: "input" }), "150000");
    await user.click(screen.getByRole("button", { name: "Guardar pago" }));
    await user.click(screen.getByRole("button", { name: "Guardar pago" }));

    expect(registerMutateMock).toHaveBeenCalledTimes(2);
    const firstPayload = registerMutateMock.mock.calls[0][0];
    const secondPayload = registerMutateMock.mock.calls[1][0];
    expect(firstPayload.periodStart).toBe("2099-03-15");
    expect(firstPayload.periodEnd).toBe("2099-04-15");
    expect(firstPayload.idempotencyKey).toBeTruthy();
    expect(secondPayload.idempotencyKey).toBe(firstPayload.idempotencyKey);
  });

  it("uses a new idempotency key when the payment is edited after a failure (S-04)", async () => {
    mockQueries(
      okState({ ...statusData, paidUntil: "2099-03-15T00:00:00.000Z" }),
      okState(limitsData),
      okState([]),
    );
    registerMutateMock
      .mockRejectedValueOnce(new Error("network"))
      .mockResolvedValueOnce({ id: "pay_2" });
    render(<BillingSettingsPage />);

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Registrar pago" }));
    const amountInput = screen.getByLabelText(/Monto/, { selector: "input" });
    await user.type(amountInput, "150000");
    await user.click(screen.getByRole("button", { name: "Guardar pago" }));
    await user.clear(amountInput);
    await user.type(amountInput, "160000");
    await user.click(screen.getByRole("button", { name: "Guardar pago" }));

    expect(registerMutateMock).toHaveBeenCalledTimes(2);
    const firstPayload = registerMutateMock.mock.calls[0][0];
    const secondPayload = registerMutateMock.mock.calls[1][0];
    expect(secondPayload.amount).toBe(160000);
    expect(secondPayload.idempotencyKey).toBeTruthy();
    expect(secondPayload.idempotencyKey).not.toBe(firstPayload.idempotencyKey);
  });

  it("blocks a zero amount in the web form without calling the API (S-02)", async () => {
    mockQueries(
      okState(statusData),
      okState(limitsData),
      okState([]),
    );
    registerMutateMock.mockResolvedValue({ id: "pay_1" });
    render(<BillingSettingsPage />);

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Registrar pago" }));
    await user.type(screen.getByLabelText(/Monto/, { selector: "input" }), "0");
    await user.click(screen.getByRole("button", { name: "Guardar pago" }));

    expect(registerMutateMock).not.toHaveBeenCalled();
  });

  it("shows the calendar day of a payment, not the day before (S26)", () => {
    mockQueries(
      okState(statusData),
      okState(limitsData),
      okState([{ ...paymentsData[0], date: "2026-01-15T00:00:00.000Z" }]),
    );
    render(<BillingSettingsPage />);

    expect(screen.getByText("15 ene 2026")).toBeInTheDocument();
    expect(screen.queryByText("14 ene 2026")).toBeNull();
  });

  it("dates a payment with the day in Bogotá at 8 p.m., before and after saving (S36)", async () => {
    // 8 p.m. of 23 December in Bogotá is already the 24th in UTC.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-24T01:00:00.000Z"));
    try {
      mockQueries(okState(statusData), okState(limitsData), okState([]));
      registerMutateMock.mockResolvedValue({ id: "pay_1" });
      render(<BillingSettingsPage />);

      const field = (label: RegExp) =>
        screen.getByLabelText(label, { selector: "input" });
      const user = userEvent.setup();
      await user.click(screen.getByRole("button", { name: "Registrar pago" }));

      expect(field(/^Fecha/)).toHaveValue("2026-12-23");
      expect(field(/Inicio del periodo/)).toHaveValue("2026-12-23");
      expect(field(/Fin del periodo/)).toHaveValue("2027-01-23");

      await user.type(field(/Monto/), "80000");
      await user.click(screen.getByRole("button", { name: "Guardar pago" }));

      expect(registerMutateMock.mock.calls[0][0]).toMatchObject({
        amount: 80000,
        method: "CASH",
        date: "2026-12-23",
        status: "PAID",
        periodStart: "2026-12-23",
        periodEnd: "2027-01-23",
      });

      await user.click(screen.getByRole("button", { name: "Registrar pago" }));
      expect(field(/^Fecha/)).toHaveValue("2026-12-23");
    } finally {
      vi.useRealTimers();
    }
  });

  it("lists payments as divided rows without boxed icon tiles (S31)", () => {
    mockQueries();
    render(<BillingSettingsPage />);

    const row = screen.getByText("Pagado").closest("li")!;
    expect(row).not.toBeNull();
    expect(row.querySelector("svg")).toBeNull();
    expect(row.className).not.toContain("bg-muted");
    expect(row.parentElement!.className).toContain("divide-y");
  });

  it("does not blank the page when plan limits with data are refetching (S31)", () => {
    mockQueries(okState(statusData), {
      ...okState(limitsData),
      isLoading: true,
    });
    render(<BillingSettingsPage />);

    expect(screen.getByText("Profesional")).toBeInTheDocument();
    expect(screen.getByText("1 / 3")).toBeInTheDocument();
  });

  it("keeps the open payment form while failed plan limits are asked again (S31)", async () => {
    mockQueries(okState(statusData), failedState(), okState([]));
    const { rerender } = render(<BillingSettingsPage />);

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Registrar pago" }));
    await user.type(screen.getByLabelText(/Monto/, { selector: "input" }), "80000");

    // React Query goes back to loading when a query without data is refetched.
    mockQueries(
      okState(statusData),
      { data: undefined, isLoading: true, isError: false },
      okState([]),
    );
    rerender(<BillingSettingsPage />);

    expect(screen.getByLabelText(/Monto/, { selector: "input" })).toHaveValue(80000);
    expect(screen.getByText("Cargando límites…")).toBeInTheDocument();
  });
});
