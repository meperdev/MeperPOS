import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { AlertPanels } from "./AlertPanels";

const pushMock = vi.fn();
const useExpensesMock = vi.fn();
const useTasksMock = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushMock }),
}));

vi.mock("@/hooks/useExpenses", () => ({
  useExpenses: (params: unknown) => useExpensesMock(params),
}));

vi.mock("@/hooks/useTasks", () => ({
  useTasks: () => useTasksMock(),
}));

const expense = (id: string, description: string, total: number, payments: number[]) => ({
  id,
  description,
  total,
  status: "PARTIAL",
  payments: payments.map((amount, index) => ({ id: `${id}-p${index}`, amount })),
});

describe("AlertPanels (compact operational panels)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useExpensesMock.mockReturnValue({ data: { data: [], meta: { total: 0, page: 1, limit: 10, totalPages: 0 } } });
    useTasksMock.mockReturnValue({ data: { tasks: [], source: "remote" } });
  });

  afterEach(() => {
    cleanup();
  });

  it("no longer renders the low-stock panel (now owned by the Stock crítico KPI)", () => {
    render(<AlertPanels />);

    expect(screen.queryByText("Stock bajo")).toBeNull();
    expect(screen.queryByRole("button", { name: /reordenar/i })).toBeNull();
    expect(screen.queryByText("Stock OK")).toBeNull();
  });

  it("lays the two panels side by side at md and stacks them on mobile", () => {
    const { container } = render(<AlertPanels />);

    const grid = container.firstElementChild as HTMLElement;
    expect(grid.className).toContain("grid-cols-1");
    expect(grid.className).toContain("md:grid-cols-2");
    expect(grid.children).toHaveLength(2);
  });

  // ---- Partial expenses ----
  it("lists partial expenses with their pending amounts and total pending in COP", () => {
    useExpensesMock.mockReturnValue({
      data: {
        data: [
          expense("e1", "Arriendo", 100000, [40000, 30000]),
          expense("e2", "Servicios", 50000, []),
        ],
        meta: { total: 2, page: 1, limit: 10, totalPages: 1 },
      },
    });

    render(<AlertPanels />);

    expect(screen.getByText("Arriendo")).toBeTruthy();
    expect(screen.getByText(/\$\s30\.000/)).toBeTruthy(); // 100000 - 70000
    expect(screen.getByText("Servicios")).toBeTruthy();
    expect(screen.getByText(/\$\s50\.000/)).toBeTruthy(); // fallback to full total
    expect(screen.getByText(/\$\s80\.000/)).toBeTruthy(); // total pending
  });

  it("queries expenses with status PARTIAL", () => {
    render(<AlertPanels />);

    expect(useExpensesMock).toHaveBeenCalledWith({ status: "PARTIAL" });
  });

  it("caps the expense list to two entries", () => {
    useExpensesMock.mockReturnValue({
      data: {
        data: [
          expense("e1", "Gasto 1", 10000, []),
          expense("e2", "Gasto 2", 10000, []),
          expense("e3", "Gasto 3", 10000, []),
        ],
        meta: { total: 3, page: 1, limit: 10, totalPages: 1 },
      },
    });

    render(<AlertPanels />);

    expect(screen.getByText("Gasto 1")).toBeTruthy();
    expect(screen.getByText("Gasto 2")).toBeTruthy();
    expect(screen.queryByText("Gasto 3")).toBeNull();
    expect(screen.getByRole("link", { name: "Ver 1 más" })).toHaveAttribute("href", "/expenses");
  });

  it("shows an empty state (no stale total) when there are no partial expenses", () => {
    render(<AlertPanels />);

    expect(screen.getByText(/sin gastos pendientes/i)).toBeTruthy();
    expect(screen.queryByText(/\$\s[0-9]/)).toBeNull();
  });

  // ---- Open tasks ----
  it("lists open tasks with title and due date, excluding COMPLETED/CANCELLED", () => {
    useTasksMock.mockReturnValue({
      data: {
        tasks: [
          { id: "t1", title: "Reponer stock", status: "PENDING", dueDate: "2026-08-25" },
          { id: "t2", title: "Cerrar caja", status: "IN_PROGRESS", dueDate: "2026-08-26" },
          { id: "t3", title: "Limpiar", status: "COMPLETED", dueDate: "2026-08-27" },
          { id: "t4", title: "Cancelada", status: "CANCELLED", dueDate: "2026-08-28" },
        ],
        source: "remote",
      },
    });

    render(<AlertPanels />);

    expect(screen.getByText("Reponer stock")).toBeTruthy();
    expect(screen.getByText("Cerrar caja")).toBeTruthy();
    expect(within(screen.getByText("Reponer stock").closest("li")!).getByText("Pendiente")).toBeTruthy();
    expect(within(screen.getByText("Cerrar caja").closest("li")!).getByText("En progreso")).toBeTruthy();
    expect(screen.queryByText("Limpiar")).toBeNull();
    expect(screen.queryByText("Cancelada")).toBeNull();
    // due date is rendered for the open tasks
    expect(screen.getAllByText(/2026/).length).toBeGreaterThanOrEqual(2);
  });

  it("caps the open-task list to two entries", () => {
    useTasksMock.mockReturnValue({
      data: {
        tasks: Array.from({ length: 4 }, (_, index) => ({
          id: `t${index + 1}`,
          title: `Tarea ${index + 1}`,
          status: "PENDING",
          dueDate: null,
        })),
        source: "remote",
      },
    });

    render(<AlertPanels />);

    expect(screen.getByText("Tarea 1")).toBeTruthy();
    expect(screen.getByText("Tarea 2")).toBeTruthy();
    expect(screen.queryByText("Tarea 3")).toBeNull();
    expect(screen.queryByText("Tarea 4")).toBeNull();
  });

  it("shows an empty state when all tasks are completed or cancelled", () => {
    render(<AlertPanels />);

    expect(screen.getByText(/sin tareas abiertas/i)).toBeTruthy();
  });

  // ---- Loading and errors (S9.6) ----
  it("shows a skeleton in each panel while loading, never an empty message", () => {
    useExpensesMock.mockReturnValue({ data: undefined, isLoading: true });
    useTasksMock.mockReturnValue({ data: undefined, isLoading: true });

    render(<AlertPanels />);

    expect(screen.getByTestId("pending-expenses-skeleton")).toHaveAttribute("aria-busy", "true");
    expect(screen.getByTestId("open-tasks-skeleton")).toHaveAttribute("aria-busy", "true");
    expect(screen.queryByText(/sin gastos pendientes|sin tareas abiertas/i)).toBeNull();
  });

  it("shows an error with retry in each failed panel, never an empty message", () => {
    const refetchExpenses = vi.fn();
    const refetchTasks = vi.fn();
    useExpensesMock.mockReturnValue({ data: undefined, isError: true, refetch: refetchExpenses });
    useTasksMock.mockReturnValue({ data: undefined, isError: true, refetch: refetchTasks });

    render(<AlertPanels />);

    const [expensesAlert, tasksAlert] = screen.getAllByRole("alert");
    expect(expensesAlert).toHaveTextContent("No pudimos cargar los gastos por pagar.");
    expect(tasksAlert).toHaveTextContent("No pudimos cargar las tareas.");
    expect(screen.queryByText(/sin gastos pendientes|sin tareas abiertas/i)).toBeNull();

    fireEvent.click(within(expensesAlert).getByRole("button", { name: "Reintentar" }));
    expect(refetchExpenses).toHaveBeenCalledTimes(1);
    expect(refetchTasks).not.toHaveBeenCalled();
    fireEvent.click(within(tasksAlert).getByRole("button", { name: "Reintentar" }));
    expect(refetchTasks).toHaveBeenCalledTimes(1);
  });

  // ---- Panel rows and links (S9.8) ----
  it("gives the expenses panel one link and no total that repeats its single row", () => {
    useExpensesMock.mockReturnValue({
      data: { data: [expense("e1", "Arriendo", 100000, [])] },
    });

    render(<AlertPanels />);

    const links = screen.getAllByRole("link").filter((link) => link.getAttribute("href") === "/expenses");
    expect(links).toHaveLength(1);
    expect(links[0]).toHaveTextContent("Ver gastos");
    expect(screen.queryByText("Total pendiente")).toBeNull();
    expect(screen.getAllByText(/\$\s100\.000/)).toHaveLength(1);
    expect(screen.getByRole("link", { name: "Ver tareas" })).toHaveAttribute("href", "/tasks");
  });

  it("keeps one link to expenses when rows are hidden", () => {
    useExpensesMock.mockReturnValue({
      data: { data: [1, 2, 3].map((n) => expense(`e${n}`, `Gasto ${n}`, 10000, [])) },
    });

    render(<AlertPanels />);

    expect(
      screen.getAllByRole("link").filter((link) => link.getAttribute("href") === "/expenses"),
    ).toHaveLength(1);
    expect(screen.queryByRole("button", { name: /ver/i })).toBeNull();
    expect(screen.getByText("Total pendiente")).toBeTruthy();
  });

  it("draws expense and task rows as divided lines, with a gap and no row icons", () => {
    useExpensesMock.mockReturnValue({
      data: { data: [expense("e1", "Arriendo", 100000, [])] },
    });
    useTasksMock.mockReturnValue({
      data: { tasks: [{ id: "t1", title: "Cerrar caja", status: "IN_PROGRESS", dueDate: null }] },
    });

    render(<AlertPanels />);

    for (const text of ["Arriendo", "Cerrar caja"]) {
      const row = screen.getByText(text).closest("li") as HTMLElement;
      expect(row.parentElement).toHaveClass("divide-y");
      expect(row).toHaveClass("gap-3");
      expect(row.className).not.toMatch(/bg-|rounded/);
      expect(row.querySelector("svg")).toBeNull();
    }
  });

  it("uses the shared Card for both panels, with no hover effect (S9.7)", () => {
    const { container } = render(<AlertPanels />);

    for (const panel of Array.from((container.firstElementChild as HTMLElement).children)) {
      expect(panel).toHaveClass("shadow-2xs", "duration-150");
      expect(panel.className).not.toContain("hover:");
    }
  });
});
