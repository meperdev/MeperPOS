"use client";

import { useState } from "react";
import { BellRing, RefreshCw } from "lucide-react";
import { DashboardLayout } from "@/components/layout/DashboardLayout";
import {
  FilterGroup,
  FilterOptionButton,
} from "@/components/ui/FilterBar";
import { Pagination } from "@/components/ui/Pagination";
import { EmptyState } from "@/components/ui/EmptyState";
import { ErrorState } from "@/components/ui/ErrorState";
import { TableSkeleton } from "@/components/ui/TableSkeleton";
import { Button } from "@/components/ui/Button";
import { cn } from "@/lib/utils";
import { PageHeader } from "@/components/ui/PageHeader";
import { AlertHistoryList } from "@/components/alerts/AlertHistoryList";
import { AlertRecordList } from "@/components/alerts/AlertRecordList";
import {
  MarkAllButton,
  NoticeRow,
  UncheckedNotice,
} from "@/components/alerts/Notice";
import { readNotices } from "@/components/alerts/read-notices";
import { useAuth } from "@/contexts/AuthContext";
import {
  useAlerts,
  type AlertCategory,
  type AlertsFeed,
} from "@/hooks/useAlerts";
import {
  useAlertHistory,
  useAlertNotifications,
  type StockAlertEventKind,
} from "@/hooks/useAlertNotifications";
import { formatDate } from "@/lib/utils";

const PAGE_SIZE = 20;

/**
 * The `kind` values the endpoint accepts. They are the only filters the history
 * supports server-side, so they are the only ones the page offers: a client-side
 * filter over one page would hide rows that exist on another.
 */
const FILTERS: Array<{ value: StockAlertEventKind | "ALL"; label: string }> = [
  { value: "ALL", label: "Todas" },
  { value: "OPENED", label: "Abiertas" },
  { value: "RESOLVED", label: "Resueltas" },
  { value: "NOTIFIED", label: "Enviadas" },
  { value: "FAILED", label: "Fallidas" },
  { value: "SKIPPED", label: "Omitidas" },
];

/** The kinds of the history, in the words of the navigation. */
const KINDS: Array<{ value: AlertCategory; label: string }> = [
  { value: "billing", label: "Facturación" },
  { value: "limits", label: "Límites" },
  { value: "stock", label: "Inventario" },
  { value: "loans", label: "Préstamos" },
  { value: "tasks", label: "Tareas" },
];
/** Plan and billing notices are the administrator's; the server enforces it. */
const ADMINISTRATIVE: AlertCategory[] = ["billing", "limits"];

/** The bell's notices, from the same query and the same read marks. */
function CurrentNotices({ feed }: { feed: AlertsFeed }) {
  const { alerts, unavailable, isError, isAnswered, refetch, markAsRead } =
    feed;
  const { ordered, unread, marksUnknown } = readNotices(alerts);
  const retry = () => void refetch();
  const line = "text-[13px] text-muted-foreground";

  return (
    <section aria-labelledby="now-heading" className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="now-heading" className="text-sm font-semibold text-foreground">
          Ahora
        </h2>
        {unread.length > 0 && (
          <MarkAllButton
            onMark={(onFailure) => markAsRead(unread, onFailure)}
          />
        )}
      </div>

      {alerts.length > 0 ? (
        <>
          {unavailable.length > 0 && (
            <UncheckedNotice categories={unavailable} onRetry={retry} />
          )}
          {marksUnknown && (
            <p role="status" className={line}>
              No se pudo comprobar qué ya leíste.
            </p>
          )}
          <ul className="divide-y divide-border/60 overflow-hidden rounded-xl border border-border/70 bg-card shadow-2xs">
            {ordered.map((notice) => (
              <li key={notice.id}>
                <NoticeRow
                  notice={notice}
                  onRead={(onFailure) => markAsRead([notice], onFailure)}
                />
              </li>
            ))}
          </ul>
        </>
      ) : isError ? (
        <div role="alert" className="flex flex-wrap items-center gap-2">
          <p className={line}>No se pudieron cargar las notificaciones.</p>
          <Button type="button" variant="ghost" size="sm" onClick={retry}>
            Reintentar
          </Button>
        </div>
      ) : !isAnswered ? (
        <p role="status" className={line}>
          Cargando notificaciones…
        </p>
      ) : unavailable.length > 0 ? (
        <UncheckedNotice categories={unavailable} onRetry={retry} />
      ) : (
        <p className={line}>Nada pendiente por ahora.</p>
      )}
    </section>
  );
}

/** A page of rows with the states both views share. */
interface Listing {
  data?: { data: unknown[] };
  isError: boolean;
  isPlaceholderData?: boolean;
}

/**
 * No rows to keep while the next ones arrive: an empty message would answer for
 * a filter or page that has not been read yet.
 */
const isWaiting = ({ data, isError, isPlaceholderData }: Listing) =>
  (!data && !isError) ||
  (Boolean(isPlaceholderData) && (data?.data.length ?? 0) === 0);

function ViewHeader({
  title,
  description,
  total,
  noun,
}: {
  title: string;
  description: string;
  total: number | undefined;
  noun: [one: string, many: string];
}) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-3">
      <h2 className="sr-only">{title}</h2>
      <p className="text-[13px] text-muted-foreground">{description}</p>
      {total === undefined ? null : (
        <span className="text-[13px] tabular-nums text-muted-foreground">
          {`${total} ${total === 1 ? noun[0] : noun[1]}`}
        </span>
      )}
    </div>
  );
}

function FilteredEmpty({
  title,
  subtitle,
  onClear,
}: {
  title: string;
  subtitle?: string;
  onClear: () => void;
}) {
  return (
    <div className="flex flex-col items-center gap-2 pb-6">
      <EmptyState
        icon={<BellRing className="h-4 w-4" />}
        title={title}
        subtitle={subtitle}
      />
      <Button variant="secondary" size="sm" onClick={onClear}>
        Ver todas
      </Button>
    </div>
  );
}

function Filters<Value extends string>({
  label,
  options,
  value,
  onSelect,
}: {
  label: string;
  options: Array<{ value: Value; label: string }>;
  value: Value;
  onSelect: (value: Value) => void;
}) {
  return (
    <div className="rounded-xl border border-border/70 bg-card p-2 shadow-2xs">
      <FilterGroup label={label}>
        {options.map((option) => (
          <FilterOptionButton
            key={option.value}
            active={value === option.value}
            onClick={() => onSelect(option.value)}
          >
            {option.label}
          </FilterOptionButton>
        ))}
      </FilterGroup>
    </div>
  );
}

/** Every kind of notice, from when it appeared to when it was solved. */
function History({
  history,
  kind,
  onKind,
  onPage,
}: {
  history: ReturnType<typeof useAlertHistory>;
  kind: AlertCategory | "ALL";
  onKind: (kind: AlertCategory | "ALL") => void;
  onPage: (page: number) => void;
}) {
  const { user } = useAuth();
  const kinds = KINDS.filter(
    ({ value }) =>
      user?.role !== "INVENTORY_USER" || !ADMINISTRATIVE.includes(value),
  );
  const items = history.data?.data ?? [];
  const meta = history.data?.meta;
  const since = meta?.since
    ? `Se registra desde el ${formatDate(meta.since)}`
    : null;

  return (
    <section aria-label="Historial" className="flex flex-1 flex-col gap-3">
      <ViewHeader
        title="Historial"
        description="Cada aviso, desde que apareció hasta que se resolvió. Se revisa cada 5 minutos."
        total={meta?.total}
        noun={["registro", "registros"]}
      />
      <Filters<AlertCategory | "ALL">
        label="Tipo"
        options={[{ value: "ALL", label: "Todas" }, ...kinds]}
        value={kind}
        onSelect={onKind}
      />

      {isWaiting(history) ? (
        <div aria-busy="true">
          <TableSkeleton rows={6} columns={3} label="Cargando historial…" />
        </div>
      ) : history.isError && !history.data ? (
        <ErrorState
          message="No se pudo cargar el historial."
          retryLabel="Reintentar"
          onRetry={() => void history.refetch()}
        />
      ) : items.length === 0 && kind !== "ALL" ? (
        <FilteredEmpty
          title="Sin registros de este tipo"
          subtitle={since ? `${since}.` : undefined}
          onClear={() => onKind("ALL")}
        />
      ) : items.length === 0 ? (
        <EmptyState
          icon={<BellRing className="h-4 w-4" />}
          title={since ?? "El historial aún no empieza a registrar"}
          subtitle={
            since
              ? "Cada aviso quedará aquí con la hora en que apareció y la hora en que se resolvió."
              : "Empieza con la próxima revisión automática, en pocos minutos."
          }
        />
      ) : (
        <div
          aria-busy={history.isPlaceholderData || undefined}
          className={cn(history.isPlaceholderData && "opacity-60")}
        >
          <AlertRecordList items={items} />
        </div>
      )}

      {meta ? (
        <Pagination
          currentPage={meta.page}
          totalPages={meta.totalPages}
          totalItems={meta.total}
          pageSize={meta.limit}
          itemLabel="registro"
          onPageChange={onPage}
        />
      ) : null}
    </section>
  );
}

/** The low stock episodes and what happened with their WhatsApp message. */
function Deliveries({
  deliveries,
  kind,
  onKind,
  onPage,
}: {
  deliveries: ReturnType<typeof useAlertNotifications>;
  kind: StockAlertEventKind | "ALL";
  onKind: (kind: StockAlertEventKind | "ALL") => void;
  onPage: (page: number) => void;
}) {
  const items = deliveries.data?.data ?? [];
  const meta = deliveries.data?.meta;

  return (
    <section
      aria-label="Avisos de WhatsApp"
      className="flex flex-1 flex-col gap-3"
    >
      <ViewHeader
        title="Avisos de WhatsApp"
        description="Solo productos: cuándo llegaron a su mínimo y qué pasó con el aviso por WhatsApp."
        total={meta?.total}
        noun={["evento", "eventos"]}
      />
      <Filters label="Estado" options={FILTERS} value={kind} onSelect={onKind} />

      {isWaiting(deliveries) ? (
        <div aria-busy="true">
          <TableSkeleton rows={6} columns={3} label="Cargando historial…" />
        </div>
      ) : deliveries.isError && !deliveries.data ? (
        <ErrorState
          message="No se pudo cargar el historial de stock bajo."
          retryLabel="Reintentar"
          onRetry={() => void deliveries.refetch()}
        />
      ) : items.length === 0 && kind !== "ALL" ? (
        <FilteredEmpty
          title="Sin eventos con este filtro"
          onClear={() => onKind("ALL")}
        />
      ) : items.length === 0 ? (
        <EmptyState
          icon={<BellRing className="h-4 w-4" />}
          title="Sin eventos de stock bajo todavía"
          subtitle="Cuando un producto llegue a su mínimo, verás el episodio aquí."
        />
      ) : (
        <div
          aria-busy={deliveries.isPlaceholderData || undefined}
          className={cn(deliveries.isPlaceholderData && "opacity-60")}
        >
          <AlertHistoryList items={items} />
        </div>
      )}

      {meta ? (
        <Pagination
          currentPage={meta.page}
          totalPages={meta.totalPages}
          totalItems={meta.total}
          pageSize={meta.limit}
          itemLabel="evento"
          onPageChange={onPage}
        />
      ) : null}
    </section>
  );
}

type View = "history" | "whatsapp";

export default function AlertHistoryPage() {
  const [view, setView] = useState<View>("history");
  const [page, setPage] = useState(1);
  const [category, setCategory] = useState<AlertCategory | "ALL">("ALL");
  const [deliveryPage, setDeliveryPage] = useState(1);
  const [kind, setKind] = useState<StockAlertEventKind | "ALL">("ALL");
  const [refreshing, setRefreshing] = useState(false);

  const feed = useAlerts({ askOnMount: true });
  const history = useAlertHistory(
    {
      page,
      limit: PAGE_SIZE,
      ...(category === "ALL" ? {} : { category }),
    },
    view === "history",
  );
  const deliveries = useAlertNotifications(
    {
      page: deliveryPage,
      limit: PAGE_SIZE,
      ...(kind === "ALL" ? {} : { kind }),
    },
    view === "whatsapp",
  );

  const refresh = async () => {
    setRefreshing(true);
    await Promise.all([
      feed.refetch(),
      (view === "history" ? history : deliveries).refetch(),
    ]);
    setRefreshing(false);
  };

  return (
    <DashboardLayout>
      <div className="flex flex-1 flex-col gap-4 lg:gap-5">
        <PageHeader
          title="Notificaciones"
          subtitle="Lo que necesita atención ahora y lo que ya pasó."
          actions={
            feed.hasScope ? (
              <Button
                variant="outline"
                size="sm"
                loading={refreshing}
                onClick={() => void refresh()}
              >
                {!refreshing && (
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                Actualizar
              </Button>
            ) : undefined
          }
        />

        {!feed.hasScope ? (
          <EmptyState
            icon={<BellRing className="h-4 w-4" />}
            title="Sin organización seleccionada"
            subtitle="Las notificaciones se muestran dentro de una organización."
          />
        ) : (
          <>
            <CurrentNotices feed={feed} />

            <div className="flex flex-1 flex-col gap-3 border-t border-border/60 pt-4">
              <FilterGroup className="self-start">
                <FilterOptionButton
                  active={view === "history"}
                  onClick={() => setView("history")}
                >
                  Historial
                </FilterOptionButton>
                <FilterOptionButton
                  active={view === "whatsapp"}
                  onClick={() => setView("whatsapp")}
                >
                  Avisos de WhatsApp
                </FilterOptionButton>
              </FilterGroup>

              {view === "history" ? (
                <History
                  history={history}
                  kind={category}
                  onKind={(value) => {
                    setCategory(value);
                    setPage(1);
                  }}
                  onPage={setPage}
                />
              ) : (
                <Deliveries
                  deliveries={deliveries}
                  kind={kind}
                  onKind={(value) => {
                    setKind(value);
                    setDeliveryPage(1);
                  }}
                  onPage={setDeliveryPage}
                />
              )}
            </div>
          </>
        )}
      </div>
    </DashboardLayout>
  );
}
