"use client";

import { useState } from "react";
import Link from "next/link";
import { cn } from "@/lib/utils";
import { useAuth } from "@/contexts/AuthContext";
import { usePlanLimits } from "@/hooks/usePlanLimits";
import { AlertCircle, Info, X } from "lucide-react";

interface PlanLimitBannerProps {
  className?: string;
}

/**
 * Blocking subscription states only. Trials, expiring subscriptions and
 * near-limit usage now live in the alert bell; repeating them here would shout
 * the same thing twice on every page.
 *
 * S12 adds the sites-over-limit banner for org admins: prominent on every
 * page until dismissed for this mount, linking to Sedes where the choice is
 * made. Dismissing it never resolves the episode — the Sedes page keeps
 * offering the choice while `mustChoose` stands.
 */
export function PlanLimitBanner({ className }: PlanLimitBannerProps) {
  const { organization, user } = useAuth();
  const isAdmin = user?.role === "ADMIN";
  const planLimits = usePlanLimits({
    enabled: isAdmin && Boolean(organization),
  });
  const [sitesDismissed, setSitesDismissed] = useState(false);

  if (!organization) return null;

  const { status } = organization;
  const isPastDue = status === "PAST_DUE";
  const isSuspended = status === "SUSPENDED";
  const mustChooseSites =
    isAdmin &&
    !sitesDismissed &&
    (planLimits.data?.limits.some(
      (limit) => limit.type === "locations" && limit.mustChoose === true,
    ) ??
      false);

  if (!isPastDue && !isSuspended && !mustChooseSites) return null;

  return (
    <div className={cn("mb-4 space-y-3", className)}>
      {(isPastDue || isSuspended) && (
        <div
          className={cn(
            "flex items-start gap-2 rounded-xl border px-4 py-3 text-sm",
            isSuspended
              ? "border-danger/30 bg-danger/10 text-danger-text"
              : "border-warning/30 bg-warning/10 text-warning-text",
          )}
        >
          {isSuspended ? (
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          ) : (
            <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          )}
          <p>
            {isSuspended ? (
              <>
                Tu organización está <strong>suspendida</strong>. Solo puedes
                consultar datos. Contacta al administrador para reactivarla.
              </>
            ) : (
              <>
                Tu suscripción está <strong>vencida</strong>. Realiza el pago lo
                antes posible para evitar la suspensión.
              </>
            )}
          </p>
        </div>
      )}

      {mustChooseSites && (
        <div className="flex items-start gap-2 rounded-xl border border-warning/30 bg-warning/10 px-4 py-3 text-sm text-warning-text">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <p className="min-w-0 flex-1">
            Tienes más sedes que las que permite tu plan. Elige cuáles conservar
            en Sedes; hasta que elijas, solo opera la sede principal.{" "}
            <Link
              href="/locations"
              className="font-medium underline underline-offset-2 hover:no-underline"
            >
              Elegir sedes a conservar
            </Link>
          </p>
          <button
            type="button"
            aria-label="Descartar aviso de sedes"
            onClick={() => setSitesDismissed(true)}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-warning-text/70 transition-colors hover:bg-warning/20 hover:text-warning-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warning/50"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );
}
