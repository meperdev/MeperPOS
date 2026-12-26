import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";

import { QueryProvider } from "@/components/providers/QueryProvider";
import { api } from "@/lib/api";
import { useDailyReport } from "./useDailyReport";
import { useExpenseGroups, useExpenses } from "./useExpenses";
import {
  useCorrectPayrollPeriodInstallment,
  useCreatePayrollCashReturn,
  useCreatePayrollGroup,
  useCreatePayrollGroupInstallment,
  useCreatePayrollPeriod,
  useCreatePayrollPeriodInstallment,
  useCreatePayrollReplacementPayment,
  usePayrollObligations,
} from "./usePayroll";
import { useCashFlow, useEconomicOverview, useInventorySnapshot } from "./useReports";

vi.mock("@/lib/api", () => ({ api: { get: vi.fn(), post: vi.fn() } }));

const OBLIGATIONS = "/payroll/obligations";
const EXPENSES = "/expenses";
const GROUPS = "/expense-groups";
const OVERVIEW = "/reports/economic";
const CASH = "/reports/economic/cash";
const DAILY = "/reports/daily-report";
/** A report no payroll write moves. */
const INVENTORY = "/reports/economic/inventory";
const URLS = [OBLIGATIONS, EXPENSES, GROUPS, OVERVIEW, CASH, DAILY, INVENTORY];

const OBLIGATIONS_ONLY = [OBLIGATIONS];
const CASH_ONLY = [OBLIGATIONS, CASH];
const WITH_EXPENSE = [OBLIGATIONS, EXPENSES, GROUPS, OVERVIEW, CASH, DAILY];

function write<V>(
  useHook: () => { mutateAsync: (input: V) => Promise<unknown> },
  input: V,
  result: unknown,
  changed: string[],
) {
  return {
    useRun() {
      const { mutateAsync } = useHook();
      return () => mutateAsync(input);
    },
    result,
    changed,
  };
}

const payment = {
  employeeId: "emp-1",
  obligationId: "obligation-1",
  amount: "500000.00",
  date: "2026-12-15",
  method: "CASH" as const,
};
const correction = {
  employeeId: "emp-1",
  obligationId: "obligation-1",
  installmentId: "installment-1",
  amount: "500000.00",
};
const completed = { paid: "500000.00", balance: "0.00", status: "COMPLETED" };
const partial = { paid: "500000.00", balance: "1000000.00", status: "PENDING" };
const choice = { expenseEnabled: true, selectedExpenseDate: null };
const period = { periodStart: "2026-12-01", periodEnd: "2026-12-31" };

const periodPayment = write(useCreatePayrollPeriodInstallment, payment, completed, WITH_EXPENSE);
const periodCreation = write(
  useCreatePayrollPeriod,
  { employeeId: "emp-1", ...period, periodAmount: "1500000.00", ...choice },
  { id: "obligation-2", status: "PENDING" },
  OBLIGATIONS_ONLY,
);

const writes = [
  ["a completing period installment", periodPayment],
  ["a completing group installment", write(useCreatePayrollGroupInstallment, payment, completed, WITH_EXPENSE)],
  ["a completing correction", write(useCorrectPayrollPeriodInstallment, correction, completed, WITH_EXPENSE)],
  ["a partial period installment", write(useCreatePayrollPeriodInstallment, payment, partial, CASH_ONLY)],
  ["a partial group installment", write(useCreatePayrollGroupInstallment, payment, partial, CASH_ONLY)],
  ["a partial correction", write(useCorrectPayrollPeriodInstallment, correction, partial, CASH_ONLY)],
  [
    "a cash return",
    write(
      useCreatePayrollCashReturn,
      {
        employeeId: "emp-1",
        obligationId: "obligation-1",
        installmentId: "installment-1",
        returnDate: "2026-12-20",
        returnMethod: "CASH" as const,
      },
      { cashReturn: { id: "return-1", amount: "500000.00" } },
      CASH_ONLY,
    ),
  ],
  ["a new period", periodCreation],
  [
    "a new shift group",
    write(
      useCreatePayrollGroup,
      { employeeId: "emp-1", shiftIds: ["shift-1"], ...choice },
      { id: "obligation-3", status: "PENDING" },
      OBLIGATIONS_ONLY,
    ),
  ],
  [
    "a replacement payment",
    write(
      useCreatePayrollReplacementPayment,
      {
        employeeId: "emp-1",
        sourceObligationId: "obligation-1",
        installmentIds: ["installment-1"],
        ...period,
        ...choice,
      },
      { obligation: { id: "obligation-4" }, ...partial },
      OBLIGATIONS_ONLY,
    ),
  ],
] as const;

/** The figure the mocked server reports; a successful write moves it. */
let figure: number;
let viewsOpen: boolean;

function Figure({ url, query }: { url: string; query: { data?: unknown } }) {
  return (
    <output aria-label={url}>{(query.data as { figure?: number } | undefined)?.figure}</output>
  );
}

function Views() {
  return (
    <>
      <Figure url={OBLIGATIONS} query={usePayrollObligations(true)} />
      <Figure url={EXPENSES} query={useExpenses()} />
      <Figure url={GROUPS} query={useExpenseGroups()} />
      <Figure url={OVERVIEW} query={useEconomicOverview("2026-12-01", "2026-12-31")} />
      <Figure url={CASH} query={useCashFlow("2026-12-01", "2026-12-31")} />
      <Figure url={DAILY} query={useDailyReport()} />
      <Figure url={INVENTORY} query={useInventorySnapshot("2026-12-01", "2026-12-31")} />
    </>
  );
}

function wrapper({ children }: { children: ReactNode }) {
  return (
    <QueryProvider>
      {viewsOpen ? <Views /> : null}
      {children}
    </QueryProvider>
  );
}

const read = async () => ({ data: { figure } });

function shown() {
  return Object.fromEntries(
    URLS.map((url) => [url, Number(screen.getByRole("status", { name: url }).textContent)]),
  );
}

function expected(changed: readonly string[]) {
  return Object.fromEntries(URLS.map((url) => [url, changed.includes(url) ? 2 : 5]));
}

const readsSince = (since: number) =>
  vi.mocked(api.get).mock.calls.slice(since).map(([url]) => url).sort();

type Write = (typeof writes)[number][1];

function renderApp({ useRun, result }: Write) {
  vi.mocked(api.post).mockImplementation((async () => {
    figure = 2;
    return { data: result };
  }) as never);
  return renderHook(() => useRun(), { wrapper });
}

beforeEach(() => {
  vi.resetAllMocks();
  figure = 5;
  viewsOpen = true;
  vi.mocked(api.get).mockImplementation(read as never);
});

afterEach(cleanup);

it.each(writes)("refreshes exactly the open views moved by %s", async (_name, sent) => {
  const app = renderApp(sent);
  await waitFor(() => expect(shown()).toEqual(expected([])));
  const since = vi.mocked(api.get).mock.calls.length;

  await act(async () => {
    await app.result.current();
  });

  await waitFor(() => expect(shown()).toEqual(expected(sent.changed)));
  expect(readsSince(since)).toEqual([...sent.changed].sort());
});

it.each(writes)("shows fresh figures on return after %s", async (_name, sent) => {
  const app = renderApp(sent);
  await waitFor(() => expect(shown()).toEqual(expected([])));
  viewsOpen = false;
  app.rerender();
  const since = vi.mocked(api.get).mock.calls.length;

  await act(async () => {
    await app.result.current();
  });
  expect(readsSince(since)).toEqual([]);
  viewsOpen = true;
  app.rerender();

  // The daily report has no staleTime, so every return reads it again.
  const changed = [...new Set([...sent.changed, DAILY])];
  await waitFor(() => expect(shown()).toEqual(expected(changed)));
  expect(readsSince(since)).toEqual(changed.sort());
});

it.each(writes)("discards first reads still pending after %s", async (_name, sent) => {
  const release: Array<() => void> = [];
  vi.mocked(api.get).mockImplementation((() => {
    if (release.length >= URLS.length) return read();
    const before = { data: { figure } };
    return new Promise((resolve) => release.push(() => resolve(before)));
  }) as never);
  const app = renderApp(sent);

  let done: Promise<unknown> | undefined;
  await act(async () => {
    done = app.result.current();
  });
  await act(async () => {
    release.forEach((resolve) => resolve());
    await done;
  });

  await waitFor(() => expect(shown()).toEqual(expected(sent.changed)));
});

it.each(writes)("reads nothing again when %s is rejected", async (_name, sent) => {
  const app = renderApp(sent);
  vi.mocked(api.post).mockRejectedValue(new Error("409"));
  await waitFor(() => expect(shown()).toEqual(expected([])));
  const since = vi.mocked(api.get).mock.calls.length;

  await act(async () => {
    await expect(app.result.current()).rejects.toThrow("409");
  });

  expect(shown()).toEqual(expected([]));
  expect(readsSince(since)).toEqual([]);
});

it.each([
  ["a completing period installment", periodPayment],
  ["a new period", periodCreation],
])("settles %s only after the obligations are read again", async (_name, sent) => {
  const app = renderApp(sent);
  await waitFor(() => expect(shown()).toEqual(expected([])));
  let release = () => {};
  vi.mocked(api.get).mockImplementation(((url: string) =>
    url === OBLIGATIONS
      ? new Promise((resolve) => {
          release = () => resolve({ data: { figure } });
        })
      : read()) as never);
  const settled = vi.fn();

  let done: Promise<unknown> | undefined;
  await act(async () => {
    done = app.result.current().then(settled);
  });
  expect(settled).not.toHaveBeenCalled();
  await act(async () => {
    release();
    await done;
  });

  expect(settled).toHaveBeenCalledTimes(1);
});
