"use client";

import axios from "axios";
import { useMemo, type ReactNode } from "react";
import { useParams, useRouter } from "next/navigation";
import { ArrowLeft, Download, Receipt } from "lucide-react";
import { DashboardLayout } from "@/components/layout/DashboardLayout";
import { StatusBadge } from "@/components/ui/StatusBadge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Table, TableHeader, TableRow, TableCell } from "@/components/ui/Table";
import { ErrorState } from "@/components/ui/ErrorState";
import { PageHeader } from "@/components/ui/PageHeader";
import { LoadingState } from "@/components/ui/LoadingState";
import { useSale } from "@/hooks/useSales";
import { downloadReceiptPdf, openReceiptPdf } from "@/hooks/useReceipt";
import { useToast } from "@/contexts/ToastContext";
import { getApiErrorMessage } from "@/lib/api";
import { formatCurrency, formatDateTime, toFiniteNumber } from "@/lib/utils";

function getPaymentMethodLabel(method: string) {
  switch (method) {
    case "CASH":
      return "Efectivo";
    case "CARD":
      return "Tarjeta";
    case "TRANSFER":
      return "Transferencia";
    default:
      return method;
  }
}

export default function SaleDetailPage() {
  const router = useRouter();
  const toast = useToast();
  const params = useParams<{ id: string | string[] }>();
  const saleId = Array.isArray(params.id) ? params.id[0] : params.id;

  const { data: sale, isLoading, error, refetch } = useSale(saleId ?? "");

  const errorMessage = useMemo(() => {
    if (!error) {
      return null;
    }

    if (axios.isAxiosError(error)) {
      if (error.response?.status === 403) {
        return "No tienes permisos para ver esta venta.";
      }

      if (error.response?.status === 404) {
        return "La venta no existe o fue eliminada.";
      }
    }

    return getApiErrorMessage(error, "No se pudo cargar el detalle de la venta.");
  }, [error]);

  const handleDownloadReceipt = async () => {
    if (!sale) {
      return;
    }

    try {
      await downloadReceiptPdf(sale.id);
    } catch (receiptError) {
      toast.error(
        getApiErrorMessage(receiptError, "Error al descargar el comprobante"),
      );
    }
  };

  const handleOpenReceipt = async () => {
    if (!sale) {
      return;
    }

    try {
      await openReceiptPdf(sale.id);
    } catch (receiptError) {
      toast.error(
        getApiErrorMessage(receiptError, "Error al abrir el comprobante"),
      );
    }
  };

  return (
    <DashboardLayout>
      <div className="space-y-4 lg:space-y-5">
        <PageHeader
          title="Detalle de venta"
          subtitle="Resumen completo de la transacción"
          actions={
            <Button
              variant="secondary"
              size="sm"
              onClick={() => router.push("/sales")}
              // S1.2: below lg the fixed top bar carries the back chevron, so this
              // copy is hidden there and kept for the desktop rail layout.
              className="hidden lg:inline-flex"
            >
              <ArrowLeft className="w-3.5 h-3.5" /> Volver
            </Button>
          }
        />

        {isLoading ? (
          <LoadingState icon={<Receipt className="w-4 h-4 text-primary/50" />} message="Cargando venta..." />
        ) : errorMessage || !sale ? (
          <ErrorState
            title="No se pudo abrir la venta"
            message={errorMessage ?? "La venta solicitada no está disponible."}
            retryLabel="Reintentar"
            onRetry={() => void refetch()}
          />
        ) : (
          // @container sits on the parent: a query never matches its own element.
          <div className="@container">
            <div className="grid grid-cols-1 @4xl:grid-cols-3 gap-4 lg:gap-5">
              <div className="min-w-0 @4xl:col-span-2 space-y-4">
                <Card className="@container px-4 py-1">
                  <dl data-testid="sale-facts" className="grid grid-cols-1 gap-x-8 @2xl:grid-cols-2">
                    <Fact label="Venta">
                      <span className="tabular-nums">N° {sale.saleNumber}</span>
                    </Fact>
                    <Fact label="Estado">
                      <StatusBadge domain="sale" status={sale.status} dot={false} />
                    </Fact>
                    <Fact label="Fecha">
                      <span className="whitespace-nowrap">{formatDateTime(sale.createdAt)}</span>
                    </Fact>
                    <Fact label="Cliente">{sale.customer?.name || "Sin cliente"}</Fact>
                    <Fact label="Vendedor">{sale.user?.name || "Sin asignar"}</Fact>
                    <Fact label="Pago">
                      {sale.payments?.length ? (
                        sale.payments.map((payment) => (
                          <span key={payment.id} className="block tabular-nums">
                            {getPaymentMethodLabel(payment.method)}: {formatCurrency(toFiniteNumber(payment.amount))}
                          </span>
                        ))
                      ) : sale.financed ? (
                        <>
                          <span className="block text-info-text">Financiado</span>
                          <span className="block text-[13px] font-normal text-muted-foreground">
                            El cobro se registra en el préstamo asociado.
                          </span>
                        </>
                      ) : (
                        <span className="text-muted-foreground">Sin pago</span>
                      )}
                    </Fact>
                  </dl>
                </Card>

                <Card className="@container overflow-hidden">
                  <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-border/60">
                    <h2 className="text-sm font-semibold text-foreground">
                      Productos de la venta
                    </h2>
                    <span className="text-[13px] text-muted-foreground tabular-nums">
                      {sale.items.length}{" "}
                      {sale.items.length === 1 ? "producto" : "productos"}
                    </span>
                  </div>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableCell as="th">Producto</TableCell>
                        <TableCell as="th" numeric className="hidden @lg:table-cell">
                          Cantidad
                        </TableCell>
                        <TableCell as="th" numeric className="hidden @lg:table-cell">
                          Precio unit.
                        </TableCell>
                        <TableCell as="th" numeric>
                          Total
                        </TableCell>
                      </TableRow>
                    </TableHeader>
                    <tbody>
                      {sale.items.map((item) => (
                        <TableRow key={item.id}>
                          <TableCell className="w-full">
                            <p className="text-sm font-semibold text-foreground break-words">
                              {item.product?.name || "Producto eliminado"}
                            </p>
                            {/* A narrow card folds quantity and price under the name. */}
                            <p className="mt-0.5 text-[13px] text-muted-foreground tabular-nums @lg:hidden">
                              {formatCurrency(toFiniteNumber(item.unitPrice))} × {item.quantity}
                            </p>
                          </TableCell>
                          <TableCell numeric className="hidden @lg:table-cell text-foreground">
                            {item.quantity}
                          </TableCell>
                          <TableCell numeric className="hidden @lg:table-cell text-foreground whitespace-nowrap">
                            {formatCurrency(toFiniteNumber(item.unitPrice))}
                          </TableCell>
                          <TableCell numeric className="font-semibold text-foreground whitespace-nowrap">
                            {formatCurrency(toFiniteNumber(item.total))}
                          </TableCell>
                        </TableRow>
                      ))}
                    </tbody>
                  </Table>
                </Card>
              </div>

              <aside>
                <Card className="p-4 space-y-3">
                  <h2 className="text-sm font-semibold text-foreground">
                    Resumen de la venta
                  </h2>
                  <div className="space-y-2 pt-1">
                    <div className="flex justify-between text-[13px]">
                      <span className="text-muted-foreground">Subtotal</span>
                      <span className="text-foreground tabular-nums">
                        {formatCurrency(toFiniteNumber(sale.subtotal))}
                      </span>
                    </div>
                    <div className="flex justify-between text-[13px]">
                      <span className="text-muted-foreground">Impuestos</span>
                      <span className="text-foreground tabular-nums">
                        {formatCurrency(toFiniteNumber(sale.taxAmount))}
                      </span>
                    </div>
                    {toFiniteNumber(sale.discountAmount) > 0 && (
                      <div className="flex justify-between text-[13px]">
                        <span className="text-muted-foreground">Descuento</span>
                        <span className="text-success-text tabular-nums">
                          -{formatCurrency(toFiniteNumber(sale.discountAmount))}
                        </span>
                      </div>
                    )}
                    <div className="flex justify-between items-center pt-2.5 border-t border-border/60">
                      <span className="text-[13px] font-semibold text-foreground">Total</span>
                      <span className="text-lg font-semibold text-foreground tabular-nums">
                        {formatCurrency(toFiniteNumber(sale.total))}
                      </span>
                    </div>
                  </div>

                  <div className="flex flex-wrap justify-end gap-2 pt-1">
                    <Button variant="secondary" onClick={handleOpenReceipt}>
                      <Receipt className="w-4 h-4" /> Ver comprobante
                    </Button>
                    <Button onClick={handleDownloadReceipt}>
                      <Download className="w-4 h-4" /> Descargar PDF
                    </Button>
                  </div>
                </Card>
              </aside>
            </div>
          </div>
        )}
      </div>
    </DashboardLayout>
  );
}

/** One row of the sale's facts, as in the purchase order detail. */
function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-t border-border/60 py-2.5 first:border-t-0 @2xl:[&:nth-child(2)]:border-t-0">
      <dt className="text-[13px] text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words text-right text-sm font-medium text-foreground">
        {children}
      </dd>
    </div>
  );
}
