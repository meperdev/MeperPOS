import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";

// The shop's zone, pinned before any date formatter is built: a day stored as
// midnight UTC only reads wrong west of Greenwich, and CI runs in UTC.
vi.hoisted(() => {
  process.env.TZ = "America/Bogota";
});

const useTasksMock = vi.fn();
const useTaskTimelineMock = vi.fn();
const updateStatusMock = vi.fn();
const assigneesMock = vi.fn();

vi.mock("@/components/layout/DashboardLayout", () => ({
  DashboardLayout: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({
    user: { id: "user-1", name: "Ana Admin", role: "ADMIN" },
  }),
}));

vi.mock("@/hooks/useTasks", () => ({
  useTasks: () => useTasksMock(),
  useTaskAssignees: () => ({ data: assigneesMock(), isLoading: false }),
  useTaskTimeline: () => useTaskTimelineMock(),
  useCreateTask: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useUpdateTask: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useUpdateTaskStatus: () => ({ mutateAsync: updateStatusMock, isPending: false }),
  useDeleteTask: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

vi.mock("@/contexts/ToastContext", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }),
}));

import TasksPage from "./page";

function makeTask(overrides: Record<string, unknown> = {}) {
  return {
    id: "task-1",
    title: "Revisar vitrina",
    description: null,
    status: "PENDING",
    createdById: "user-1",
    assignedToId: null,
    dueDate: null,
    createdAt: "2026-01-10T12:00:00.000Z",
    updatedAt: "2026-01-10T13:00:00.000Z",
    createdBy: { id: "user-1", name: "Ana Admin" },
    assignedTo: null,
    ...overrides,
  };
}

const first = makeTask();
const second = makeTask({
  id: "task-2",
  title: "Contar caja",
  status: "IN_PROGRESS",
});

const event = {
  id: "event-1",
  taskId: "task-1",
  type: "CREATED",
  fromStatus: null,
  toStatus: "PENDING",
  note: null,
  createdById: "user-1",
  createdAt: "2026-01-10T13:00:00.000Z",
  createdBy: { id: "user-1", name: "Ana Admin" },
};

const EMPTY_TIMELINE_COPY = /Todavía no hay eventos/;
const NO_MATCHES = "No se encontraron tareas con los filtros aplicados";
const NO_TASKS = "No hay tareas creadas aún";

function setTasks(tasks: unknown[]) {
  useTasksMock.mockReturnValue({
    data: { tasks, source: "remote" },
    isLoading: false,
  });
}

function rowElement(taskId: string): HTMLElement {
  const row = document.querySelector<HTMLElement>(`[data-task-id="${taskId}"]`);
  if (!row) throw new Error(`No row for ${taskId}`);
  return row;
}

const rowOf = (taskId: string) => within(rowElement(taskId));

const detailTitle = () => screen.getByRole("heading", { level: 2 }).textContent;

beforeEach(() => {
  vi.clearAllMocks();
  setTasks([first, second]);
  assigneesMock.mockReturnValue([]);
  useTaskTimelineMock.mockReturnValue({ data: [], isLoading: false });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("Tasks page empty results (S12)", () => {
  const assignees = [
    { id: "user-1", name: "Ana Admin", email: "a@x.co", role: "ADMIN" },
    { id: "user-2", name: "Beto Caja", email: "b@x.co", role: "CASHIER" },
  ];

  async function filterByUnassigned() {
    await userEvent.click(screen.getByRole("button", { name: "Todo el personal" }));
    await userEvent.click(screen.getByRole("option", { name: "Sin asignar" }));
  }

  it("says an assignee-only filter found nothing and clears every filter", async () => {
    assigneesMock.mockReturnValue(assignees);
    setTasks([
      makeTask({ assignedToId: "user-2", assignedTo: { id: "user-2", name: "Beto Caja" } }),
    ]);
    render(<TasksPage />);

    await filterByUnassigned();

    expect(screen.getByText(NO_MATCHES)).toBeTruthy();
    expect(screen.getByText(/Prueba cambiando o limpiando/)).toBeTruthy();
    expect(screen.queryByText(NO_TASKS)).toBeNull();

    await userEvent.type(screen.getByPlaceholderText(/Buscar tarea/), "zzz");
    await userEvent.click(screen.getByRole("button", { name: "Mis tareas" }));
    // The filter option, not the status button of the detail panel.
    await userEvent.click(
      screen.getByRole("button", { name: "Completada", pressed: false }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Limpiar filtros" }));

    expect(rowElement("task-1")).toBeTruthy();
    expect(screen.getByPlaceholderText(/Buscar tarea/)).toHaveValue("");
    expect(screen.getByRole("button", { name: "Todo el personal" })).toBeTruthy();
    expect(screen.queryByText(NO_MATCHES)).toBeNull();
  });

  it("says there are no tasks only when the list is truly empty", async () => {
    setTasks([]);
    render(<TasksPage />);

    await userEvent.click(screen.getByRole("button", { name: "Mis tareas" }));

    expect(screen.getByText(NO_TASKS)).toBeTruthy();
    expect(screen.queryByText(NO_MATCHES)).toBeNull();
    expect(screen.queryByRole("button", { name: "Limpiar filtros" })).toBeNull();
  });
});

describe("Tasks page due day (S26)", () => {
  const dueCopy = (taskId: string) => rowOf(taskId).getByText(/nov 2026/).textContent;

  it("shows a midnight UTC due date as that day, in the row and the detail", () => {
    vi.useFakeTimers({ now: new Date("2026-11-19T15:00:00.000Z"), toFake: ["Date"] });
    setTasks([makeTask({ dueDate: "2026-11-20T00:00:00.000Z" })]);

    render(<TasksPage />);

    expect(dueCopy("task-1")).toBe("20 nov 2026");
    expect(screen.getByText("Fecha límite").closest("div")!.textContent).toContain(
      "20 nov 2026",
    );
  });

  it.each([
    ["at 23:59 in Bogotá", "2026-11-20T04:59:00.000Z", "19 nov 2026"],
    ["at 00:00 in Bogotá", "2026-11-20T05:00:00.000Z", "19 nov 2026 (Vencida)"],
  ])("turns overdue only after the day it shows, %s", (_, now, copy) => {
    vi.useFakeTimers({ now: new Date(now), toFake: ["Date"] });
    setTasks([makeTask({ dueDate: "2026-11-19T00:00:00.000Z" })]);

    render(<TasksPage />);

    expect(dueCopy("task-1")).toBe(copy);
  });
});

describe("Tasks page rows (S27)", () => {
  const openButton = (title: string) =>
    screen.getByRole("button", { name: `Ver detalle de tarea ${title}` });

  it.each(["{Enter}", " "])(
    "opens a task from the keyboard with %j",
    async (key) => {
      render(<TasksPage />);
      expect(detailTitle()).toBe("Revisar vitrina");

      const button = openButton("Contar caja");
      button.focus();
      await userEvent.keyboard(key);

      expect(detailTitle()).toBe("Contar caja");
      expect(button).toHaveAttribute("aria-current", "true");
      expect(openButton("Revisar vitrina")).not.toHaveAttribute("aria-current");
    },
  );

  it("keeps the checkbox and the open control as separate focusable buttons", async () => {
    render(<TasksPage />);
    const toggle = rowOf("task-2").getByRole("button", {
      name: "Cambiar estado rápido de Contar caja",
    });
    const open = openButton("Contar caja");

    expect(toggle.contains(open)).toBe(false);
    expect(open.contains(toggle)).toBe(false);
    expect(rowElement("task-2")).not.toHaveAttribute("role", "button");
    expect(open.className).toContain("focus-visible:ring-2");

    toggle.focus();
    await userEvent.tab();
    expect(open).toHaveFocus();
  });

  it("still opens on a click anywhere in the row, but not from the checkbox", async () => {
    render(<TasksPage />);

    await userEvent.click(
      rowOf("task-2").getByRole("button", { name: /Cambiar estado rápido/ }),
    );
    expect(detailTitle()).toBe("Revisar vitrina");
    expect(updateStatusMock).toHaveBeenCalledWith({ id: "task-2", status: "COMPLETED" });

    await userEvent.click(rowOf("task-2").getByText("Sin asignar"));
    expect(detailTitle()).toBe("Contar caja");
  });

  it("gives a title two lines on a phone and one from sm up, each one strikable", () => {
    render(<TasksPage />);

    const strike = rowOf("task-1").getByText("Revisar vitrina");
    // The line is a background: on an inline span it repeats per wrapped line,
    // on the clamped block it would run between the two.
    expect(strike.className).toContain("task-title-strike");
    expect(strike.className).toContain("box-decoration-clone");
    const clamp = strike.parentElement!;
    expect(clamp.className).toContain("line-clamp-2");
    expect(clamp.className).toContain("sm:line-clamp-1");
  });

  it("uses the same color for En curso in the row as everywhere else", () => {
    render(<TasksPage />);

    const badge = rowOf("task-2").getByText("En curso");
    expect(badge.className).toContain("text-info-text");
    expect(badge.className).not.toContain("primary");
  });
});

describe("Tasks page metrics and detail (S27)", () => {
  const metric = (label: string) =>
    screen.getByText(label, { selector: ".rounded-xl span" }).closest(".rounded-xl")!;

  it("drops the filler helpers and the dot on Activas", () => {
    render(<TasksPage />);

    for (const filler of [/en total/, "Por comenzar", "En progreso", "Finalizadas"]) {
      expect(screen.queryByText(filler)).toBeNull();
    }
    expect(metric("Activas").textContent).toBe("Activas2");
    expect(metric("Activas").querySelector(".rounded-full")).toBeNull();
    expect(metric("Pendientes").querySelector(".rounded-full")).not.toBeNull();
  });

  it("lays the facts and the history out as divided rows, not boxes", () => {
    setTasks([makeTask({ description: "Contar dos veces" })]);
    useTaskTimelineMock.mockReturnValue({ data: [event], isLoading: false });
    render(<TasksPage />);

    const facts = screen.getByText("Contar dos veces", { selector: "dd" }).closest("dl")!;
    expect(facts.className).toContain("divide-y");
    expect(facts.textContent).toContain("Descripción");
    expect(facts.textContent).toContain("Asignado");
    expect(facts.textContent).toContain("Fecha límite");
    expect(facts.querySelector("[class*='bg-muted']")).toBeNull();

    const eventRow = screen.getByText("Creada").closest("div.flex.items-start")!;
    expect(eventRow.parentElement!.className).toContain("divide-y");
    expect(eventRow.className).not.toContain("bg-muted");
  });

  it("keeps Eliminar quiet", () => {
    render(<TasksPage />);

    const remove = screen.getByRole("button", { name: "Eliminar" });
    expect(remove.className.split(" ")).not.toContain("bg-danger");
    expect(remove.className).toContain("text-danger-text");
  });
});

describe("Tasks page history states (S27)", () => {
  it.each([
    ["on its way", true],
    ["paused without data", false],
  ])("says the history is loading while it is %s", (_, isLoading) => {
    useTaskTimelineMock.mockReturnValue({ data: undefined, isLoading });

    render(<TasksPage />);

    expect(screen.getByRole("status").textContent).toBe("Cargando historial…");
    expect(screen.queryByText(EMPTY_TIMELINE_COPY)).toBeNull();
    expect(screen.getByText("Historial").parentElement!.textContent).toBe("Historial");
  });

  it("says the history failed and retries it", async () => {
    const refetch = vi.fn();
    useTaskTimelineMock.mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: true,
      error: new Error("boom"),
      refetch,
    });
    render(<TasksPage />);

    expect(screen.getByRole("alert").textContent).toContain("No se pudo cargar el historial");
    expect(screen.queryByText(EMPTY_TIMELINE_COPY)).toBeNull();
    expect(screen.getByText("Historial").parentElement!.textContent).toBe("Historial");

    await userEvent.click(screen.getByRole("button", { name: "Reintentar" }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("says there are no events only for a loaded, empty history", () => {
    render(<TasksPage />);

    expect(screen.getByText(EMPTY_TIMELINE_COPY)).toBeTruthy();
    expect(screen.getByText("Historial").parentElement!.textContent).toBe("Historial0");
  });
});
