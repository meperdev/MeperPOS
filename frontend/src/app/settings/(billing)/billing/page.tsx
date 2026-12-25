"use client";

import { useState } from "react";
import { useAuth } from "@/contexts/AuthContext";
import { usePlanLimits } from "@/hooks/usePlanLimits";
import {
  useBillingStatus,
  useBillingPayments,
  useRegisterPayment,
} from "@/hooks/useBilling";
import { Button } from "@/components/ui/Button";
import { Select } from "@/components/ui/Select";
import { Input } from "@/components/ui/Input";
import { Badge } from "@/components/ui/Badge";
import { SettingsCard } from "../../_components/SettingsCard";
import { PageHeader } from "@/components/ui/PageHeader";
import { LoadingState } from "@/components/ui/LoadingState";
import { ErrorState } from "@/components/ui/ErrorState";
import {
  cn,
  formatCalendarDayShort,
  formatCurrency,
  formatDate,
  getBogotaDateInputValue,
} from "@/lib/utils";
import { useToast } from "@/contexts/ToastContext";
import { getApiErrorMessage } from "@/lib/api";
import {
  CreditCard,
  TrendingUp,
  AlertTriangle,
  AlertCircle,
  Users,
  Package,
  UserCircle,
  Building2,
  Store,
  Calendar,
  Shield,
  CheckCircle2,
  XCircle,
  Clock,
} from "lucide-react";

const typeLabels: Record<string, string> = {
  users: "Usuarios",
  products: "Productos",
  customers: "Clientes",
  cashRegisters: "Cajas",
  locations: "Sedes",
};

const typeIcons: Record<string, React.ReactNode> = {
  users: <Users className="w-4 h-4" />,
  products: <Package className="w-4 h-4" />,
  customers: <UserCircle className="w-4 h-4" />,
  cashRegisters: <Store className="w-4 h-4" />,
  locations: <Building2 className="w-4 h-4" />,
};

const statusConfig: Record<
  string,
  { label: string; variant: "default" | "success" | "warning" | "danger"; icon: React.ReactNode }
> = {
  TRIAL: { label: "Prueba", variant: "warning", icon: <Clock className="w-3.5 h-3.5" /> },
  ACTIVE: { label: "Activo", variant: "success", icon: <CheckCircle2 className="w-3.5 h-3.5" /> },
  PAST_DUE: { label: "Vencido", variant: "danger", icon: <AlertCircle className="w-3.5 h-3.5" /> },
  SUSPENDED: { label: "Suspendido", variant: "danger", icon: <XCircle className="w-3.5 h-3.5" /> },
};

const planConfig: Record<string, { label: string; color: string }> = {
  BASIC: { label: "Básico", color: "text-foreground" },
  PRO: { label: "Profesional", color: "text-accent" },
};

const toDateInputValue = (value: string) => value.slice(0, 10);

const addOneMonth = (dateInput: string) => {
  const [year, month, day] = dateInput.split("-").map(Number);
  const lastDayOfNextMonth = new Date(year, month + 1, 0).getDate();
  const clampedDay = Math.min(day, lastDayOfNextMonth);
  const result = new Date(year, month, clampedDay);
  const pad = (part: number) => String(part).padStart(2, "0");
  return `${result.getFullYear()}-${pad(result.getMonth() + 1)}-${pad(result.getDate())}`;
};

// Covered period prefill (S3): starts today, or at paidUntil when the
// organization already paid past today, and ends one month later.
const defaultCoveredPeriod = (paidUntil?: string | null) => {
  const today = getBogotaDateInputValue();
  const periodStart =
    paidUntil && toDateInputValue(paidUntil) > today
      ? toDateInputValue(paidUntil)
      : today;
  return { periodStart, periodEnd: addOneMonth(periodStart) };
};

const newIdempotencyKey = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;

export default function BillingSettingsPage() {
  const { user } = useAuth();
  const toast = useToast();
  const {
    data: planLimits,
    isLoading: limitsLoading,
    isError: isLimitsError,
    refetch: refetchLimits,
  } = usePlanLimits();
  const {
    data: billingStatus,
    isLoading: statusLoading,
    refetch: refetchStatus,
  } = useBillingStatus();
  const {
    data: payments,
    isLoading: paymentsLoading,
    isError: isPaymentsError,
    refetch: refetchPayments,
  } = useBillingPayments();
  const registerPayment = useRegisterPayment();

  const [showPaymentForm, setShowPaymentForm] = useState(false);
  const [paymentForm, setPaymentForm] = useState({
    amount: "",
    method: "CASH" as "CASH" | "CARD" | "TRANSFER",
    date: getBogotaDateInputValue(),
    ...defaultCoveredPeriod(null),
  });
  // One idempotency key per submitted payload: reused only when the exact
  // same payment is retried after a failure, replaced as soon as any field
  // changes, and cleared once the payment is stored (S-04).
  const [paymentAttempt, setPaymentAttempt] = useState<{
    key: string;
    payload: string;
  } | null>(null);

  const isSuperAdmin = user?.role === "SUPER_ADMIN";

  const downgradeFlags = billingStatus?.settings?.downgradeFlags as
    | {
        usersOverLimit?: boolean;
        productsOverLimit?: boolean;
        customersOverLimit?: boolean;
        cashRegistersDisabled?: string[];
      }
    | undefined;

  // S5/S-07: the banner appears only on the current BASIC plan and only when
  // a downgrade flag is actually set; stale flags on PRO stay hidden.
  const hasDowngradeFlags = Boolean(
    downgradeFlags &&
      (downgradeFlags.usersOverLimit ||
        downgradeFlags.productsOverLimit ||
        downgradeFlags.customersOverLimit ||
        (Array.isArray(downgradeFlags.cashRegistersDisabled) &&
          downgradeFlags.cashRegistersDisabled.length > 0)),
  );
  const showDowngradeBanner =
    billingStatus?.plan === "BASIC" && hasDowngradeFlags;

  const handleTogglePaymentForm = () => {
    if (!showPaymentForm) {
      setPaymentForm((form) => ({
        ...form,
        ...defaultCoveredPeriod(billingStatus?.paidUntil),
      }));
    }
    setPaymentAttempt(null);
    setShowPaymentForm((s) => !s);
  };

  const handleRegisterPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!billingStatus?.id) return;
    const amount = Number(paymentForm.amount);
    if (!Number.isFinite(amount) || amount <= 0) {
      toast.error("El monto debe ser mayor que cero");
      return;
    }
    if (
      !paymentForm.periodStart ||
      !paymentForm.periodEnd ||
      paymentForm.periodEnd <= paymentForm.periodStart
    ) {
      toast.error("El periodo cubierto no es válido");
      return;
    }
    const payment = {
      organizationId: billingStatus.id,
      amount,
      method: paymentForm.method,
      date: paymentForm.date,
      status: "PAID" as const,
      periodStart: paymentForm.periodStart,
      periodEnd: paymentForm.periodEnd,
    };
    const payload = JSON.stringify(payment);
    const idempotencyKey =
      paymentAttempt?.payload === payload ? paymentAttempt.key : newIdempotencyKey();
    setPaymentAttempt({ key: idempotencyKey, payload });
    try {
      await registerPayment.mutateAsync({ ...payment, idempotencyKey });
      toast.success("Pago registrado correctamente");
      setShowPaymentForm(false);
      setPaymentAttempt(null);
      setPaymentForm({
        amount: "",
        method: "CASH",
        date: getBogotaDateInputValue(),
        ...defaultCoveredPeriod(billingStatus.paidUntil),
      });
    } catch (error) {
      // The attempt stays in place so a retry of this same payload returns
      // the first record instead of duplicating it; an edited payload gets a
      // new key so the service never confirms values it did not store.
      toast.error(getApiErrorMessage(error, "No se pudo registrar el pago"));
    }
  };

  const pageHeader = (actions?: React.ReactNode) => (
    <PageHeader
      title="Suscripción"
      subtitle="Plan, límites de uso e historial de pagos"
      actions={actions}
    />
  );

  // Only the subscription holds the page back: plan limits are shared with the
  // layout banner and load inside their own card.
  if (statusLoading) {
    return (
      <div className="space-y-4">
        {pageHeader()}
        <LoadingState icon={<CreditCard className="w-4 h-4 text-muted-foreground" />} message="Cargando información de suscripción…" />
      </div>
    );
  }

  if (!billingStatus) {
    return (
      <div className="space-y-4">
        {pageHeader()}
        <ErrorState
          message="No se pudo cargar la información de facturación."
          retryLabel="Reintentar"
          onRetry={refetchStatus}
        />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {pageHeader(
        isSuperAdmin ? (
          <Button onClick={handleTogglePaymentForm} className="w-full sm:w-auto">
            {showPaymentForm ? "Cancelar" : "Registrar pago"}
          </Button>
        ) : undefined,
      )}

      {/* Plan and limits beside the payment history when the column has room
          for both, so no card stretches across the whole shell. */}
      <div className="@container">
        <div className="grid items-start gap-4 @4xl:grid-cols-2">
          <div className="space-y-4">
          {/* Plan Card */}
          <SettingsCard title="Plan actual" icon={<Shield className="w-4 h-4" />}>
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="text-[13px] font-medium text-muted-foreground">Plan</p>
                  <p
                    className={cn(
                      "mt-0.5 text-base sm:text-lg font-semibold tracking-tight",
                      planConfig[billingStatus.plan]?.color,
                    )}
                  >
                    {planConfig[billingStatus.plan]?.label ?? billingStatus.plan}
                  </p>
                </div>
                <div className="text-right">
                  <p className="text-[13px] font-medium text-muted-foreground">Estado</p>
                  <Badge
                    variant={statusConfig[billingStatus.status].variant}
                    dot
                    className="mt-1"
                  >
                    {statusConfig[billingStatus.status].label}
                  </Badge>
                </div>
              </div>

              {billingStatus?.trialEndsAt && (
                <div className="flex items-center gap-2 text-[13px] text-muted-foreground">
                  <Calendar className="w-3.5 h-3.5 shrink-0" />
                  <span>
                    Fin de prueba:{" "}
                    <span className="font-semibold text-foreground">
                      {formatDate(billingStatus.trialEndsAt)}
                    </span>
                  </span>
                </div>
              )}

              <div className="flex items-center gap-2 text-[13px] text-muted-foreground">
                <CreditCard className="w-3.5 h-3.5 shrink-0" />
                <span>
                  Precio del plan:{" "}
                  <span className="font-semibold text-foreground">
                    {billingStatus.planPrice != null
                      ? formatCurrency(billingStatus.planPrice)
                      : "Por definir"}
                  </span>
                </span>
              </div>
            </div>
          </SettingsCard>

          {/* Downgrade Banner: only on BASIC with a flag actually set (S5) */}
          {showDowngradeBanner && downgradeFlags && (
            <div className="rounded-xl border border-warning/30 bg-warning/10 p-4 space-y-2">
              <div className="flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-warning-text shrink-0" />
                <h3 className="text-sm font-semibold text-warning-text">
                  Ajuste de plan requerido
                </h3>
              </div>
              <div className="space-y-2">
                <p className="text-[13px] text-warning-text">
                  Tu plan cambió a <span className="font-semibold">Básico</span> y algunos recursos exceden los nuevos límites:
                </p>
                <ul className="text-[13px] text-warning-text space-y-1 list-disc list-inside">
                  {downgradeFlags.usersOverLimit && <li>Usuarios sobre el límite</li>}
                  {downgradeFlags.productsOverLimit && <li>Productos sobre el límite</li>}
                  {downgradeFlags.customersOverLimit && <li>Clientes sobre el límite</li>}
                  {Array.isArray(downgradeFlags.cashRegistersDisabled) &&
                    downgradeFlags.cashRegistersDisabled.length > 0 && (
                      <li>
                        {downgradeFlags.cashRegistersDisabled.length} caja(s) excedentes deshabilitadas; se reactivarán al volver al plan Profesional
                      </li>
                    )}
                </ul>
              </div>
            </div>
          )}

          {/* Limits Card */}
          <SettingsCard title="Uso y límites" icon={<TrendingUp className="w-4 h-4" />}>
            <div className="space-y-3">
              {limitsLoading && !planLimits ? (
                <p className="text-[13px] text-muted-foreground">Cargando límites…</p>
              ) : isLimitsError && !planLimits ? (
                <ErrorState
                  message="No se pudo cargar los límites del plan."
                  retryLabel="Reintentar"
                  onRetry={refetchLimits}
                  className="min-h-0"
                />
              ) : (
                planLimits?.limits.map((limit) => {
                  const pct = limit.limit > 0 ? (limit.current / limit.limit) * 100 : 0;
                  const isUnlimited = limit.limit === -1;
                  // The API reports `exceeded` from `current >= limit` so the guard can
                  // block the next creation; presentation separates "no capacity left"
                  // from "past the limit".
                  const isOverLimit = !isUnlimited && limit.current > limit.limit;
                  const isAtLimit = !isUnlimited && !isOverLimit && limit.current === limit.limit;
                  const isWarning =
                    !isUnlimited &&
                    !isOverLimit &&
                    !isAtLimit &&
                    limit.current >= limit.warningAt;

                  return (
                    <div key={limit.type} className="space-y-1.5">
                      <div className="flex items-center justify-between text-[13px]">
                        <span className="flex items-center gap-1.5 text-foreground">
                          <span className="text-muted-foreground [&_svg]:w-3.5 [&_svg]:h-3.5">
                            {typeIcons[limit.type]}
                          </span>
                          {typeLabels[limit.type]}
                        </span>
                        <span className="text-[13px] tabular-nums">
                          {isUnlimited ? (
                            <span className="text-muted-foreground">Ilimitado</span>
                          ) : (
                            <span
                              className={cn(
                                "text-foreground",
                                isOverLimit && "text-danger-text font-semibold",
                                (isAtLimit || isWarning) && "text-warning-text font-semibold"
                              )}
                            >
                              {limit.current} / {limit.limit}
                            </span>
                          )}
                        </span>
                      </div>
                      {!isUnlimited && (
                        <div className="h-2 rounded-sm bg-muted/60 overflow-hidden">
                          <div
                            className={cn(
                              "h-full rounded-sm transition-[width] duration-150",
                              isOverLimit
                                ? "bg-danger"
                                : isAtLimit || isWarning
                                ? "bg-warning"
                                : "bg-foreground/80"
                            )}
                            style={{ width: `${Math.min(pct, 100)}%` }}
                          />
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </SettingsCard>
          </div>

          {/* Payments History */}
          <SettingsCard
            title="Historial de pagos"
            icon={<CreditCard className="w-4 h-4" />}
          >
            {showPaymentForm && isSuperAdmin && (
              <div className="mb-4 rounded-lg bg-muted/40 p-4">
                <form onSubmit={handleRegisterPayment} className="space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <Input
                      label="Monto (COP)"
                      // The form opens far from the header button on a phone.
                      autoFocus
                      type="number"
                      min={0.01}
                      step="any"
                      required
                      value={paymentForm.amount}
                      onChange={(e) =>
                        setPaymentForm({ ...paymentForm, amount: e.target.value })
                      }
                    />
                    <Select
                      label="Método"
                      value={paymentForm.method}
                      onChange={(value) =>
                        setPaymentForm({
                          ...paymentForm,
                          method: value as "CASH" | "CARD" | "TRANSFER",
                        })
                      }
                      options={[
                        { value: "CASH", label: "Efectivo" },
                        { value: "CARD", label: "Tarjeta" },
                        { value: "TRANSFER", label: "Transferencia" },
                      ]}
                    />
                    <Input
                      label="Fecha"
                      type="date"
                      required
                      value={paymentForm.date}
                      onChange={(e) =>
                        setPaymentForm({ ...paymentForm, date: e.target.value })
                      }
                    />
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <Input
                      label="Inicio del periodo"
                      type="date"
                      required
                      value={paymentForm.periodStart}
                      onChange={(e) =>
                        setPaymentForm({
                          ...paymentForm,
                          periodStart: e.target.value,
                        })
                      }
                    />
                    <Input
                      label="Fin del periodo"
                      type="date"
                      required
                      value={paymentForm.periodEnd}
                      onChange={(e) =>
                        setPaymentForm({
                          ...paymentForm,
                          periodEnd: e.target.value,
                        })
                      }
                    />
                  </div>
                  <div className="flex justify-end">
                    <Button type="submit" loading={registerPayment.isPending} size="sm">
                      Guardar pago
                    </Button>
                  </div>
                </form>
              </div>
            )}

            {paymentsLoading ? (
              <p className="text-[13px] text-muted-foreground">Cargando pagos…</p>
            ) : isPaymentsError && !payments ? (
              <ErrorState
                message="No se pudo cargar el historial de pagos."
                retryLabel="Reintentar"
                onRetry={refetchPayments}
                className="min-h-0"
              />
            ) : !payments ? null : payments.length === 0 ? (
              <p className="text-[13px] text-muted-foreground text-center py-4">
                No hay pagos registrados.
              </p>
            ) : (
              <ul className="divide-y divide-border/60">
                {payments.map((payment) => (
                  <li
                    key={payment.id}
                    className="flex items-center justify-between gap-3 py-2.5 first:pt-0 last:pb-0"
                  >
                    <div>
                      <p className="text-[13px] font-semibold text-foreground tabular-nums">
                        {formatCurrency(Number(payment.amount))}
                      </p>
                      <p className="text-[13px] text-muted-foreground">
                        {formatCalendarDayShort(payment.date)}
                      </p>
                    </div>
                    <Badge
                      dot
                      variant={
                        payment.status === "PAID"
                          ? "success"
                          : payment.status === "PENDING"
                          ? "warning"
                          : "danger"
                      }
                    >
                      {payment.status === "PAID"
                        ? "Pagado"
                        : payment.status === "PENDING"
                        ? "Pendiente"
                        : "Fallido"}
                    </Badge>
                  </li>
                ))}
              </ul>
            )}
          </SettingsCard>
        </div>
      </div>
    </div>
  );
}
