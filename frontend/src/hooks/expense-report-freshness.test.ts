import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createElement as h } from "react";

import { ExpenseFormModal } from "@/components/expenses/ExpenseFormModal";
import { QueryProvider } from "@/components/providers/QueryProvider";
import { api } from "@/lib/api";
import type { Expense } from "@/types";
import {
  useAddExpensePayment,
  useCreateExpense,
  useCreateExpenseGroup,
  useDeleteExpense,
  useDuplicateExpense,
  useUpdateExpense,
  useUpdateExpenseLabel,
  useUploadExpenseReceipt,
} from "./useExpenses";
import {
  useCashFlow,
  useEconomicOverview,
  useInventorySnapshot,
  useSalesByPaymentMethod,
} from "./useReports";

vi.mock("@/lib/api", () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn(), upload: vi.fn() },
  getApiErrorMessage: (_error: unknown, fallback: string) => fallback,
}));

vi.mock("@/contexts/ToastContext", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }),
}));

/**
 * Report ranges already viewed, re-opened inside the app's own 60s staleTime
 * (`QueryProvider`): an expense write reads again only the figures it changed.
 */
const RANGES = [
  ["2026-07-01", "2026-07-31"],
  ["2026-08-01", "2026-08-31"],
] as const;

const OVERVIEW = "/reports/economic";
const CASH = "/reports/economic/cash";
const INVENTORY = "/reports/economic/inventory";
const SALES = "/reports/sales/payment-method";
const REPORTS = [OVERVIEW, CASH, INVENTORY, SALES];

/** The figure the mocked server reports; a successful write moves it. */
let figure: number;

const group = {
  id: "group-1",
  name: "Gastos del local",
  active: true,
  labels: [{ id: "label-1", groupId: "group-1", name: "Arriendo", active: true }],
};

async function read(url: string) {
  if (url === "/expense-groups") return { data: [group] };
  if (url.startsWith("/reports/")) return { data: { figure } };
  return { data: { data: [] } };
}

async function write() {
  figure = 2;
  return { data: { id: "exp-1" } };
}

function Report({ range: [start, end] }: { range: (typeof RANGES)[number] }) {
  const queries = [
    [OVERVIEW, useEconomicOverview(start, end)],
    [CASH, useCashFlow(start, end)],
    [INVENTORY, useInventorySnapshot(start, end)],
    [SALES, useSalesByPaymentMethod(start, end)],
  ] as const;

  return queries.map(([url, query]) =>
    h(
      "output",
      { key: url, "aria-label": `${url} ${start}` },
      (query.data as { figure?: number } | undefined)?.figure,
    ),
  );
}

/** The figure on screen for every report of every range. */
function shown() {
  return Object.fromEntries(
    screen
      .getAllByRole("status")
      .filter((node) => node.tagName === "OUTPUT")
      .map((node) => [node.getAttribute("aria-label"), Number(node.textContent)]),
  );
}

function expected(changed: string[]) {
  return Object.fromEntries(
    RANGES.flatMap(([start]) =>
      REPORTS.map((url) => [`${url} ${start}`, changed.includes(url) ? 2 : 5]),
    ),
  );
}

/** Report requests sent from `since` on, as "url startDate". */
function reportReads(since: number) {
  return vi
    .mocked(api.get)
    .mock.calls.slice(since)
    .filter(([url]) => url.startsWith("/reports/"))
    .map(([url, params]) => `${url} ${(params as { startDate: string }).startDate}`)
    .sort();
}

function readsOf(changed: string[]) {
  return RANGES.flatMap(([start]) => changed.map((url) => `${url} ${start}`)).sort();
}

/** Reports and a writer under one client; either side can be closed. */
function renderApp(writer: () => React.ReactNode) {
  const tree = (reports: boolean) =>
    h(
      QueryProvider,
      null,
      reports ? RANGES.map((range) => h(Report, { key: range[0], range })) : null,
      writer(),
    );
  const view = render(tree(true));
  return {
    closeReports: () => view.rerender(tree(false)),
    openReports: () => view.rerender(tree(true)),
  };
}

const settledReports = () => waitFor(() => expect(shown()).toEqual(expected([])));

type Run = () => Promise<unknown>;

function mutation<V>(
  useHook: () => { mutateAsync: (variables: V) => Promise<unknown> },
  variables: V,
) {
  return function useRun(): Run {
    const { mutateAsync } = useHook();
    return () => mutateAsync(variables);
  };
}

/** Receives each write's promise, so the test can await it. */
const started = vi.fn<(done: Promise<unknown>) => void>();

function Writer({ useRun }: { useRun: () => Run }) {
  const run = useRun();
  return h(
    "button",
    {
      type: "button",
      onClick: () => started(run().catch(() => undefined)),
    },
    "write",
  );
}

async function runWrite() {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "write" }));
    await started.mock.lastCall?.[0];
  });
}

/** Views the reports, closes them, runs the write and opens them again. */
async function reopenAfter(useRun: () => Run) {
  const app = renderApp(() => h(Writer, { key: "writer", useRun }));
  await settledReports();
  app.closeReports();
  const since = vi.mocked(api.get).mock.calls.length;
  await runWrite();
  expect(reportReads(since)).toEqual([]);
  app.openReports();
  return since;
}

const payment = { amount: 1000, method: "CASH" as const, date: "2026-08-10" };
const newExpense = { labelId: "label-1", date: "2026-08-10", total: 1000, payments: [payment] };

// The overview adds up active expense totals; cash adds up payments, including
// those of deleted expenses.
const create = mutation(useCreateExpense, newExpense);
const expenseWrites = [
  ["a new expense with its payment", create, [OVERVIEW, CASH]],
  ["a duplicate", mutation(useDuplicateExpense, "exp-1"), [OVERVIEW, CASH]],
  ["an edit", mutation(useUpdateExpense, { id: "exp-1", data: { total: 2000 } }), [OVERVIEW]],
  ["a deletion", mutation(useDeleteExpense, "exp-1"), [OVERVIEW]],
  ["an added payment", mutation(useAddExpensePayment, { id: "exp-1", data: payment }), [CASH]],
] as const;

const otherWrites = [
  ["a receipt upload", mutation(useUploadExpenseReceipt, { id: "exp-1", file: new File(["r"], "r.jpg") })],
  ["a new group", mutation(useCreateExpenseGroup, { name: "Impuestos" })],
  ["a renamed label", mutation(useUpdateExpenseLabel, { groupId: "group-1", id: "label-1", data: { name: "Canon" } })],
] as const;

beforeEach(() => {
  vi.resetAllMocks();
  figure = 5;
  vi.mocked(api.get).mockImplementation(read as never);
  vi.mocked(api.post).mockImplementation(write as never);
  vi.mocked(api.patch).mockImplementation(write as never);
  vi.mocked(api.delete).mockImplementation(write as never);
  vi.mocked(api.upload).mockImplementation(write as never);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("expense report freshness", () => {
  it.each(expenseWrites)("refreshes the affected reports after %s", async (_name, useRun, changed) => {
    const since = await reopenAfter(useRun);

    await waitFor(() => expect(shown()).toEqual(expected([...changed])));
    expect(reportReads(since)).toEqual(readsOf([...changed]));
  });

  it.each(expenseWrites)("keeps the cached reports when %s is rejected", async (_name, useRun) => {
    for (const method of [api.post, api.patch, api.delete]) {
      vi.mocked(method).mockRejectedValue(new Error("409"));
    }

    const since = await reopenAfter(useRun);

    expect(shown()).toEqual(expected([]));
    expect(reportReads(since)).toEqual([]);
  });

  it.each(otherWrites)("keeps the cached reports after %s", async (_name, useRun) => {
    const since = await reopenAfter(useRun);

    expect(figure).toBe(2); // the write succeeded
    expect(shown()).toEqual(expected([]));
    expect(reportReads(since)).toEqual([]);
  });

  it("discards first report reads still pending when the save succeeds", async () => {
    const release: Array<() => void> = [];
    vi.mocked(api.get).mockImplementation(((url: string) => {
      if (release.length >= RANGES.length * REPORTS.length) return read(url);
      const before = { data: { figure } };
      return new Promise((resolve) => release.push(() => resolve(before)));
    }) as never);
    renderApp(() => h(Writer, { key: "writer", useRun: create }));

    await runWrite();
    await act(async () => release.forEach((resolve) => resolve()));

    await waitFor(() => expect(shown()).toEqual(expected([OVERVIEW, CASH])));
  });
});

describe("expense form report freshness", () => {
  const onClose = vi.fn();

  beforeEach(() => {
    vi.stubGlobal("URL", class extends URL {
      static createObjectURL = vi.fn(() => "blob:receipt");
      static revokeObjectURL = vi.fn();
    });
  });

  const form = (expense?: Expense) => () =>
    h(ExpenseFormModal, { key: "form", isOpen: true, onClose, expense });

  async function fillCreateForm() {
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Grupo" }));
    await user.click(await screen.findByText("Gastos del local"));
    await user.click(screen.getByRole("button", { name: "Etiqueta" }));
    await user.click(screen.getByText("Arriendo"));
    for (const field of ["Total del gasto", "Valor del pago"]) {
      fireEvent.change(screen.getByPlaceholderText(field), { target: { value: "1000" } });
    }
  }

  const submit = (name: string) => userEvent.click(screen.getByRole("button", { name }));

  it.each([
    ["succeeds", true],
    ["fails", false],
  ])("refreshes each affected report once when the receipt upload %s", async (_name, attached) => {
    let finishUpload = () => {};
    vi.mocked(api.upload).mockImplementation(
      (() =>
        new Promise((resolve, reject) => {
          finishUpload = () => (attached ? resolve({ data: {} }) : reject(new Error("413")));
        })) as never,
    );
    renderApp(form());
    await settledReports();
    await fillCreateForm();
    fireEvent.change(document.querySelector('input[type="file"]')!, {
      target: { files: [new File(["r"], "r.jpg", { type: "image/jpeg" })] },
    });
    const since = vi.mocked(api.get).mock.calls.length;

    await submit("Registrar gasto");
    await waitFor(() => expect(api.upload).toHaveBeenCalledTimes(1));
    expect(reportReads(since)).toEqual([]);
    await act(async () => finishUpload());

    await waitFor(() => expect(shown()).toEqual(expected([OVERVIEW, CASH])));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(reportReads(since)).toEqual(readsOf([OVERVIEW, CASH]));
    expect(api.post).toHaveBeenCalledTimes(1);
  });

  const edited = {
    id: "exp-1",
    labelId: "label-1",
    label: group.labels[0],
    date: "2026-08-01T00:00:00.000Z",
    total: 1000,
    payments: [],
  } as unknown as Expense;

  it.each([
    ["a create", undefined, "Registrar gasto", [OVERVIEW, CASH]],
    ["an edit", edited, "Guardar cambios", [OVERVIEW]],
  ])("refreshes the reports viewed before %s", async (_name, expense, button, changed) => {
    const app = renderApp(form(expense));
    await settledReports();
    app.closeReports();
    if (!expense) await fillCreateForm();
    const since = vi.mocked(api.get).mock.calls.length;

    await submit(button);
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    app.openReports();

    await waitFor(() => expect(shown()).toEqual(expected(changed)));
    expect(reportReads(since)).toEqual(readsOf(changed));
  });

  it("keeps the cached reports when the form save is rejected", async () => {
    vi.mocked(api.post).mockRejectedValue(new Error("400"));
    const app = renderApp(form());
    await settledReports();
    app.closeReports();
    await fillCreateForm();
    const since = vi.mocked(api.get).mock.calls.length;

    await submit("Registrar gasto");
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1));
    app.openReports();

    expect(shown()).toEqual(expected([]));
    expect(reportReads(since)).toEqual([]);
    expect(onClose).not.toHaveBeenCalled();
  });
});
