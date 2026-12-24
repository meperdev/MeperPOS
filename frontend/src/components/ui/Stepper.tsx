"use client";

import React, { useId, useState } from "react";
import { cn } from "@/lib/utils";
import { Minus, Plus } from "lucide-react";

interface StepperProps {
  value: number;
  onChange: (value: number) => void;
  min?: number;
  max?: number;
  step?: number;
  size?: "sm" | "md" | "lg";
  className?: string;
  disabled?: boolean;
  /**
   * The field's name. When set it renders as a visible label and names the
   * value and both buttons ("Aumentar Stock"); without it the control keeps
   * the POS wording ("Cantidad", "Aumentar cantidad").
   */
  label?: string;
  /** Keeps `label` for assistive tech only, e.g. inside a table cell. */
  hideLabel?: boolean;
  id?: string;
  /** Data attributes for the value field (focus targets, test hooks). */
  inputProps?: { [key: `data-${string}`]: string };
}

/**
 * The look of a counter's minus and plus, shared with the number `Input`: flat,
 * split from the value by the line the caller adds on one side.
 */
export const counterButtonClass = cn(
  "flex items-center justify-center border-border/70 text-muted-foreground",
  "hover:bg-muted hover:text-foreground active:bg-muted transition-colors duration-150 select-none",
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40",
  "disabled:opacity-40 disabled:pointer-events-none",
);

/** Button width of a counter that is a form field: wider under a thumb. */
export const counterFieldButtonWidth = "w-9 sm:w-7";

/**
 * The one counter control: minus, the whole-number value, plus. Every integer
 * counter in the app (cart quantity, stock, received or ordered units) uses it;
 * decimal values (tax rates, percentages) and money are not counters.
 */
export function Stepper({
  value,
  onChange,
  min = 0,
  max = 999999,
  step = 1,
  size = "md",
  className = "",
  disabled = false,
  label,
  hideLabel = false,
  id,
  inputProps,
}: StepperProps) {
  const reactId = useId();
  const inputId = id || reactId;
  const decrementLabel = label ? `Disminuir ${label}` : "Disminuir cantidad";
  const incrementLabel = label ? `Aumentar ${label}` : "Aumentar cantidad";
  // Emptying the field commits `min` at once, as it always did, so a cart or a
  // form never holds a value the reader cannot see being used. Only the display
  // stays empty, so "clear, type 7" reads 7 instead of 17. The blank lasts while
  // the value is still the one committed on clearing: any change from outside
  // (a scan, a button) shows through, and leaving the field restores the number.
  const [emptiedAt, setEmptiedAt] = useState<number | null>(null);
  const showsBlank = emptiedAt !== null && emptiedAt === value;

  const handleDecrement = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (disabled || value <= min) return;
    setEmptiedAt(null);
    onChange(Math.max(min, value - step));
  };

  const handleIncrement = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (disabled || value >= max) return;
    setEmptiedAt(null);
    onChange(Math.min(max, value + step));
  };

  const handleBlur = () => {
    setEmptiedAt(null);
  };

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.value.trim() === "") {
      setEmptiedAt(min);
      onChange(min);
      return;
    }
    setEmptiedAt(null);
    const rawVal = parseInt(e.target.value, 10);
    if (isNaN(rawVal)) {
      onChange(min);
    } else {
      onChange(Math.min(max, Math.max(min, rawVal)));
    }
  };

  // With a visible label it is a form field: a text field's height, filling its
  // column. Without one it sits in a table or the cart and stays compact; the
  // buttons keep 32px (`sm`), 40px (`md`) and 44px (`lg`) inside the border.
  const isField = Boolean(label) && !hideLabel;

  const sizes = {
    sm: { box: "h-[34px]", btn: "w-8", input: "w-10 text-[13px]" },
    md: { box: "h-[42px]", btn: "w-10", input: "w-12 text-sm" },
    lg: { box: "h-[46px]", btn: "w-11", input: "w-16 text-base" },
  };

  const currentSize = sizes[size];
  const buttonClass = cn(
    counterButtonClass,
    "shrink-0 self-stretch focus-visible:ring-inset",
    isField ? counterFieldButtonWidth : currentSize.btn,
  );

  const control = (
    <div
      className={cn(
        "items-stretch overflow-hidden rounded-lg border border-border/70 bg-card shadow-2xs",
        isField ? "flex w-full h-10 sm:h-9" : cn("inline-flex", currentSize.box),
        disabled && "opacity-50 cursor-not-allowed bg-muted/40",
        className
      )}
    >
      <button
        type="button"
        onClick={handleDecrement}
        disabled={disabled || value <= min}
        aria-label={decrementLabel}
        className={cn(buttonClass, "border-r")}
      >
        <Minus className="w-3.5 h-3.5" />
      </button>

      <input
        id={inputId}
        type="text"
        inputMode="numeric"
        aria-label={label ? undefined : "Cantidad"}
        {...inputProps}
        value={showsBlank ? "" : value}
        onChange={handleInputChange}
        onBlur={handleBlur}
        disabled={disabled}
        className={cn(
          "text-center font-semibold tabular-nums bg-transparent text-foreground",
          "focus:outline-none focus:ring-2 focus:ring-inset focus:ring-primary/25",
          isField ? "min-w-0 flex-1 text-base sm:text-sm" : currentSize.input
        )}
      />

      <button
        type="button"
        onClick={handleIncrement}
        disabled={disabled || value >= max}
        aria-label={incrementLabel}
        className={cn(buttonClass, "border-l")}
      >
        <Plus className="w-3.5 h-3.5" />
      </button>
    </div>
  );

  if (!label) return control;

  return (
    <div className="w-full">
      <label
        htmlFor={inputId}
        className={
          hideLabel
            ? "sr-only"
            : "mb-1.5 block text-[13px] font-medium text-muted-foreground"
        }
      >
        {label}
      </label>
      {control}
    </div>
  );
}
