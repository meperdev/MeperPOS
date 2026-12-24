"use client";

import { useState } from "react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { SITE_TYPE_LABEL } from "@/components/locations/SiteCard";
import { useToast } from "@/contexts/ToastContext";
import { useChooseSitesToKeep } from "@/hooks/useLocations";
import { getApiErrorMessage } from "@/lib/api";
import type { LocationSite } from "@/types";

/**
 * S12 choice dialog: while the organization is over its plan's sites limit,
 * the org admin picks which active sites to keep (up to the limit, at least
 * one store). The rest are paused by the plan; the server accepts the choice
 * only while over the limit, so it happens once per over-limit episode.
 * The principal site starts selected because it is the only one operating
 * until the choice is made. The page may mount this dialog from the
 * plan-limit flag before the sites query resolves, so a principal that
 * arrives late is preselected then — unless the admin already picked.
 */
export function SitePlanChoiceDialog({
  sites,
  limit,
  onClose,
}: {
  /**
   * Active sites only: the server rejects ids of inactive sites. These are
   * deliberately NOT filtered by `operational` — over the limit, the
   * non-default candidates are active but not operational, and choosing
   * among them is the whole point of the dialog.
   */
  sites: LocationSite[];
  limit: number;
  onClose: () => void;
}) {
  const toast = useToast();
  const choose = useChooseSitesToKeep();

  const principal = sites.find((site) => site.isDefault);

  // B6: the dialog can mount before the sites query resolves. Until the
  // admin picks anything (`picked` stays null), the selection is derived
  // from the current sites — so a principal that arrives late is
  // preselected then, while an explicit pick is never overwritten.
  const [picked, setPicked] = useState<string[] | null>(null);
  const selected = picked ?? (principal ? [principal.id] : []);
  const hasStore = sites.some(
    (site) => site.type === "STORE" && selected.includes(site.id),
  );
  const canConfirm = hasStore && selected.length >= 1 && selected.length <= limit;

  const toggle = (id: string) => {
    setPicked(
      selected.includes(id)
        ? selected.filter((selectedId) => selectedId !== id)
        : selected.length < limit
          ? [...selected, id]
          : selected,
    );
  };

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canConfirm) return;
    // Submit in directory order so the kept ids are stable for the caller.
    const locationIds = sites
      .filter((site) => selected.includes(site.id))
      .map((site) => site.id);
    try {
      await choose.mutateAsync(locationIds);
      toast.success("Sedes actualizadas", {
        description: "Las sedes no elegidas quedaron pausadas por el plan.",
      });
      onClose();
    } catch (error) {
      toast.error("No se pudo guardar la elección", {
        description: getApiErrorMessage(
          error,
          "Revisa las sedes elegidas e inténtalo de nuevo.",
        ),
      });
    }
  };

  // B6: cancelling while the choice is in flight would abandon the dialog
  // while the already-sent request still commits on the server.
  const handleClose = () => {
    if (!choose.isPending) onClose();
  };

  return (
    <Modal
      isOpen
      onClose={handleClose}
      title="Elige las sedes a conservar"
      size="sm"
      footer={
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button
            type="button"
            variant="secondary"
            onClick={handleClose}
            disabled={choose.isPending}
          >
            Cancelar
          </Button>
          <Button
            type="submit"
            form="site-plan-choice-form"
            disabled={!canConfirm}
            loading={choose.isPending}
          >
            Confirmar elección
          </Button>
        </div>
      }
    >
      <form id="site-plan-choice-form" onSubmit={handleSubmit} className="space-y-4">
        <div className="space-y-2 text-sm text-muted-foreground">
          <p>
            Tu organización supera el máximo de sedes de tu plan ({limit}).
            Hasta que elijas, solo opera la sede principal
            {principal ? <> (<span className="font-medium text-foreground">{principal.name}</span>)</> : null}.
          </p>
          <p>Las sedes que no elijas quedarán pausadas por el plan.</p>
          <p className="font-medium text-foreground">Solo se puede elegir una vez.</p>
        </div>

        <fieldset className="space-y-2">
          <legend className="mb-2 text-[13px] font-medium text-muted-foreground">
            Sedes a conservar
          </legend>
          {sites.map((site) => {
            const checked = selected.includes(site.id);
            return (
              <label
                key={site.id}
                className="flex cursor-pointer items-center gap-2.5 rounded-lg border border-border/70 px-3 py-2"
              >
                <input
                  type="checkbox"
                  className="h-4 w-4 accent-primary"
                  checked={checked}
                  disabled={!checked && selected.length >= limit}
                  onChange={() => toggle(site.id)}
                />
                <span className="min-w-0 flex-1 truncate text-sm text-foreground">
                  {site.name}
                </span>
                <Badge variant={site.type === "WAREHOUSE" ? "info" : "default"}>
                  {SITE_TYPE_LABEL[site.type]}
                </Badge>
                {site.isDefault && <Badge variant="primary">Principal</Badge>}
              </label>
            );
          })}
        </fieldset>

        <p className="text-[13px] text-muted-foreground">
          Puedes conservar hasta {limit} {limit === 1 ? "sede" : "sedes"}. Debe
          quedar al menos una sucursal.
        </p>
      </form>
    </Modal>
  );
}
