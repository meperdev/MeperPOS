"use client";

import { useState } from "react";
import { Building2, Shield, Crown } from "lucide-react";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/Badge";

interface Organization {
  id: string;
  name: string;
  role: string;
  plan: string;
}

interface OrganizationSelectModalProps {
  organizations: Organization[];
  onSelect: (organizationId: string) => void | Promise<void>;
}

const planLabels: Record<string, string> = {
  BASIC: "Básico",
  PRO: "Pro",
};

const roleLabels: Record<string, string> = {
  ADMIN: "Administrador",
  CASHIER: "Cajero",
  INVENTORY_USER: "Inventario",
};

export function OrganizationSelectModal({
  organizations,
  onSelect,
}: OrganizationSelectModalProps) {
  const [failed, setFailed] = useState(false);

  const handleSelect = async (organizationId: string) => {
    setFailed(false);
    try {
      await onSelect(organizationId);
    } catch {
      setFailed(true);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      {/* Backdrop */}
      <div className="absolute inset-0 bg-black/40 dark:bg-black/60" />

      {/* Panel */}
      <div
        className={cn(
          "relative w-full max-w-md overflow-hidden rounded-xl border border-border",
          "bg-card shadow-lg shadow-black/10"
        )}
      >
        <div className="border-b border-border/60 px-6 py-4">
          <h2 className="text-lg font-semibold text-foreground">
            Selecciona una organización
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Tu cuenta pertenece a múltiples organizaciones. Elige una para continuar.
          </p>
        </div>

        {failed && (
          <p role="alert" className="px-6 pt-4 text-[13px] font-medium text-danger-text">
            No se pudo ingresar a la organización. Elige una para reintentar.
          </p>
        )}

        <div className="max-h-[60vh] overflow-y-auto p-4 space-y-3 scrollbar-hide">
          {organizations.map((org) => (
            <button
              key={org.id}
              onClick={() => void handleSelect(org.id)}
              className={cn(
                "w-full flex items-center gap-4 rounded-lg border border-border/60 p-4",
                "bg-card text-left transition-colors hover:bg-muted/60 hover:border-primary/40",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-1 focus-visible:ring-offset-background"
              )}
            >
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                <Building2 className="h-5 w-5" />
              </div>

              <div className="flex-1 min-w-0">
                <p className="font-medium text-foreground truncate">
                  {org.name}
                </p>
                <div className="mt-1 flex items-center gap-2 text-[13px] text-muted-foreground">
                  <span className="flex items-center gap-1">
                    <Shield className="h-3 w-3" />
                    {roleLabels[org.role] || org.role}
                  </span>
                </div>
              </div>

              <Badge
                variant={org.plan === "PRO" ? "primary" : "default"}
                className="gap-1"
              >
                <Crown className="h-3 w-3" />
                {planLabels[org.plan] || org.plan}
              </Badge>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
