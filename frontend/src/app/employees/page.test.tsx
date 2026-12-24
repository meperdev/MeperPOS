import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import EmployeesPage from "./page";
import { formatCalendarDay } from "@/lib/utils";

/** A day stored as midnight UTC only reads wrong west of Greenwich, so the whole suite runs there. */
process.env.TZ = "America/Bogota";

/** The kit Select labels its visible trigger; the hidden native select keeps the value semantics. */
function nativeSelectFor(scope: HTMLElement, label: string): HTMLSelectElement {
  const trigger = within(scope).getByRole("button", { name: label });
  const select = trigger.parentElement?.querySelector("select");
  if (!select) throw new Error(`No native select behind "${label}"`);
  return select;
}

const state = vi.hoisted(() => ({ role: "ADMIN", list: { data: [] as object[], isLoading: false, isError: false, refetch: vi.fn() }, create: vi.fn(), update: vi.fn(), toastError: vi.fn(), active: vi.fn(), shiftCreate: vi.fn(), shifts: { data: [] as { id: string; date: string; kind: string; amount: string; observation: string | null }[], isLoading: false, isError: false, refetch: vi.fn() } }));
vi.mock("@/components/layout/DashboardLayout", () => ({ DashboardLayout: ({ children }: {children: React.ReactNode}) => <>{children}</> }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { role: state.role } }) }));
vi.mock("@/contexts/ToastContext", () => ({ useToast: () => ({ success: vi.fn(), error: state.toastError }) }));
vi.mock("@/hooks/useEmployees", () => ({
  useEmployees: () => state.list,
  useCreateEmployee: () => ({ mutateAsync: state.create }),
  useUpdateEmployee: () => ({ mutateAsync: state.update }),
  useSetEmployeeActive: () => ({ mutateAsync: state.active }),
}));
vi.mock("@/hooks/useEmployeeShifts", () => ({ useEmployeeShifts: () => state.shifts, useCreateEmployeeShift: () => ({ mutateAsync: state.shiftCreate }) }));
const employee = { id: "1", name: "Ana", identification: "123", phone: null, email: "ana@example.com", address: null, jobTitle: "Vendedora", startDate: "2024-01-03T00:00:00.000Z", remunerationModality: "BY_DAY", referenceAmount: "1000.00", active: true };
beforeEach(() => { vi.clearAllMocks(); state.role = "ADMIN"; state.list = { data: [], isLoading: false, isError: false, refetch: vi.fn() }; state.create.mockResolvedValue({}); state.update.mockResolvedValue({}); state.active.mockResolvedValue({}); state.shiftCreate.mockResolvedValue({}); state.shifts = { data: [], isLoading: false, isError: false, refetch: vi.fn() }; });
afterEach(cleanup);

async function openRowMenu(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(screen.getByRole("button", { name: `Acciones de ${name}` }));
}
it("shows loading, error and empty states", () => {
  state.list.isLoading = true; const view = render(<EmployeesPage />); expect(screen.getByText("Cargando empleados…")).toBeInTheDocument();
  state.list.isLoading = false; state.list.isError = true; state.list.data = undefined as unknown as object[]; view.rerender(<EmployeesPage />); expect(screen.getByRole("alert")).toHaveTextContent("No se pudieron cargar los empleados");
  state.list.isError = false; state.list.data = []; view.rerender(<EmployeesPage />); expect(screen.getByText("No hay empleados")).toBeInTheDocument();
});
it("creates and edits profiles, explicitly clearing nullable fields", async () => {
  const user = userEvent.setup(); state.list.data = [employee]; render(<EmployeesPage />);
  await user.click(screen.getByRole("button", { name: "Nuevo empleado" }));
  await user.type(screen.getByLabelText(/Nombre/), "Luis");
  await user.click(screen.getByRole("button", { name: "Guardar" }));
  await waitFor(() => expect(state.create).toHaveBeenCalledWith(expect.objectContaining({ name: "Luis", email: null, referenceAmount: null })));
  await user.click(screen.getByRole("button", { name: "Editar Ana" }));
  await user.clear(screen.getByLabelText("Correo electrónico"));
  await user.clear(screen.getByLabelText("Fecha de ingreso"));
  await user.click(screen.getByRole("button", { name: "Guardar" }));
  await waitFor(() => expect(state.update).toHaveBeenCalledWith(expect.objectContaining({ id: "1", data: expect.objectContaining({ email: null, startDate: null, referenceAmount: 1000 }) })));
});
it("makes the card's edit target a real button, apart from its shift and menu controls", () => {
  state.list.data = [employee]; render(<EmployeesPage />);
  const edit = screen.getByRole("button", { name: "Editar Ana" });
  expect(edit.tagName).toBe("BUTTON");
  expect(edit.parentElement!.getAttribute("role")).toBeNull();
  expect(edit.parentElement!.className).toContain("relative");
  expect(edit.className).toContain("absolute");
  expect(edit.className).toContain("inset-0");
  const shifts = screen.getByRole("button", { name: "Jornadas Ana" });
  expect(shifts.parentElement!.className).toContain("relative");
  expect(shifts.parentElement!.className).toContain("z-10");
});
it("gives the table row no tab stop and opens the edit form from its name button", async () => {
  window.localStorage.setItem("meperpos:view-mode:employees", "table");
  try {
    const user = userEvent.setup(); state.list.data = [employee]; render(<EmployeesPage />);
    // Table mode also keeps the mobile cards in the DOM, so scope to the table.
    const row = within(screen.getByRole("table")).getByRole("button", { name: "Editar Ana" }).closest("tr")!;
    expect(row).not.toHaveAttribute("tabindex");
    await user.click(within(row).getByRole("button", { name: "Editar Ana" }));
    expect(screen.getByLabelText("Correo electrónico")).toHaveValue("ana@example.com");
  } finally {
    window.localStorage.removeItem("meperpos:view-mode:employees");
  }
});
it("explains whitespace-only names and accepts a corrected name", async () => {
  const user = userEvent.setup(); render(<EmployeesPage />);
  await user.click(screen.getByRole("button", { name: "Nuevo empleado" }));
  const name = screen.getByLabelText(/Nombre/);
  await user.type(name, "   ");
  await user.click(screen.getByRole("button", { name: "Guardar" }));
  expect(screen.getByRole("alert")).toHaveTextContent("Ingresa un nombre válido");
  expect(name).toHaveAttribute("aria-invalid", "true");
  expect(name).toHaveAccessibleDescription("Ingresa un nombre válido");
  expect(state.create).not.toHaveBeenCalled();
  await user.clear(name); await user.type(name, "Ana");
  await user.click(screen.getByRole("button", { name: "Guardar" }));
  await waitFor(() => expect(state.create).toHaveBeenCalledWith(expect.objectContaining({ name: "Ana" })));
});
it("names the dialog, contains keyboard focus, and restores it after Escape", async () => {
  const user = userEvent.setup(); render(<EmployeesPage />);
  const opener = screen.getByRole("button", { name: "Nuevo empleado" });
  await user.click(opener);
  const dialog = screen.getByRole("dialog", { name: "Nuevo empleado" });
  expect(dialog).toHaveAttribute("aria-modal", "true");
  expect(screen.getByLabelText(/Nombre/)).toHaveFocus();
  await user.tab({ shift: true });
  expect(dialog).toContainElement(document.activeElement as HTMLElement);
  await user.tab();
  expect(dialog).toContainElement(document.activeElement as HTMLElement);
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(opener).toHaveFocus();
});
it("edits from the card itself: no Editar menu item and no separate row button", async () => {
  const user = userEvent.setup(); state.list.data = [employee]; render(<EmployeesPage />);
  expect(screen.getByRole("button", { name: "Editar Ana" }).tagName).toBe("BUTTON");
  await openRowMenu(user, "Ana");
  expect(screen.queryByRole("menuitem", { name: "Editar" })).not.toBeInTheDocument();
  expect(screen.getByRole("menuitem", { name: /Desactivar|Activar/ })).toBeInTheDocument();
});
it("returns escaped programmatic focus and restores the edit opener on close", async () => {
  const user = userEvent.setup(); state.list.data = [employee]; render(<EmployeesPage />);
  const opener = screen.getByRole("button", { name: "Editar Ana" });
  await user.click(opener);
  expect(screen.getByRole("dialog", { name: "Editar empleado" })).toBeInTheDocument();
  screen.getByRole("button", { name: "Nuevo empleado" }).focus();
  expect(screen.getByLabelText(/Nombre/)).toHaveFocus();
  await user.click(screen.getByRole("button", { name: "Cerrar" }));
  expect(opener).toHaveFocus();
});
it("keeps the dialog open while a save is pending", async () => {
  const user = userEvent.setup(); state.create.mockReturnValue(new Promise(() => {})); render(<EmployeesPage />);
  await user.click(screen.getByRole("button", { name: "Nuevo empleado" }));
  await user.type(screen.getByLabelText(/Nombre/), "Ana");
  await user.click(screen.getByRole("button", { name: "Guardar" }));
  await user.keyboard("{Escape}");
  expect(screen.getByRole("dialog", { name: "Nuevo empleado" })).toBeInTheDocument();
});
it("changes active state without deleting the employee", async () => {
  const user = userEvent.setup();
  state.list.data = [employee]; render(<EmployeesPage />);
  await openRowMenu(user, "Ana");
  await user.click(screen.getByRole("menuitem", { name: "Desactivar" }));
  const dialog = screen.getByRole("dialog", { name: "Desactivar empleado" });
  await user.click(within(dialog).getByRole("button", { name: "Desactivar" }));
  await waitFor(() => expect(state.active).toHaveBeenCalledWith({ id: "1", active: false }));
});
it("opens shift history for active and inactive employees without allowing inactive creation", async () => {
  const user = userEvent.setup(); state.list.data = [employee, { ...employee, id: "2", name: "Luis", active: false }];
  render(<EmployeesPage />);
  await user.click(screen.getByRole("button", { name: "Jornadas Luis" }));
  expect(screen.getByRole("dialog", { name: "Jornadas de Luis" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Registrar jornada" })).not.toBeInTheDocument();
});
it("lists shifts and creates a partial day with a date-only payload", async () => {
  const user = userEvent.setup(); state.list.data = [employee];
  state.shifts.data = [{ id: "s", date: "2025-01-02T00:00:00.000Z", kind: "FULL_DAY", amount: "100.00", observation: "Nota anterior" }];
  render(<EmployeesPage />); await user.click(screen.getByRole("button", { name: "Jornadas Ana" }));
  expect(screen.getByText(formatCalendarDay("2025-01-02T00:00:00.000Z"))).toBeInTheDocument();
  expect(screen.getAllByText("Día completo").length).toBeGreaterThan(0);
  expect(screen.getByText("Nota anterior")).toBeInTheDocument();
  await user.type(screen.getByLabelText(/Fecha/), "2025-01-03");
  await user.selectOptions(nativeSelectFor(document.body, "Tipo de jornada"), "PARTIAL_DAY");
  await user.type(screen.getByRole("textbox", { name: /Valor/ }), "10.25");
  await user.type(screen.getByLabelText("Observación (opcional)"), "Turno corto");
  await user.click(screen.getByRole("button", { name: "Registrar jornada" }));
  await waitFor(() => expect(state.shiftCreate).toHaveBeenCalledWith({ employeeId: "1", date: "2025-01-03", kind: "PARTIAL_DAY", amount: 10.25, observation: "Turno corto" }));
});
it("prevents changes to shift fields while a save is pending", async () => {
  const user = userEvent.setup(); state.list.data = [employee];
  state.shiftCreate.mockReturnValue(new Promise(() => {}));
  render(<EmployeesPage />);
  await user.click(screen.getByRole("button", { name: "Jornadas Ana" }));
  await user.type(screen.getByLabelText(/Fecha/), "2025-01-03");
  await user.type(screen.getByRole("textbox", { name: /Valor/ }), "10");
  await user.click(screen.getByRole("button", { name: "Registrar jornada" }));
  for (const label of [/Fecha/, "Tipo de jornada", "Observación (opcional)"]) {
    expect(screen.getByLabelText(label)).toBeDisabled();
  }
  expect(screen.getByRole("textbox", { name: /Valor/ })).toBeDisabled();
  screen.getByRole("button", { name: "Nuevo empleado" }).focus();
  const shiftDialog = screen.getByRole("dialog", { name: "Jornadas de Ana" });
  const focused = document.activeElement as HTMLElement;
  expect(shiftDialog === focused || shiftDialog.contains(focused)).toBe(true);
  await user.keyboard("{Escape}");
  expect(screen.getByRole("dialog", { name: "Jornadas de Ana" })).toBeInTheDocument();
});
it("retains shift values and permits retry after a failed save", async () => {
  const user = userEvent.setup(); state.list.data = [employee];
  state.shiftCreate.mockRejectedValueOnce(new Error("Network error")).mockResolvedValueOnce({});
  render(<EmployeesPage />);
  await user.click(screen.getByRole("button", { name: "Jornadas Ana" }));
  await user.type(screen.getByLabelText(/Fecha/), "2025-01-03");
  await user.type(screen.getByRole("textbox", { name: /Valor/ }), "10");
  await user.type(screen.getByLabelText("Observación (opcional)"), "Turno");
  await user.click(screen.getByRole("button", { name: "Registrar jornada" }));
  await waitFor(() => expect(screen.getByRole("textbox", { name: /Valor/ })).toBeEnabled());
  expect(screen.getByLabelText(/Fecha/)).toHaveValue("2025-01-03");
  expect(screen.getByRole("textbox", { name: /Valor/ })).toHaveValue("10");
  expect(screen.getByLabelText("Observación (opcional)")).toHaveValue("Turno");
  await user.click(screen.getByRole("button", { name: "Registrar jornada" }));
  await waitFor(() => expect(state.shiftCreate).toHaveBeenCalledTimes(2));
  expect(state.shiftCreate).toHaveBeenLastCalledWith({ employeeId: "1", date: "2025-01-03", kind: "FULL_DAY", amount: 10, observation: "Turno" });
});
it("rejects zero amount through the form constraints", async () => {
  const user = userEvent.setup(); state.list.data = [employee]; render(<EmployeesPage />);
  await user.click(screen.getByRole("button", { name: "Jornadas Ana" }));
  await user.type(screen.getByLabelText(/Fecha/), "2025-01-03"); await user.type(screen.getByRole("textbox", { name: /Valor/ }), "0");
  await user.click(screen.getByRole("button", { name: "Registrar jornada" }));
  expect(state.shiftCreate).not.toHaveBeenCalled();
});
it("offers retry when shift history fails", async () => {
  const user = userEvent.setup(); state.list.data = [employee]; state.shifts.isError = true; render(<EmployeesPage />);
  await user.click(screen.getByRole("button", { name: "Jornadas Ana" }));
  expect(screen.getByRole("alert")).toHaveTextContent("No se pudieron cargar las jornadas");
  await user.click(screen.getByRole("button", { name: "Reintentar" })); expect(state.shifts.refetch).toHaveBeenCalled();
});
it("submits a full day without an optional observation", async () => {
  const user = userEvent.setup(); state.list.data = [employee]; render(<EmployeesPage />);
  await user.click(screen.getByRole("button", { name: "Jornadas Ana" }));
  await user.type(screen.getByLabelText(/Fecha/), "2025-01-03"); await user.type(screen.getByRole("textbox", { name: /Valor/ }), "1");
  await user.click(screen.getByRole("button", { name: "Registrar jornada" }));
  await waitFor(() => expect(state.shiftCreate).toHaveBeenCalledWith({ employeeId: "1", date: "2025-01-03", kind: "FULL_DAY", amount: 1 }));
});
it("does not expose employee controls to SUPER_ADMIN", () => { state.role = "SUPER_ADMIN"; state.list.data = [employee]; render(<EmployeesPage />); expect(screen.queryByRole("button", { name: "Nuevo empleado" })).not.toBeInTheDocument(); expect(screen.queryByText("Ana")).not.toBeInTheDocument(); });

const bare = { ...employee, id: "3", name: "Carlos Mendoza de la Torre", identification: null, phone: null, email: null, jobTitle: null, startDate: null, remunerationModality: null, referenceAmount: null, active: false };
const full = { ...employee, phone: "3104445566" };

function card(name: string) {
  return screen.getByRole("heading", { name }).closest<HTMLElement>(".rounded-xl")!;
}

function showTable() {
  window.localStorage.setItem("meperpos:view-mode:employees", "table");
}

async function openShifts(user: ReturnType<typeof userEvent.setup>) {
  state.list.data = [employee]; render(<EmployeesPage />);
  await user.click(screen.getByRole("button", { name: "Jornadas Ana" }));
}

it("shows the start date of a card as the stored calendar day", () => {
  state.list.data = [employee]; render(<EmployeesPage />);
  expect(within(card("Ana")).getByText("3 ene 2024")).toBeInTheDocument();
});

it("shows a shift date as the stored calendar day", async () => {
  state.shifts.data = [{ id: "s", date: "2025-01-02T00:00:00.000Z", kind: "FULL_DAY", amount: "100.00", observation: null }];
  await openShifts(userEvent.setup());
  expect(screen.getByText("2 de enero de 2025")).toBeInTheDocument();
});

it("keeps the stored start day in the edit form and in what it sends", async () => {
  const user = userEvent.setup(); state.list.data = [employee]; render(<EmployeesPage />);
  await user.click(screen.getByRole("button", { name: "Editar Ana" }));
  expect(screen.getByLabelText("Fecha de ingreso")).toHaveValue("2024-01-03");
  await user.click(screen.getByRole("button", { name: "Guardar" }));
  await waitFor(() => expect(state.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ startDate: "2024-01-03" }) })));
});

it("marks only the inactive employee on cards", () => {
  state.list.data = [employee, bare]; render(<EmployeesPage />);
  expect(within(card("Ana")).queryByText("Activo")).not.toBeInTheDocument();
  expect(within(card(bare.name)).getByText("Inactivo")).toBeInTheDocument();
});

it("leaves empty values out of a card", () => {
  state.list.data = [bare]; render(<EmployeesPage />);
  const scope = within(card(bare.name));
  expect(scope.queryByText(/^Sin /)).not.toBeInTheDocument();
  for (const label of ["Identificación", "Contacto", "Modalidad", "Valor base", "Ingreso"]) {
    expect(scope.queryByText(label)).not.toBeInTheDocument();
  }
});

it("keeps name, phone and email whole on a card, without a tinted tile", () => {
  state.list.data = [full]; render(<EmployeesPage />);
  const scope = within(card("Ana"));
  expect(scope.getByText("3104445566")).toHaveClass("whitespace-nowrap");
  expect(scope.getByText("ana@example.com")).toHaveClass("wrap-anywhere");
  expect(card("Ana").querySelector(".truncate")).toBeNull();
  expect(scope.getByText("A").className).not.toContain("primary");
});

it("folds the table: contact on two lines, modality under the value, no tinted tile", () => {
  showTable();
  try {
    state.list.data = [full]; render(<EmployeesPage />);
    const table = within(screen.getByRole("table"));
    expect(table.getByText("3104445566")).toHaveClass("whitespace-nowrap");
    expect(table.getByText("ana@example.com")).toHaveAttribute("title", "ana@example.com");
    expect(table.getByRole("columnheader", { name: "Modalidad" })).toHaveClass("hidden", "xl:table-cell");
    expect(table.getAllByText("Por día").some((node) => node.classList.contains("xl:hidden"))).toBe(true);
    expect(table.getByRole("columnheader", { name: "Valor base" })).toHaveClass("text-right", "tabular-nums");
    expect(table.getByText("A").className).not.toContain("primary");
    expect(table.getByText("Activo")).toBeInTheDocument();
  } finally {
    window.localStorage.removeItem("meperpos:view-mode:employees");
  }
});

it("prints no placeholder sentence in an empty table row", () => {
  showTable();
  try {
    state.list.data = [bare]; render(<EmployeesPage />);
    const table = within(screen.getByRole("table"));
    expect(table.queryByText(/^Sin /)).not.toBeInTheDocument();
    expect(table.getByText("Inactivo")).toBeInTheDocument();
  } finally {
    window.localStorage.removeItem("meperpos:view-mode:employees");
  }
});

it("offers to clear a search and status filter that match nobody", async () => {
  const user = userEvent.setup(); state.list.data = [employee]; render(<EmployeesPage />);
  await user.click(screen.getByRole("button", { name: "Inactivos" }));
  await user.type(screen.getByPlaceholderText(/Buscar por nombre/), "zzz");
  expect(screen.getByText("Sin coincidencias")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Limpiar filtros" }));
  expect(screen.getByRole("heading", { name: "Ana" })).toBeInTheDocument();
  expect(screen.getByPlaceholderText(/Buscar por nombre/)).toHaveValue("");
  expect(screen.getByRole("button", { name: "Todos" })).toHaveAttribute("aria-pressed", "true");
});

it("fills whole rows of cards and keeps ten rows in the table", async () => {
  const many = Array.from({ length: 14 }, (_, index) => ({ ...employee, id: String(index), name: `Persona ${index}` }));
  // Four 16rem tracks fit this width, so a page of nine would leave three holes.
  const width = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1088);
  try {
    const user = userEvent.setup(); state.list.data = many; render(<EmployeesPage />);
    expect(screen.getAllByRole("heading", { level: 2 })).toHaveLength(12);
    await user.click(screen.getByRole("button", { name: "Vista en lista" }));
    expect(within(screen.getByRole("table")).getAllByRole("button", { name: /^Editar / })).toHaveLength(10);
  } finally {
    width.mockRestore();
    window.localStorage.removeItem("meperpos:view-mode:employees");
  }
});

it("takes the shift value as money and sends the same number", async () => {
  const user = userEvent.setup(); await openShifts(user);
  await user.type(screen.getByLabelText(/Fecha/), "2025-01-03");
  const value = screen.getByRole("textbox", { name: /Valor/ });
  await user.type(value, "65000,5");
  expect(value).toHaveValue("65.000,5");
  await user.click(screen.getByRole("button", { name: "Registrar jornada" }));
  await waitFor(() => expect(state.shiftCreate).toHaveBeenCalledWith({ employeeId: "1", date: "2025-01-03", kind: "FULL_DAY", amount: 65000.5 }));
});

it("empties the shift value after saving from the field itself, as Enter does", async () => {
  const user = userEvent.setup(); await openShifts(user);
  await user.type(screen.getByLabelText(/Fecha/), "2025-01-03");
  const value = screen.getByRole("textbox", { name: /Valor/ });
  await user.type(value, "10");
  // The field keeps the focus: user-event cannot submit through a footer button on Enter.
  fireEvent.submit(value.closest("form")!);
  await waitFor(() => expect(screen.getByLabelText(/Fecha/)).toHaveValue(""));
  expect(screen.getByRole("textbox", { name: /Valor/ })).toHaveValue("");
});

it.each(["0", "10000000000"])("rejects the shift value %s and keeps what was typed", async (typed) => {
  const user = userEvent.setup(); await openShifts(user);
  await user.type(screen.getByLabelText(/Fecha/), "2025-01-03");
  const value = screen.getByRole("textbox", { name: /Valor/ });
  await user.type(value, typed);
  await user.click(screen.getByRole("button", { name: "Registrar jornada" }));
  expect(state.shiftCreate).not.toHaveBeenCalled();
  expect(state.toastError).toHaveBeenCalledWith("Ingresa un valor entre $ 0,01 y $ 9.999.999.999,99");
  expect(screen.getByLabelText(/Fecha/)).toHaveValue("2025-01-03");
});
