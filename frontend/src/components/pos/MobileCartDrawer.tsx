"use client";

import { ShoppingCart, Pause, Play, User } from "lucide-react";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { Button } from "@/components/ui/Button";
import { CartLine } from "@/components/pos/CartLine";
import { FinanceRow, PaymentMethodCards } from "@/components/pos/PaymentMethodCards";
import { formatCurrency, cn } from "@/lib/utils";
import type { CartItem } from "@/types";

export interface MobileCartDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  cart: CartItem[];
  subtotal: number;
  taxAmount: number;
  discountAmount: number;
  total: number;
  selectedCustomerName?: string | null;
  onOpenCustomerModal: () => void;
  pausedSalesCount: number;
  onOpenPausedSales: () => void;
  onPauseSale: () => void;
  selectedPaymentMethod: "CASH" | "CARD" | "TRANSFER";
  onPaymentMethodChange: (method: "CASH" | "CARD" | "TRANSFER") => void;
  onUpdateQuantity: (productId: string, quantity: number) => void;
  onOpenDiscountModal: (productId: string) => void;
  onRemoveFromCart: (productId: string) => void;
  onCheckout: () => void;
  onFinance: () => void;
  canFinance: boolean;
  isFinancing?: boolean;
  isPending?: boolean;
}

/**
 * The phone cart: a bottom sheet with the same lines, totals and checkout bar
 * the desktop column shows. `BottomSheet` owns the shell — the scrim, the grab
 * handle, the drag, the scroll lock and the focus trap — so this component
 * stays a pure rendering of the cart state.
 */
export function MobileCartDrawer({
  isOpen,
  onClose,
  cart,
  discountAmount,
  total,
  selectedCustomerName,
  onOpenCustomerModal,
  pausedSalesCount,
  onOpenPausedSales,
  onPauseSale,
  selectedPaymentMethod,
  onPaymentMethodChange,
  onUpdateQuantity,
  onOpenDiscountModal,
  onRemoveFromCart,
  onCheckout,
  onFinance,
  canFinance,
  isFinancing = false,
  isPending = false,
}: MobileCartDrawerProps) {
  return (
    <BottomSheet
      isOpen={isOpen}
      onClose={onClose}
      title="Carrito de compras"
      subtitle={
        cart.length === 1 ? "1 producto agregado" : `${cart.length} productos agregados`
      }
      titleClassName="text-sm font-semibold leading-tight text-foreground"
      closeLabel="Cerrar carrito"
      className="lg:hidden"
      bodyClassName="p-4 space-y-4"
      footer={
        <Button
          className="w-full h-11 text-base font-semibold"
          size="lg"
          onClick={onCheckout}
          disabled={cart.length === 0}
          loading={isPending}
        >
          <ShoppingCart className="w-4 h-4 mr-2" />
          Cobrar {formatCurrency(total)}
        </Button>
      }
    >
      {/* Pause / Resume utilities */}
      <div className="grid grid-cols-2 gap-2">
        <Button
          variant="secondary"
          size="sm"
          onClick={onOpenPausedSales}
          className="h-10 rounded-lg text-[13px] font-medium tabular-nums"
        >
          <Play className="w-3.5 h-3.5" aria-hidden="true" />
          Reanudar ({pausedSalesCount})
        </Button>
        <Button
          variant="secondary"
          size="sm"
          onClick={onPauseSale}
          disabled={cart.length === 0}
          className="h-10 rounded-lg text-[13px] font-medium"
        >
          <Pause className="w-3.5 h-3.5" aria-hidden="true" />
          Pausar
        </Button>
      </div>

      {/* Cart Items Section */}
      <div className="space-y-2">
        {cart.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-10 text-center">
            <ShoppingCart className="h-8 w-8 text-muted-foreground/40 mb-2" />
            <p className="text-sm font-semibold text-foreground">Carrito vacío</p>
            <p className="text-[13px] text-muted-foreground">Agrega productos para comenzar</p>
          </div>
        ) : (
          cart.map((item) => (
            <CartLine
              key={item.productId}
              item={item}
              variant="compact"
              className="rounded-xl"
              onQuantityChange={onUpdateQuantity}
              onDiscount={onOpenDiscountModal}
              onRemove={onRemoveFromCart}
            />
          ))
        )}
      </div>

      {/* Who pays and how, beside the bill; the checkout button stays in the footer. */}
      <div className="@container">
        <div
          data-testid="pos-checkout-block"
          className="grid gap-3 @[20rem]:grid-cols-2 @[20rem]:gap-0"
        >
          <div
            data-testid="pos-payer"
            className="min-w-0 space-y-2 @[20rem]:border-r @[20rem]:border-border/60 @[20rem]:pr-3"
          >
            <button
              type="button"
              onClick={onOpenCustomerModal}
              className={cn(
                "flex h-11 w-full min-w-0 items-center gap-2 rounded-lg border px-3 text-[13px] font-medium transition-colors duration-150",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-1 focus-visible:ring-offset-background",
                selectedCustomerName
                  ? "border-primary/40 bg-primary/10 text-foreground"
                  : "border-border/70 bg-background/80 text-foreground hover:border-foreground/25",
              )}
            >
              <User
                className={cn(
                  "w-3.5 h-3.5 shrink-0",
                  selectedCustomerName ? "text-primary-text" : "text-muted-foreground",
                )}
              />
              <span className="min-w-0 truncate">
                {selectedCustomerName || "Sin cliente"}
              </span>
            </button>
            <div className="grid grid-cols-2 [&>button]:h-11 [&_[role=group]>button]:h-11 @[20rem]:grid-cols-1">
              <PaymentMethodCards
                selectedMethod={selectedPaymentMethod}
                onMethodChange={onPaymentMethodChange}
              />
              <FinanceRow
                label={isFinancing ? "Iniciando…" : "Financiar"}
                onClick={onFinance}
                disabled={cart.length === 0 || !canFinance || isFinancing}
                title={
                  !canFinance && cart.length > 0 ? "Selecciona un cliente para financiar" : undefined
                }
              />
            </div>
          </div>

          <div
            data-testid="pos-summary"
            className="flex min-w-0 flex-col justify-end gap-2.5 tabular-nums @[20rem]:pb-2.5 @[20rem]:pl-3"
          >
            {discountAmount > 0 && (
              <div className="flex flex-wrap justify-between gap-x-2 border-b border-border/60 pb-2.5 text-[13px] text-success-text">
                <span>Descuento</span>
                <span className="ml-auto font-medium">-{formatCurrency(discountAmount)}</span>
              </div>
            )}
            <div className="flex flex-wrap items-baseline justify-between gap-x-2">
              <span className="text-[13px] font-medium text-foreground">Total</span>
              <span className="stat-number ml-auto whitespace-nowrap text-xl font-semibold tracking-tight text-foreground">
                {formatCurrency(total)}
              </span>
            </div>
          </div>
        </div>
      </div>
    </BottomSheet>
  );
}
