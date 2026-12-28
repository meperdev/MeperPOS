"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Image from "next/image";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { CurrencyInput } from "@/components/ui/CurrencyInput";
import { Badge } from "@/components/ui/Badge";
import {
  CreditCard,
  DollarSign,
  Smartphone,
  Split,
  Check,
  Package,
  Trash2,
  Plus,
  User,
} from "lucide-react";
import { CURRENCY, LOCALE } from "@/lib/constants";
import { toCheckoutCents } from "@/lib/pos-checkout-money";
import { formatCurrency } from "@/lib/utils";
import {
  balanceTenders,
  realTenders,
  restFor,
  restTaker,
  type PaymentMethod,
  type PaymentType,
} from "./tenders";

const formatCheckoutAmount = new Intl.NumberFormat(LOCALE, {
  style: "currency",
  currency: CURRENCY,
  minimumFractionDigits: 0,
  maximumFractionDigits: 2,
}).format;

const METHODS: Record<PaymentType, { label: string; Icon: typeof CreditCard }> = {
  CASH: { label: "Efectivo", Icon: DollarSign },
  CARD: { label: "Tarjeta", Icon: CreditCard },
  TRANSFER: { label: "Transferencia", Icon: Smartphone },
};
const METHOD_TYPES = Object.keys(METHODS) as PaymentType[];
const QUICK_CASH_AMOUNTS = [10000, 20000, 50000, 100000];

interface CartItem {
  productId: string;
  product: {
    id: string;
    name: string;
    imageUrl: string | null;
    salePrice: number;
  };
  quantity: number;
  unitPrice: number;
  discountAmount: number;
  discountPercent?: number;
  availableStock: number;
}

interface PaymentConfirmationModalProps {
  isOpen: boolean;
  onClose: () => void;
  onConfirm: () => void;
  cart: CartItem[];
  /** Display figures: list prices before any discount, and every discount taken off them. */
  subtotal: number;
  discountTotal: number;
  taxAmount: number;
  total: number;
  selectedMethod: PaymentType;
  paymentMethods: PaymentMethod[];
  onPaymentMethodChange: (methods: PaymentMethod[]) => void;
  loading?: boolean;
  customerName?: string;
  saleNumber?: number;
}

export function PaymentConfirmationModal({
  isOpen,
  onClose,
  onConfirm,
  cart,
  subtotal,
  discountTotal,
  taxAmount,
  total,
  selectedMethod,
  paymentMethods,
  onPaymentMethodChange,
  loading = false,
  customerName = "Sin cliente",
  saleNumber,
}: PaymentConfirmationModalProps) {
  const methods = useMemo(() => {
    if (paymentMethods.length > 0) {
      return paymentMethods;
    }

    return [{ type: selectedMethod, amount: selectedMethod === "CASH" ? 0 : total }];
  }, [paymentMethods, selectedMethod, total]);

  // The amounts somebody wrote. The dialog never changes them; the rest of the
  // total goes to a method that is not here.
  const [written, setWritten] = useState<ReadonlySet<PaymentType>>(new Set());
  const rowsRef = useRef<HTMLUListElement>(null);
  const focusNext = useRef<PaymentType | null>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);

  // F9 presses "Confirmar pago", so the key can never do what the button would
  // refuse. Not Enter: a reader too slow to be recognised would charge with a
  // barcode as the amount.
  useEffect(() => {
    if (!isOpen) return;
    const confirm = (event: KeyboardEvent) => {
      if (event.key !== "F9" || event.repeat) return;
      const button = confirmRef.current;
      // A dialog opened over this one (the command palette) keeps its keys.
      const dialog = event.target instanceof Element ? event.target.closest('[role="dialog"]') : null;
      if (!button || (dialog && !dialog.contains(button))) return;
      event.preventDefault();
      button.click();
    };
    window.addEventListener("keydown", confirm);
    return () => window.removeEventListener("keydown", confirm);
  }, [isOpen]);

  // A method just added is the one the cashier is about to fill in.
  useEffect(() => {
    if (!focusNext.current) return;
    const input = rowsRef.current?.querySelector<HTMLInputElement>(
      `[data-method="${focusNext.current}"] input`,
    );
    focusNext.current = null;
    input?.focus();
    input?.select();
  }, [methods]);

  const totalCents = toCheckoutCents(total);
  const tenders = realTenders(methods);
  const paidCents = tenders.reduce(
    (sum, method) => sum + toCheckoutCents(method.amount),
    0,
  );
  const overpaidCents = paidCents - totalCents;
  const remainingCents = Math.max(0, -overpaidCents);
  const remaining = remainingCents / 100;

  // Mirrors SalesService.create: only cash can return change, and on a
  // positive total card and transfer together must stay below it (S49).
  const nonCashCents = tenders.reduce(
    (sum, method) =>
      method.type === "CASH" ? sum : sum + toCheckoutCents(method.amount),
    0,
  );
  const paymentProblem =
    overpaidCents <= 0
      ? null
      : !tenders.some((method) => method.type === "CASH")
        ? "Las tarjetas y transferencias no dan cambio"
        : (totalCents > 0
              ? nonCashCents >= totalCents
              : nonCashCents > 0)
          ? "Sobra un pago: con los demás métodos ya se cubre el total"
          : null;
  const change = overpaidCents > 0 && !paymentProblem ? overpaidCents / 100 : 0;
  const canConfirm = remainingCents === 0 && !paymentProblem && paidCents > 0;

  const mixed = methods.length > 1;
  const taker = mixed && written.size > 0 ? restTaker(methods, written) : undefined;
  const isMixedPayment = tenders.length > 1;
  const Kind = METHODS[tenders[0].type];

  const commit = (nextMethods: PaymentMethod[], nextWritten: ReadonlySet<PaymentType>) => {
    setWritten(nextWritten);
    onPaymentMethodChange(nextMethods);
  };

  const withAmount = (type: PaymentType, amount: number) =>
    methods.map((method) => (method.type === type ? { ...method, amount } : method));

  /** An amount written by hand: it stays, and the rest moves to another method. */
  const writeAmount = (type: PaymentType, raw: number) => {
    const amount = Number.isFinite(raw) ? Math.max(0, raw) : 0;
    const nextWritten = new Set(written).add(type);
    commit(balanceTenders(withAmount(type, amount), nextWritten, totalCents), nextWritten);
  };

  /** Hands this method whatever the others leave, and lets it follow them again. */
  const takeRest = (type: PaymentType) => {
    const nextWritten = new Set(written);
    nextWritten.delete(type);
    commit(withAmount(type, restFor(type, methods, totalCents) / 100), nextWritten);
  };

  const addMethod = (type: PaymentType) => {
    if (methods.some((method) => method.type === type)) return;
    focusNext.current = type;
    commit([...methods, { type, amount: remaining }], written);
  };

  const removeMethod = (type: PaymentType) => {
    if (!mixed) return;
    const nextWritten = new Set(written);
    nextWritten.delete(type);
    commit(
      balanceTenders(
        methods.filter((method) => method.type !== type),
        nextWritten,
        totalCents,
      ),
      nextWritten,
    );
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="Confirmar pago"
      size="xl"
      footer={
        <div className="grid grid-cols-2 gap-3 lg:ml-auto lg:w-1/2 lg:pl-3">
          <Button variant="secondary" onClick={onClose} className="h-11 sm:h-11" disabled={loading}>
            Volver
          </Button>
          <Button
            ref={confirmRef}
            aria-keyshortcuts="F9"
            onClick={onConfirm}
            className="h-11 text-sm sm:h-11"
            disabled={!canConfirm || loading}
            loading={loading}
          >
            <Check className="h-4 w-4" aria-hidden="true" />
            Confirmar pago
            <kbd
              aria-hidden="true"
              className="hidden shrink-0 items-center rounded border border-border/70 bg-background px-1.5 py-0.5 id-text text-xs font-medium text-muted-foreground lg:inline-flex"
            >
              F9
            </kbd>
          </Button>
        </div>
      }
    >
      <div className="grid grid-cols-1 gap-x-6 gap-y-5 lg:grid-cols-2">
        <section className="min-w-0">
          <h3 className="text-sm font-semibold text-foreground">Métodos de pago</h3>
          <ul ref={rowsRef} className="mt-3 space-y-2">
            {methods.map(({ type, amount }) => {
              const { label, Icon } = METHODS[type];
              const restCents = restFor(type, methods, totalCents);
              // Every amount was written and they do not match: this one can fix it.
              const canFix =
                mixed &&
                !taker &&
                (remainingCents > 0 || paymentProblem !== null) &&
                restCents > 0 &&
                restCents !== toCheckoutCents(amount);

              return (
                <li
                  key={type}
                  data-method={type}
                  className="rounded-lg border border-border bg-background px-3 py-2"
                >
                  <div className="flex items-center gap-2">
                    <Icon className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-semibold text-foreground">{label}</p>
                      {type === taker && (
                        <p className="text-xs text-muted-foreground">Toma el resto</p>
                      )}
                    </div>
                    <div className="w-36 shrink-0 [&_input]:text-right [&_label]:sr-only sm:w-44">
                      <CurrencyInput
                        decimals
                        label={`Importe en ${label}`}
                        value={amount === 0 ? "" : String(amount)}
                        onChange={(raw) => writeAmount(type, Number(raw))}
                      />
                    </div>
                    {mixed && (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="h-9 w-9 shrink-0 p-0"
                        onClick={() => removeMethod(type)}
                        aria-label={`Quitar ${label}`}
                      >
                        <Trash2 className="h-4 w-4 text-danger-text" />
                      </Button>
                    )}
                  </div>
                  {canFix && (
                    <div className="mt-1.5 flex justify-end">
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        className="tabular-nums"
                        onClick={() => takeRest(type)}
                        aria-label={`Poner ${formatCheckoutAmount(restCents / 100)} en ${label}`}
                      >
                        Poner {formatCheckoutAmount(restCents / 100)}
                      </Button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>

          {methods.length < METHOD_TYPES.length && (
            <div className="mt-2 flex flex-wrap items-center gap-2">
              {METHOD_TYPES.filter(
                (type) => !methods.some((method) => method.type === type),
              ).map((type) => (
                <Button
                  key={type}
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={() => addMethod(type)}
                  aria-label={`Agregar ${METHODS[type].label}`}
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  {METHODS[type].label}
                </Button>
              ))}
            </div>
          )}

          {paymentProblem && (
            <p
              role="status"
              className="mt-3 rounded-lg border border-warning-text/40 bg-warning-text/10 px-3 py-2 text-sm text-warning-text"
            >
              {paymentProblem}
            </p>
          )}
        </section>

        <section className="min-w-0 space-y-4">
          {methods.some((method) => method.type === "CASH") && (
            <div>
              <h3 className="text-sm font-semibold text-foreground">Atajos de efectivo</h3>
              <div className="mt-3 grid grid-cols-4 gap-2">
                <Button
                  variant="secondary"
                  onClick={() => takeRest("CASH")}
                  className="col-span-4 font-semibold"
                  disabled={remaining <= 0}
                >
                  <DollarSign className="h-4 w-4" aria-hidden="true" />
                  Completar con efectivo
                  {remaining > 0 && ` (${formatCheckoutAmount(remaining)})`}
                </Button>
                {QUICK_CASH_AMOUNTS.map((amount) => (
                  <Button
                    key={amount}
                    variant="secondary"
                    size="sm"
                    onClick={() => writeAmount("CASH", amount)}
                    className="px-1 text-[13px] tabular-nums"
                  >
                    {formatCurrency(amount)}
                  </Button>
                ))}
              </div>
            </div>
          )}

          <div className="space-y-1.5 rounded-lg border border-border/60 bg-background px-4 py-3">
            {subtotal !== 0 && (
              <div className="flex justify-between text-sm">
                <span className="text-muted-foreground">Subtotal</span>
                <span className="font-medium text-foreground tabular-nums">
                  {formatCheckoutAmount(subtotal)}
                </span>
              </div>
            )}
            {discountTotal !== 0 && (
              <div className="flex justify-between text-sm text-success-text">
                <span>Descuentos</span>
                <span className="font-medium tabular-nums">
                  -{formatCheckoutAmount(discountTotal)}
                </span>
              </div>
            )}
            {taxAmount !== 0 && (
              <div className="flex justify-between text-sm">
                <span className="text-muted-foreground">Impuestos</span>
                <span className="font-medium text-foreground tabular-nums">
                  {formatCheckoutAmount(taxAmount)}
                </span>
              </div>
            )}
            <div className="flex justify-between text-2xl font-semibold pt-2 border-t border-border">
              <span className="text-foreground">Total</span>
              <span className="text-primary-text tabular-nums">{formatCheckoutAmount(total)}</span>
            </div>
            {paidCents !== 0 && (
              <div className="flex justify-between text-sm">
                <span className="text-muted-foreground">Pagado</span>
                <span className="font-medium text-foreground tabular-nums">
                  {formatCheckoutAmount(paidCents / 100)}
                </span>
              </div>
            )}
            {remaining > 0 && (
              <div className="flex justify-between text-sm text-warning-text">
                <span>Faltante</span>
                <span className="font-medium tabular-nums">{formatCheckoutAmount(remaining)}</span>
              </div>
            )}
            {change > 0 && (
              <div className="flex justify-between rounded-md bg-success-text/10 px-2 py-1 text-xl font-semibold text-success-text">
                <span>Cambio</span>
                <span className="tabular-nums">{formatCheckoutAmount(change)}</span>
              </div>
            )}
          </div>
        </section>

        <section
          data-testid="payment-order"
          className="min-w-0 border-t border-border/60 pt-4 lg:col-span-2"
        >
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <h3 className="text-sm font-semibold text-foreground">Resumen de compra</h3>
            <span className="flex min-w-0 items-center gap-1.5 text-sm text-foreground sm:ml-auto">
              <User className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
              <span className="min-w-0 break-words">{customerName}</span>
            </span>
            <Badge variant="secondary" className="flex items-center gap-1">
              {isMixedPayment ? (
                <Split className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <Kind.Icon className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span data-testid="payment-kind">{isMixedPayment ? "Mixto" : Kind.label}</span>
            </Badge>
            {saleNumber && <Badge variant="secondary">#{saleNumber}</Badge>}
          </div>

          {/* Two columns keep a long cart short; only a very long one scrolls. */}
          <ul className="scrollbar-app mt-3 grid grid-cols-1 gap-x-6 gap-y-1 lg:max-h-[max(6.5rem,calc(100dvh-37rem))] lg:grid-cols-2 lg:overflow-y-auto lg:pr-1">
            {cart.map((item) => (
              <li key={item.productId} className="flex min-w-0 items-center gap-3 py-1.5">
                <div className="relative flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-md border border-border/50 bg-muted/60">
                  {item.product.imageUrl ? (
                    <Image
                      src={item.product.imageUrl}
                      alt=""
                      fill
                      sizes="36px"
                      className="object-cover"
                    />
                  ) : (
                    <Package className="h-4 w-4 text-muted-foreground/50" aria-hidden="true" />
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <h4 className="break-words text-sm font-medium text-foreground">
                    {item.product.name}
                  </h4>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <span className="text-[13px] text-muted-foreground tabular-nums">
                      {formatCurrency(item.unitPrice)} x {item.quantity}
                    </span>
                    {item.discountAmount > 0 && (
                      <Badge variant="success" className="text-[13px]">
                        -{formatCurrency(item.discountAmount)}
                        {item.discountPercent ? ` (${item.discountPercent.toLocaleString("es-CO")}%)` : ""}
                      </Badge>
                    )}
                  </div>
                </div>
                <p className="shrink-0 text-right text-sm font-semibold text-foreground tabular-nums">
                  {formatCurrency(item.quantity * item.unitPrice - item.discountAmount)}
                </p>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </Modal>
  );
}
