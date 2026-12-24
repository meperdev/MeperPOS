"use client";

import axios from "axios";
import { useMemo, useState } from "react";
import Link from "next/link";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { DashboardLayout } from "@/components/layout/DashboardLayout";
import {
  usePurchaseOrder,
  downloadPurchaseOrderPdf,
} from "@/hooks/usePurchaseOrders";
import { Button } from "@/components/ui/Button";
import { PurchaseOrderStatusBadge } from "@/components/purchase-orders/PurchaseOrderStatusBadge";
import { LoadingState } from "@/components/ui/LoadingState";
import { Table, TableHeader, TableRow, TableCell } from "@/components/ui/Table";
import { ReceiveItemsModal } from "@/components/purchase-orders/ReceiveItemsModal";
import { CancelPurchaseOrderModal } from "@/components/purchase-orders/CancelPurchaseOrderModal";
import { EditDraftModal } from "@/components/purchase-orders/EditDraftModal";
import { ConfirmSendModal } from "@/components/purchase-orders/ConfirmSendModal";
import { RepeatOrderModal } from "@/components/purchase-orders/RepeatOrderModal";
import {
  ArrowLeft,
  ClipboardList,
  CheckCircle2,
  PackageCheck,
  XCircle,
  StickyNote,
  Building2,
  CalendarDays,
  UserRound,
  Pencil,
  Send,
  FileDown,
  Repeat2,
  Truck,
} from "lucide-react";
import {
  formatCurrency,
  formatDateTime,
  formatCalendarDay,
  toFiniteNumber,
  cn,
} from "@/lib/utils";
import { useToast } from "@/contexts/ToastContext";
import { getApiErrorMessage } from "@/lib/api";
import { hasAnyRole } from "@/lib/auth";
import { useAuth } from "@/contexts/AuthContext";

export default function PurchaseOrderDetailPage() {
  const router = useRouter();
  const params = useParams<{ id: string | string[] }>();
  const id = Array.isArray(params.id) ? params.id[0] : params.id;
  const toast = useToast();
  const { user } = useAuth();
  const canManage = hasAnyRole(user?.role, ["ADMIN", "INVENTORY_USER"]);

  const { data: order, isLoading, error } = usePurchaseOrder(id ?? "");

  const [showReceive, setShowReceive] = useState(false);
  const [showCancel, setShowCancel] = useState(false);
  // "Repetir pedido" lands here with `?edit=1`: the new draft opens in the editor.
  const searchParams = useSearchParams();
  const [showEdit, setShowEdit] = useState(
    () => searchParams?.get("edit") === "1",
  );
  const [showConfirmSend, setShowConfirmSend] = useState(false);
  const [showRepeat, setShowRepeat] = useState(false);
  const [isDownloading, setIsDownloading] = useState(false);

  const errorMessage = useMemo(() => {
    if (!error) {
      return null;
    }

    if (axios.isAxiosError(error)) {
      if (error.response?.status === 403) {
        return "No tenes permisos para ver esta orden de compra.";
      }

      if (error.response?.status === 404) {
        return "La orden de compra no existe o fue eliminada.";
      }
    }

    return getApiErrorMessage(error, "No se pudo cargar la orden de compra.");
  }, [error]);

  const handleDownload = async () => {
    if (!order) return;
    setIsDownloading(true);
    try {
      await downloadPurchaseOrderPdf(order);
    } catch (error) {
      toast.error(getApiErrorMessage(error, "No se pudo descargar el PDF"));
    } finally {
      setIsDownloading(false);
    }
  };

  if (isLoading) {
    return (
      <DashboardLayout>
        <LoadingState icon={<ClipboardList className="w-4 h-4 text-muted-foreground" />} message="Cargando orden…" />
      </DashboardLayout>
    );
  }

  if (errorMessage || !order) {
    return (
      <DashboardLayout>
        <div className="rounded-xl border border-border/70 bg-card p-8 text-center space-y-4 shadow-2xs">
          <div className="space-y-1.5">
            <h1 className="text-lg font-semibold text-foreground">
              No se pudo abrir la orden
            </h1>
            <p className="text-sm text-muted-foreground">
              {errorMessage ?? "La orden solicitada no está disponible."}
            </p>
          </div>

          <div className="flex justify-center">
            <Button variant="secondary" onClick={() => router.push("/purchase-orders")}>
              Ir a órdenes
            </Button>
          </div>
        </div>
      </DashboardLayout>
    );
  }

  const isDraft = order.status === "DRAFT";
  const isPending = order.status === "PENDING";
  const isPartial = order.status === "PARTIAL_RECEIVED";
  const isReceived = order.status === "RECEIVED";
  const isCancelled = order.status === "CANCELLED";
  const canReceive = canManage && (isPending || isPartial);
  const canConfirm = canManage && isDraft;
  const canCancel = canManage && (isDraft || isPending);
  // A confirmed order that never reached the supplier still offers Enviar; once
  // sent, or once cancelled, the document can only be downloaded again.
  const canSend = canManage && !isDraft && !isCancelled && !order.sentAt;
  const canDownload = !isDraft && !canSend;

  return (
    <DashboardLayout>
      <div className="space-y-4 lg:space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="flex items-start gap-3">
            <Link
              href="/purchase-orders"
              // S1.2: below lg the fixed top bar carries the back chevron, so this
              // copy is hidden there and kept for the desktop rail layout.
              className={cn(
                "inline-flex items-center gap-1 rounded-lg border border-border/70 bg-muted/40 px-2.5 py-1.5 text-xs font-medium text-muted-foreground transition hover:border-border hover:bg-muted hover:text-foreground mt-0.5",
                "hidden lg:inline-flex",
              )}
            >
              <ArrowLeft className="w-3.5 h-3.5" /> Volver
            </Link>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h1 className="text-xl sm:text-2xl font-semibold text-foreground tracking-tight tabular-nums">
                  OC-{order.orderNumber}
                </h1>
                <PurchaseOrderStatusBadge
                  status={order.status}
                  sent={Boolean(order.sentAt)}
                  overdue={Boolean(order.overdue)}
                />
              </div>
              <p className="text-[13px] text-muted-foreground mt-0.5">
                Detalle y seguimiento de la orden de compra
              </p>
            </div>
          </div>

          {canManage && (
            <div className="flex flex-wrap gap-2">
              {isDraft && (
                <Button variant="secondary" onClick={() => setShowEdit(true)}>
                  <Pencil className="w-4 h-4" /> Editar
                </Button>
              )}
              {canConfirm && (
                <Button onClick={() => setShowConfirmSend(true)}>
                  <CheckCircle2 className="w-4 h-4" /> Confirmar y enviar
                </Button>
              )}
              {canSend && (
                <Button onClick={() => setShowConfirmSend(true)}>
                  <Send className="w-4 h-4" /> Enviar al proveedor
                </Button>
              )}
              {canReceive && (
                <Button onClick={() => setShowReceive(true)}>
                  <PackageCheck className="w-4 h-4" />{" "}
                  {isPartial ? "Recibir pendientes" : "Recibir productos"}
                </Button>
              )}
              {canDownload && (
                <Button
                  variant="secondary"
                  onClick={handleDownload}
                  loading={isDownloading}
                >
                  <FileDown className="w-4 h-4" /> Descargar PDF
                </Button>
              )}
              <Button variant="secondary" onClick={() => setShowRepeat(true)}>
                <Repeat2 className="w-4 h-4" /> Repetir pedido
              </Button>
              {canCancel && (
                <Button variant="danger" onClick={() => setShowCancel(true)}>
                  <XCircle className="w-4 h-4" /> Cancelar OC
                </Button>
              )}
            </div>
          )}
          {!canManage && canDownload && (
            <Button
              variant="secondary"
              onClick={handleDownload}
              loading={isDownloading}
            >
              <FileDown className="w-4 h-4" /> Descargar PDF
            </Button>
          )}
        </div>

        {/* @container sits on the parent: a container query never matches its own element. */}
        <div className="@container">
        <div className="grid grid-cols-1 @4xl:grid-cols-3 gap-4 lg:gap-5">
          <div className="@4xl:col-span-2 space-y-4">
            <div className="rounded-xl border border-border/70 bg-card p-4 shadow-2xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <InfoField
                  icon={<Building2 className="w-3.5 h-3.5" />}
                  label="Proveedor"
                  value={order.supplier?.name ?? "—"}
                  sub={order.supplier?.documentNumber ? `NIT · ${order.supplier.documentNumber}` : undefined}
                />
                <InfoField
                  icon={<CalendarDays className="w-3.5 h-3.5" />}
                  label="Fecha de creación"
                  value={formatDateTime(order.createdAt)}
                  isDate
                />
                <InfoField
                  icon={<UserRound className="w-3.5 h-3.5" />}
                  label="Creado por"
                  value={order.createdBy?.name ?? "—"}
                />
                {order.confirmedAt && (
                  <InfoField
                    icon={<CheckCircle2 className="w-3.5 h-3.5 text-success-text" />}
                    label="Confirmada"
                    value={formatDateTime(order.confirmedAt)}
                    isDate
                  />
                )}
                {order.expectedDeliveryDate && (
                  <InfoField
                    icon={<Truck className="w-3.5 h-3.5" />}
                    label="Entrega esperada"
                    value={formatCalendarDay(order.expectedDeliveryDate)}
                    isDate
                  />
                )}
                {order.sentAt && (
                  <InfoField
                    icon={<Send className="w-3.5 h-3.5 text-primary" />}
                    label="Enviada al proveedor"
                    value={formatDateTime(order.sentAt)}
                    isDate
                  />
                )}
                {order.receivedAt && (
                  <InfoField
                    icon={<PackageCheck className="w-3.5 h-3.5 text-success-text" />}
                    label="Recibida"
                    value={formatDateTime(order.receivedAt)}
                    isDate
                  />
                )}
                {order.cancelledAt && (
                  <InfoField
                    icon={<XCircle className="w-3.5 h-3.5 text-danger-text" />}
                    label="Cancelada"
                    value={formatDateTime(order.cancelledAt)}
                    sub={order.cancelReason ?? undefined}
                    isDate
                  />
                )}
              </div>
            </div>

            <div className="@container rounded-xl border border-border/70 bg-card shadow-2xs overflow-hidden">
              <div className="px-4 py-3 border-b border-border/60">
                <h2 className="text-sm font-semibold text-foreground">
                  Productos en la orden
                </h2>
              </div>
              <div className="hidden @2xl:block overflow-x-auto">
                <Table className="min-w-[560px]">
                  <TableHeader>
                    <TableRow>
                      <TableCell as="th">Producto</TableCell>
                      <TableCell as="th" className="text-right">
                        Recibido / Ordenado
                      </TableCell>
                      <TableCell as="th" className="text-right">
                        Costo unit.
                      </TableCell>
                      <TableCell as="th" className="text-right">
                        IVA
                      </TableCell>
                      <TableCell as="th" className="text-right">
                        Subtotal
                      </TableCell>
                    </TableRow>
                  </TableHeader>
                  <tbody>
                    {(order.items ?? []).map((it) => (
                      <TableRow key={it.id}>
                        <TableCell>
                          <p className="text-sm font-semibold text-foreground truncate max-w-[280px]">
                            {it.product?.name ?? "Producto eliminado"}
                          </p>
                          <p className="text-[13px] text-muted-foreground id-text">
                            {it.product?.sku}
                          </p>
                        </TableCell>
                        <TableCell className="text-right text-sm tabular-nums">
                          <span className={receivedToneClass(it.qtyReceived, it.qtyOrdered)}>
                            {it.qtyReceived} / {it.qtyOrdered}
                          </span>
                        </TableCell>
                        <TableCell className="text-right text-sm text-foreground tabular-nums">
                          {formatCurrency(it.unitCost)}
                        </TableCell>
                        <TableCell className="text-right text-sm text-muted-foreground tabular-nums">
                          {it.taxRate}%
                        </TableCell>
                        <TableCell className="text-right text-sm font-semibold text-foreground tabular-nums whitespace-nowrap">
                          {formatCurrency(toFiniteNumber(it.subtotal) + toFiniteNumber(it.taxAmount))}
                        </TableCell>
                      </TableRow>
                    ))}
                  </tbody>
                </Table>
              </div>

              <div data-testid="po-item-list" className="@2xl:hidden divide-y divide-border/60">
                {(order.items ?? []).map((it) => (
                  <div key={it.id} data-testid="po-item-row" className="px-4 py-3 space-y-2.5">
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-foreground break-words">
                        {it.product?.name ?? "Producto eliminado"}
                      </p>
                      <p className="text-[13px] text-muted-foreground id-text">
                        {it.product?.sku}
                      </p>
                    </div>
                    <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-[13px]">
                      <div className="space-y-0.5">
                        <dt className="text-muted-foreground">Recibido / Ordenado</dt>
                        <dd className={cn("tabular-nums", receivedToneClass(it.qtyReceived, it.qtyOrdered))}>
                          {it.qtyReceived} / {it.qtyOrdered}
                        </dd>
                      </div>
                      <div className="space-y-0.5">
                        <dt className="text-muted-foreground">Costo unit.</dt>
                        <dd className="text-foreground tabular-nums">{formatCurrency(it.unitCost)}</dd>
                      </div>
                      <div className="space-y-0.5">
                        <dt className="text-muted-foreground">IVA</dt>
                        <dd className="text-muted-foreground tabular-nums">{it.taxRate}%</dd>
                      </div>
                      <div className="space-y-0.5">
                        <dt className="text-muted-foreground">Subtotal</dt>
                        <dd className="font-semibold text-foreground tabular-nums whitespace-nowrap">
                          {formatCurrency(toFiniteNumber(it.subtotal) + toFiniteNumber(it.taxAmount))}
                        </dd>
                      </div>
                    </dl>
                  </div>
                ))}
              </div>
            </div>

            {order.notes && (
              <div className="rounded-xl border border-border/70 bg-card p-4 shadow-2xs">
                <div className="flex items-center gap-2 mb-1.5">
                  <StickyNote className="w-3.5 h-3.5 text-muted-foreground" />
                  <h2 className="text-sm font-semibold text-foreground">
                    Observaciones
                  </h2>
                </div>
                <p className="text-[13px] text-muted-foreground leading-relaxed whitespace-pre-wrap">
                  {order.notes}
                </p>
              </div>
            )}
          </div>

          <aside>
            <div className="rounded-xl border border-border/70 bg-card p-4 space-y-3 shadow-2xs sticky top-[calc(var(--mobile-header)+var(--safe-top)+1rem)] lg:top-4">
              <h3 className="text-sm font-semibold text-foreground">
                Resumen de costos
              </h3>
              <div className="space-y-2 pt-1">
                <div className="flex justify-between text-[13px]">
                  <span className="text-muted-foreground">Subtotal</span>
                  <span className="text-foreground tabular-nums">
                    {formatCurrency(order.subtotal)}
                  </span>
                </div>
                <div className="flex justify-between text-[13px]">
                  <span className="text-muted-foreground">Impuestos</span>
                  <span className="text-foreground tabular-nums">
                    {formatCurrency(order.taxAmount)}
                  </span>
                </div>
                <div className="flex justify-between items-center pt-2.5 border-t border-border/60">
                  <span className="text-[13px] font-semibold text-foreground">
                    Total
                  </span>
                  <span className="text-lg font-semibold text-foreground tabular-nums">
                    {formatCurrency(order.total)}
                  </span>
                </div>
              </div>

              {(isReceived || isCancelled) && (
                <p className="text-[13px] text-muted-foreground pt-2 border-t border-border/60">
                  Esta orden es de solo lectura.
                </p>
              )}
            </div>
          </aside>
        </div>
        </div>
      </div>

      {canReceive && showReceive ? (
        <ReceiveItemsModal
          order={order}
          isOpen={showReceive}
          onClose={() => setShowReceive(false)}
        />
      ) : null}
      {isDraft && canManage && showEdit ? (
        <EditDraftModal
          order={order}
          isOpen={showEdit}
          onClose={() => {
            setShowEdit(false);
            if (searchParams?.get("edit") === "1") {
              router.replace(`/purchase-orders/${order.id}`);
            }
          }}
        />
      ) : null}
      {(canConfirm || canSend) && showConfirmSend ? (
        <ConfirmSendModal
          order={order}
          isOpen={showConfirmSend}
          onClose={() => setShowConfirmSend(false)}
        />
      ) : null}
      {canManage && showRepeat ? (
        <RepeatOrderModal
          order={order}
          isOpen={showRepeat}
          onClose={() => setShowRepeat(false)}
        />
      ) : null}
      {canCancel && showCancel ? (
        <CancelPurchaseOrderModal
          orderId={order.id}
          orderNumber={order.orderNumber}
          isOpen={showCancel}
          onClose={() => setShowCancel(false)}
        />
      ) : null}
    </DashboardLayout>
  );
}

function receivedToneClass(qtyReceived: number, qtyOrdered: number) {
  if (qtyReceived >= qtyOrdered) return "text-success-text font-semibold";
  if (qtyReceived > 0) return "text-warning-text font-semibold";
  return "text-muted-foreground";
}

function InfoField({
  icon,
  label,
  value,
  sub,
  isDate,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  sub?: string;
  isDate?: boolean;
}) {
  return (
    <div className="p-3 rounded-lg bg-muted/30 border border-border/60">
      <p className="text-[13px] font-medium text-muted-foreground mb-1 flex items-center gap-1.5">
        {icon} <span>{label}</span>
      </p>
      <p
        className={cn(
          "text-sm font-semibold text-foreground",
          // D7: a date value reads in proportional figures, so `isDate` only
          // keeps it on one line instead of adding tabular-nums.
          isDate && "whitespace-nowrap",
        )}
      >
        {value}
      </p>
      {sub && <p className="text-[13px] text-muted-foreground mt-0.5">{sub}</p>}
    </div>
  );
}
