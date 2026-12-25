"use client";

import {
  CalendarDays,
  Pencil,
  Plus,
  ReceiptText,
  RefreshCw,
  Undo2,
} from "lucide-react";
import { Card } from "@/components/ui/Card";
import { RowActions, type RowActionItem } from "@/components/ui/RowActions";
import { SettledStamp } from "@/components/ui/SettledStamp";
import { StatusBadge } from "@/components/ui/StatusBadge";
import { cn, toFiniteNumber } from "@/lib/utils";
import type {
  PayrollInstallment,
  PayrollObligation,
} from "@/hooks/usePayroll";
import { payrollDate, payrollDateShort, payrollMoney } from "./format";
import { PAYMENT_METHODS } from "./PayrollForm";

const KIND_LABELS: Record<PayrollObligation["kind"], string> = {
  FIXED_PERIOD: "Pago fijo",
  SHIFT_GROUP: "Pago por jornadas",
};

// The stored expense decision is a third axis of the payment, not a state: it
// says what happens to the cash expense when the payment becomes complete.
function expenseLabel(obligation: PayrollObligation): string {
  if (obligation.expenseEnabled === null) return "Gasto al completar: Sin definir";
  if (!obligation.expenseEnabled) return "Gasto al completar: No";
  return obligation.selectedExpenseDate
    ? `Gasto al completar: Sí · ${payrollDateShort(obligation.selectedExpenseDate)}`
    : "Gasto al completar: Sí";
}

/**
 * The day of the latest abono, for the settled strip. Installment days are
 * calendar days (`@db.Date`), so they read through the payroll formatter like
 * the period and every row below. Display only: the server owns the money.
 */
function latestInstallmentDate(
  installments: PayrollInstallment[],
): string | null {
  const latest = installments.reduce<string | null>((current, installment) => {
    const day = installment.outflow?.date;
    if (!day) return current;
    if (!current) return day;
    return day.slice(0, 10) > current.slice(0, 10) ? day : current;
  }, null);
  return latest ? payrollDateShort(latest) : null;
}

function MoneyFact({
  label,
  value,
  testId,
  valueClassName,
}: {
  label: string;
  value: string;
  testId: string;
  valueClassName?: string;
}) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-1.5">
      <dt className="text-[13px] font-medium text-muted-foreground">{label}</dt>
      <dd
        data-testid={testId}
        className={cn(
          "whitespace-nowrap text-[13px] font-semibold text-foreground tabular-nums",
          valueClassName,
        )}
      >
        {value}
      </dd>
    </div>
  );
}

/**
 * One payroll obligation as a card: who and what kind, the server's own money
 * summary behind a progress bar, and the cash history. Every action the payment
 * allows lives in a single overflow menu whose entries change with its state.
 */
export interface ObligationActionHandlers {
  onRegisterInstallment: (obligation: PayrollObligation) => void;
  onCorrectInstallment: (obligation: PayrollObligation) => void;
  onRegisterCashReturn: (
    obligation: PayrollObligation,
    installment: PayrollInstallment,
  ) => void;
  onReplacePayment: (obligation: PayrollObligation) => void;
}

/** The card and the table row offer exactly the same actions. */
export function buildObligationActions(
  obligation: PayrollObligation,
  handlers: ObligationActionHandlers,
): RowActionItem[] {
  const completed = obligation.summary.status === "completed";
  const canCorrect =
    obligation.kind === "FIXED_PERIOD" && obligation.installments.length > 0;
  const actions: RowActionItem[] = [];
  if (!completed) {
    actions.push({
      label: "Registrar abono",
      icon: <Plus className="h-3.5 w-3.5" aria-hidden="true" />,
      onSelect: () => handlers.onRegisterInstallment(obligation),
    });
    if (canCorrect) {
      actions.push({
        label: "Corregir abono",
        icon: <Pencil className="h-3.5 w-3.5" aria-hidden="true" />,
        onSelect: () => handlers.onCorrectInstallment(obligation),
      });
    }
  } else {
    // A return covers exactly one complete installment, so the menu names the
    // installment it would return instead of offering an ambiguous "devolución".
    for (const installment of obligation.installments) {
      if (installment.cashReturn) continue;
      actions.push({
        label: "Registrar devolución",
        hint: `${payrollDateShort(installment.outflow.date)} · ${payrollMoney(installment.outflow.amount)}`,
        icon: <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />,
        onSelect: () => handlers.onRegisterCashReturn(obligation, installment),
      });
    }
    // S6/S7: only a COMPLETED payment can be replaced, and only by referencing
    // the installments it already paid — a payment with no installment has no
    // cash to reference.
    if (obligation.installments.length > 0) {
      actions.push({
        label: "Reemplazar pago",
        hint: "Nuevo pago con los abonos que siguen válidos",
        icon: <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />,
        onSelect: () => handlers.onReplacePayment(obligation),
      });
    }
  }

  return actions;
}

export function ObligationCard({
  obligation,
  employeeName,
  onRegisterInstallment,
  onCorrectInstallment,
  onRegisterCashReturn,
  onReplacePayment,
}: {
  obligation: PayrollObligation;
  employeeName: string;
  onRegisterInstallment: (obligation: PayrollObligation) => void;
  onCorrectInstallment: (obligation: PayrollObligation) => void;
  onRegisterCashReturn: (
    obligation: PayrollObligation,
    installment: PayrollInstallment,
  ) => void;
  onReplacePayment: (obligation: PayrollObligation) => void;
}) {
  const completed = obligation.summary.status === "completed";
  const total = toFiniteNumber(obligation.summary.total);
  const paid = toFiniteNumber(obligation.summary.paid);
  const progress =
    total > 0 ? Math.min(100, Math.max(0, Math.round((paid / total) * 100))) : 0;
  const paidOn = latestInstallmentDate(obligation.installments);
  const hasBalance = toFiniteNumber(obligation.summary.balance) > 0;

  const actions = buildObligationActions(obligation, {
    onRegisterInstallment,
    onCorrectInstallment,
    onRegisterCashReturn,
    onReplacePayment,
  });

  const period =
    obligation.kind === "FIXED_PERIOD" &&
    obligation.periodStart &&
    obligation.periodEnd
      ? `${payrollDateShort(obligation.periodStart)} – ${payrollDateShort(obligation.periodEnd)}`
      : `${obligation.shiftMemberships.length} ${
          obligation.shiftMemberships.length === 1 ? "jornada" : "jornadas"
        }`;

  return (
    <Card className="flex h-full flex-col">
      {/* The name has the row to itself but for the menu, so it stays whole in
          the narrowest card. */}
      <div className="p-4 pb-3">
        <div className="flex items-start justify-between gap-2">
          <h2 className="min-w-0 break-words text-sm font-semibold leading-tight text-foreground">
            {employeeName}
          </h2>
          {actions.length > 0 && (
            <RowActions
              className="-mr-2 -mt-2 shrink-0"
              label={`Acciones de ${employeeName}`}
              items={actions}
              menuOffset={6}
            />
          )}
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
          <p className="text-[13px] font-medium text-muted-foreground">
            {KIND_LABELS[obligation.kind]}
          </p>
          {/* The stamp already says a completed one is paid. */}
          {!completed && <StatusBadge domain="payroll" status="PENDING" />}
        </div>
      </div>

      <div className="flex flex-1 flex-col gap-3 px-4 pb-4">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-muted-foreground">
          <span className="inline-flex min-w-0 items-center gap-1">
            <CalendarDays className="h-3 w-3 shrink-0" aria-hidden="true" />
            <span className="truncate">{period}</span>
          </span>
          <span className="inline-flex min-w-0 items-center gap-1">
            <ReceiptText className="h-3 w-3 shrink-0" aria-hidden="true" />
            <span className="truncate">{expenseLabel(obligation)}</span>
          </span>
        </div>

        {/* Paid so far against the agreed total; the bar reads at a glance what
            the money triple then states exactly, like the loan card. A completed
            payment carries the stamp instead. */}
        {!completed && (
          <div>
            <div
              role="progressbar"
              aria-label={`Pagado de ${employeeName}`}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={progress}
              className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
            >
              <div
                data-testid="payroll-progress-fill"
                className="h-full rounded-full bg-primary transition-[width] duration-300"
                style={{ width: `${progress}%` }}
              />
            </div>
            <p className="mt-1.5 text-xs text-muted-foreground tabular-nums">
              Pagado {progress}%
            </p>
          </div>
        )}

        {completed && (
          <div className="flex flex-wrap items-center justify-between gap-x-2 border-y border-border/50 py-2">
            <div className="flex-1 basis-28">
              <p className="text-xs text-muted-foreground">Total pagado</p>
              <p
                data-testid={`summary-paid-${obligation.id}`}
                className="whitespace-nowrap text-base font-semibold text-foreground tabular-nums"
              >
                {payrollMoney(obligation.summary.paid)}
              </p>
              {paidOn && (
                <p className="mt-0.5 text-xs text-muted-foreground">El {paidOn}</p>
              )}
            </div>
            <SettledStamp testId="payroll-settled-line" label="Pagado" className="-mr-1" />
          </div>
        )}

        {/* Paid in full, the three would say one amount twice and a zero. */}
        {(!completed || paid !== total || hasBalance) && (
          <dl className="divide-y divide-border/50 border-y border-border/50">
            <MoneyFact
              label="Total"
              value={payrollMoney(obligation.summary.total)}
              testId={`summary-total-${obligation.id}`}
            />
            <MoneyFact
              label="Pagado"
              value={payrollMoney(obligation.summary.paid)}
              testId={`summary-paid-${obligation.id}`}
            />
            <MoneyFact
              label="Saldo"
              value={payrollMoney(obligation.summary.balance)}
              testId={`summary-balance-${obligation.id}`}
              valueClassName={
                hasBalance ? "text-warning-text" : "text-muted-foreground"
              }
            />
          </dl>
        )}

        <div className="space-y-1.5">
          <h3 className="text-[13px] font-medium text-muted-foreground">
            Abonos
          </h3>
          {obligation.installments.length ? (
            <ul className="divide-y divide-border/50">
              {obligation.installments.map((installment) => (
                <li
                  key={installment.id}
                  className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 py-1.5"
                >
                  <span className="text-[13px] text-foreground tabular-nums">
                    {payrollDate(installment.outflow.date)} ·{" "}
                    {PAYMENT_METHODS[installment.outflow.method]} ·{" "}
                    {payrollMoney(installment.outflow.amount)}
                  </span>
                  {/* A returned installment keeps its cash row and shows the real
                      day and method the money came back by; it never offers a
                      second return. */}
                  {installment.cashReturn && (
                    <span className="text-[13px] font-medium text-muted-foreground">
                      Devuelto el {payrollDate(installment.cashReturn.returnDate)}{" "}
                      · {PAYMENT_METHODS[installment.cashReturn.returnMethod]}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-[13px] text-muted-foreground">Sin abonos</p>
          )}
        </div>
      </div>
    </Card>
  );
}
