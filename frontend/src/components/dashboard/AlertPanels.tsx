"use client";

import Link from "next/link";
import { ArrowRight, ListTodo, Receipt } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { buttonClassName } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { ErrorState } from "@/components/ui/ErrorState";
import { useExpenses } from "@/hooks/useExpenses";
import { useTasks } from "@/hooks/useTasks";
import { computePendingAmount, filterOpenTasks } from "@/lib/dashboard";
import { formatCurrency, formatDateShort } from "@/lib/utils";
import type { Expense } from "@/types";

/** Compact cap: the panels are a peek, not a list page. */
const VISIBLE_CAP = 2;

function PanelHeader({
  icon,
  title,
}: {
  icon: React.ReactNode;
  title: string;
}) {
  return (
    <div className="flex items-center justify-between gap-2">
      <div className="flex items-center gap-2">
        <span className="text-muted-foreground shrink-0">{icon}</span>
        <p className="text-sm font-semibold tracking-tight text-foreground">
          {title}
        </p>
      </div>
    </div>
  );
}

type ExpenseLike = Pick<Expense, "id" | "description" | "total" | "status"> & {
  payments?: Array<{ amount: number }>;
};

/** One divided line inside a panel: the panel is the only box. */
const ROW_CLASSES = "flex items-center justify-between gap-3 py-2";

function PanelLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <Link
      href={href}
      className={buttonClassName({ variant: "outline", size: "sm", className: "mt-3 self-start" })}
    >
      {children}
      <ArrowRight className="h-3 w-3" aria-hidden="true" />
    </Link>
  );
}

/** Stands in for a panel's rows until its request answers, one way or the other. */
function PanelPending({
  failed,
  message,
  onRetry,
  testId,
}: {
  failed: boolean;
  message: string;
  onRetry: () => void;
  testId: string;
}) {
  return failed ? (
    <ErrorState
      className="min-h-0 border-0 py-4 shadow-none"
      message={message}
      retryLabel="Reintentar"
      onRetry={onRetry}
    />
  ) : (
    <div className="space-y-2" aria-busy="true" data-testid={testId}>
      {[0, 1].map((row) => (
        <div key={row} className="h-8 animate-pulse rounded-md bg-muted" />
      ))}
    </div>
  );
}

/**
 * Two compact operational panels side by side. Low stock now lives in the
 * alert strip inside `TodayStats` (that strip is the Reordenar link), so it is
 * intentionally not duplicated here.
 */
export function AlertPanels() {
  const {
    data: expensesResponse,
    isError: expensesFailed,
    refetch: refetchExpenses,
  } = useExpenses({ status: "PARTIAL" });
  const {
    data: tasksResponse,
    isError: tasksFailed,
    refetch: refetchTasks,
  } = useTasks();

  const partialExpenses = (expensesResponse?.data ?? []) as ExpenseLike[];
  const openTasks = filterOpenTasks(tasksResponse?.tasks ?? [], VISIBLE_CAP);

  const totalPending = partialExpenses.reduce(
    (sum, expense) => sum + computePendingAmount(expense),
    0,
  );

  const visibleExpenses = partialExpenses.slice(0, VISIBLE_CAP);
  const hiddenExpenses = partialExpenses.length - visibleExpenses.length;

  return (
    <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
      {/* Partial expenses panel */}
      <Card className="min-w-0 flex flex-col justify-between p-4 text-foreground">
        <div>
          <PanelHeader
            icon={<Receipt className="h-4 w-4" />}
            title="Gastos por pagar"
          />
          <div className="mt-3">
            {!expensesResponse ? (
              <PanelPending
                failed={expensesFailed}
                message="No pudimos cargar los gastos por pagar."
                onRetry={() => refetchExpenses()}
                testId="pending-expenses-skeleton"
              />
            ) : partialExpenses.length === 0 ? (
              <p className="text-[13px] text-muted-foreground">Sin gastos pendientes</p>
            ) : (
              <>
                <ul className="divide-y divide-border/60">
                  {visibleExpenses.map((expense) => (
                    <li key={expense.id} className={ROW_CLASSES}>
                      <span className="min-w-0 truncate text-sm font-medium text-foreground">
                        {expense.description || "Gasto"}
                      </span>
                      <span className="shrink-0 text-[13px] font-semibold text-foreground tabular-nums">
                        {formatCurrency(computePendingAmount(expense))}
                      </span>
                    </li>
                  ))}
                </ul>
                {/* A single row is its own total. */}
                {partialExpenses.length > 1 && (
                  <div className="flex items-center justify-between gap-3 border-t border-border pt-2">
                    <span className="text-[13px] font-medium text-muted-foreground">
                      Total pendiente
                    </span>
                    <span className="text-sm font-semibold text-primary-text tabular-nums">
                      {formatCurrency(totalPending)}
                    </span>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
        {partialExpenses.length > 0 && (
          <PanelLink href="/expenses">
            {hiddenExpenses > 0 ? `Ver ${hiddenExpenses} más` : "Ver gastos"}
          </PanelLink>
        )}
      </Card>

      {/* Open tasks panel */}
      <Card className="min-w-0 flex flex-col justify-between p-4 text-foreground">
        <div>
          <PanelHeader
            icon={<ListTodo className="h-4 w-4" />}
            title="Tareas abiertas"
          />
          <div className="mt-3">
            {!tasksResponse ? (
              <PanelPending
                failed={tasksFailed}
                message="No pudimos cargar las tareas."
                onRetry={() => refetchTasks()}
                testId="open-tasks-skeleton"
              />
            ) : openTasks.length === 0 ? (
              <p className="text-[13px] text-muted-foreground">Sin tareas abiertas</p>
            ) : (
              <ul className="divide-y divide-border/60">
                {openTasks.map((task) => (
                  <li key={task.id} className={ROW_CLASSES}>
                    <span className="min-w-0 truncate text-sm font-medium text-foreground">
                      {task.title}
                    </span>
                    <div className="flex shrink-0 flex-col items-end gap-1">
                      <Badge variant={task.status === "IN_PROGRESS" ? "primary" : "warning"}>
                        {task.status === "IN_PROGRESS" ? "En progreso" : "Pendiente"}
                      </Badge>
                      {task.dueDate && (
                        <span className="text-xs text-muted-foreground">
                          {formatDateShort(task.dueDate)}
                        </span>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
        <PanelLink href="/tasks">Ver tareas</PanelLink>
      </Card>
    </div>
  );
}
