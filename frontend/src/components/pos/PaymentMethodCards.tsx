"use client";

import { Check, CreditCard, DollarSign, HandCoins, Smartphone } from "lucide-react";
import { cn } from "@/lib/utils";

/** One line of the checkout's payment column: icon, label, and a check when chosen. */
const PAYMENT_ROW_CLASS =
  "flex h-10 w-full min-w-0 items-center gap-2 rounded-lg px-2 text-left text-[13px] tracking-tight cursor-pointer transition-colors duration-150 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 @[20rem]:px-2.5 @[28rem]:text-sm";

const METHODS = [
  { type: "CASH", label: "Efectivo", Icon: DollarSign },
  { type: "CARD", label: "Tarjeta", Icon: CreditCard },
  { type: "TRANSFER", label: "Transferencia", Icon: Smartphone },
] as const;

type PaymentMethod = (typeof METHODS)[number]["type"];

/** The methods as a list; the caller's grid also holds `FinanceRow`. */
export function PaymentMethodCards({
  selectedMethod,
  onMethodChange,
}: {
  selectedMethod: PaymentMethod;
  onMethodChange: (method: PaymentMethod) => void;
}) {
  return (
    <div role="group" aria-label="Método de pago" className="contents">
      {METHODS.map(({ type, label, Icon }) => {
        const selected = selectedMethod === type;
        return (
          <button
            key={type}
            type="button"
            onClick={() => onMethodChange(type)}
            aria-pressed={selected}
            className={cn(
              PAYMENT_ROW_CLASS,
              selected
                ? "bg-primary-light font-semibold text-primary-text"
                : "font-medium text-muted-foreground hover:bg-muted/60 hover:text-foreground",
            )}
          >
            <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span className="whitespace-nowrap">{label}</span>
            {selected && (
              <Check
                className="ml-auto hidden h-3.5 w-3.5 shrink-0 @[20rem]:block"
                aria-hidden="true"
              />
            )}
          </button>
        );
      })}
    </div>
  );
}

/**
 * Financing sits with the payment methods but is not one: it opens a dialog, so
 * it is never pressed. A disabled row still takes the pointer, which is what
 * lets its `title` say why.
 */
export function FinanceRow({
  label,
  disabled,
  title,
  onClick,
}: {
  label: string;
  disabled: boolean;
  title?: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      className={cn(
        PAYMENT_ROW_CLASS,
        "font-medium text-muted-foreground enabled:hover:bg-muted/60 enabled:hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40",
      )}
    >
      <HandCoins className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span className="whitespace-nowrap">{label}</span>
    </button>
  );
}
