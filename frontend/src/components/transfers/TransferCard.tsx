"use client";

import { RowActions, type RowActionItem } from "@/components/ui/RowActions";
import { SettledStamp } from "@/components/ui/SettledStamp";
import { TransferStatusBadge } from "@/components/transfers/TransferStatusBadge";
import { activationProps } from "@/lib/activation";
import { formatDateTime } from "@/lib/utils";
import type { StockTransfer } from "@/types";

/**
 * Origin → destination, what the document moves. One line per site, so both
 * names stay readable in the narrowest card; a long name wraps.
 */
export function TransferRoute({ transfer }: { transfer: StockTransfer }) {
  return (
    <span className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-2 text-sm">
      <span className="text-[13px] text-muted-foreground">De</span>
      <span className="break-words text-foreground">
        {transfer.fromLocation.name}
      </span>
      <span className="text-[13px] text-muted-foreground">a</span>
      <span className="break-words text-foreground">
        {transfer.toLocation.name}
      </span>
    </span>
  );
}

/** Units travelling, summed from the lines the server already sent. */
function totalUnits(transfer: StockTransfer): number {
  return transfer.items.reduce(
    (total, item) => total + (Number(item.quantity) || 0),
    0,
  );
}

/**
 * One transfer as a card: the document number leads, the route says what moves,
 * and the footer states how much and when. It is the same card on a phone and in
 * the desktop grid, so the two views can never drift apart.
 *
 * The whole card opens the detail; the actions menu keeps its own clicks so an
 * operation never turns into "open".
 */
export function TransferCard({
  transfer,
  actions,
  onOpenDetail,
}: {
  transfer: StockTransfer;
  actions: RowActionItem[];
  onOpenDetail: () => void;
}) {
  const lines = transfer.items.length;
  const units = totalUnits(transfer);
  // The stamp says it, so the badge would say it twice.
  const received = transfer.status === "RECEIVED";

  return (
    <article
      {...activationProps(
        onOpenDetail,
        `Ver transferencia TR-${transfer.number}`,
      )}
      className="group flex h-full cursor-pointer flex-col gap-3 rounded-xl border border-border/70 bg-card p-4 shadow-2xs transition-colors hover:border-border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-1 focus-visible:ring-offset-background active:bg-muted/60"
    >
      <div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="id-text text-sm font-semibold leading-tight text-foreground">
            TR-{transfer.number}
          </p>
          {!received && <TransferStatusBadge status={transfer.status} />}
        </div>
        {/* A date reads as text, so it keeps proportional figures. */}
        <p className="mt-1 text-[13px] text-muted-foreground">
          {formatDateTime(transfer.createdAt)}
        </p>
      </div>

      {received ? (
        <div className="flex flex-wrap items-center justify-between gap-x-2">
          <div className="flex-1 basis-28">
            <TransferRoute transfer={transfer} />
          </div>
          <SettledStamp testId="transfer-received-stamp" label="Recibida" className="-mr-1" />
        </div>
      ) : (
        <TransferRoute transfer={transfer} />
      )}

      <div className="mt-auto flex items-center justify-between gap-2 border-t border-border/60 pt-3">
        <p className="flex min-w-0 flex-wrap items-baseline gap-x-1 text-[13px] font-medium text-foreground">
          <span className="tabular-nums">
            {lines} {lines === 1 ? "ítem" : "ítems"}
          </span>
          <span aria-hidden="true" className="text-muted-foreground">
            ·
          </span>
          <span className="tabular-nums">{units} und.</span>
        </p>
        <div
          className="shrink-0"
          onClick={(event) => event.stopPropagation()}
        >
          <RowActions
            label={`Más acciones de TR-${transfer.number}`}
            items={actions}
          />
        </div>
      </div>
    </article>
  );
}
