"use client";

import { useState } from "react";
import { Pencil, Plus, Power, PowerOff, Star } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { ErrorState } from "@/components/ui/ErrorState";
import { Input } from "@/components/ui/Input";
import { Modal } from "@/components/ui/Modal";
import { RowActions } from "@/components/ui/RowActions";
import { useToast } from "@/contexts/ToastContext";
import {
  useCreateCashRegister,
  useUpdateCashRegister,
} from "@/hooks/useCashRegisters";
import { getApiErrorMessage } from "@/lib/api";
import { cn } from "@/lib/utils";
import type { CashRegister, LocationSite } from "@/types";

/**
 * The registers of one site (S13): created, renamed, made the site's default
 * or activated from here. The plan quota is the server's to enforce — the
 * create is refused there when the organization is at its limit — and the
 * page disables the button when the known limit is already reached. A paused
 * site (A3) renders the same list read-only: no create and no per-register
 * actions, because its registers cannot operate while it is paused.
 *
 * The card and the list row both open the site on click, so every control
 * here sits above the card's stretched target (`z-10`) and keeps its events
 * from the row — the menu's and the dialog's included.
 */
export function SiteCashRegisters({
  site,
  registers,
  atRegisterLimit = false,
  readOnly = false,
  registersStatus,
  onRetryRegisters,
  inCell = false,
}: {
  site: LocationSite;
  registers: CashRegister[];
  atRegisterLimit?: boolean;
  readOnly?: boolean;
  /** Set while there is no register list to show: it is not an empty one. */
  registersStatus?: "loading" | "failed";
  onRetryRegisters?: () => void;
  /** The list view's cell: the column header already says "Cajas". */
  inCell?: boolean;
}) {
  const toast = useToast();
  const updateRegister = useUpdateCashRegister();
  // null = dialog closed; "create" = new register; otherwise the register
  // being renamed.
  const [dialog, setDialog] = useState<CashRegister | "create" | null>(null);

  // The one update path: the card actions and the rename dialog both save
  // through here, so a failure reads the same whichever control sent it.
  const applyUpdate = async (
    register: CashRegister,
    data: { name?: string; isDefault?: boolean; active?: boolean },
    successTitle: string,
    successDescription: string = register.name,
  ): Promise<boolean> => {
    try {
      await updateRegister.mutateAsync({ id: register.id, data });
      toast.success(successTitle, { description: successDescription });
      return true;
    } catch (error) {
      toast.error("No se pudo guardar la caja", {
        description: getApiErrorMessage(error, "Inténtalo de nuevo."),
      });
      return false;
    }
  };

  const newRegister = !readOnly && (
    <Button
      size="sm"
      variant="ghost"
      className={cn("relative z-10", inCell && "-ml-3")}
      onClick={(event) => {
        event.stopPropagation();
        setDialog("create");
      }}
      disabled={atRegisterLimit}
      title={atRegisterLimit ? "Máximo de cajas alcanzado" : undefined}
    >
      <Plus className="h-4 w-4" aria-hidden="true" />
      Nueva caja
    </Button>
  );

  return (
    <section
      aria-label={`Cajas de ${site.name}`}
      className={cn(!inCell && "border-t border-border/60 px-4 py-3")}
    >
      {!inCell && (
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-[13px] font-semibold text-foreground">Cajas</h3>
          {newRegister}
        </div>
      )}

      {registersStatus === "loading" ? (
        <p role="status" className="text-[13px] text-muted-foreground">
          Cargando cajas…
        </p>
      ) : registersStatus === "failed" ? (
        <div
          className="relative z-10"
          onClick={(event) => event.stopPropagation()}
        >
          <ErrorState
            message="No se pudieron cargar las cajas."
            retryLabel="Reintentar"
            onRetry={onRetryRegisters}
            className="min-h-0 border-0 bg-transparent px-0 py-2 shadow-none"
          />
        </div>
      ) : registers.length === 0 ? (
        <p className="text-[13px] text-muted-foreground">
          Sin cajas en esta sede.
        </p>
      ) : (
        <ul className="divide-y divide-border/60">
          {registers.map((register) => (
            <li key={register.id} className="flex min-h-11 items-center gap-2 py-1">
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
                <span
                  className={cn(
                    "min-w-0 break-words text-sm text-foreground",
                    !register.active && "text-muted-foreground line-through",
                  )}
                >
                  {register.name}
                </span>
                {register.isDefault && (
                  <Badge variant="primary">Principal</Badge>
                )}
                {!register.active && <Badge variant="warning">Inactiva</Badge>}
              </div>
              {!readOnly && (
                <div
                  className="relative z-10 shrink-0"
                  onClick={(event) => event.stopPropagation()}
                >
                  <RowActions
                    label={`Acciones de caja ${register.name}`}
                    items={[
                      {
                        label: "Renombrar",
                        icon: <Pencil className="h-3.5 w-3.5" aria-hidden="true" />,
                        onSelect: () => setDialog(register),
                        disabled: updateRegister.isPending,
                      },
                      ...(register.isDefault
                        ? []
                        : [
                            {
                              label: "Hacer principal",
                              icon: <Star className="h-3.5 w-3.5" aria-hidden="true" />,
                              onSelect: () =>
                                void applyUpdate(
                                  register,
                                  { isDefault: true },
                                  "Caja principal de la sede",
                                ),
                              disabled: updateRegister.isPending,
                            },
                          ]),
                      {
                        label: register.active ? "Desactivar" : "Activar",
                        icon: register.active ? (
                          <PowerOff className="h-3.5 w-3.5" aria-hidden="true" />
                        ) : (
                          <Power className="h-3.5 w-3.5" aria-hidden="true" />
                        ),
                        onSelect: () =>
                          void applyUpdate(
                            register,
                            { active: !register.active },
                            register.active ? "Caja desactivada" : "Caja activada",
                          ),
                        disabled: updateRegister.isPending,
                      },
                    ]}
                  />
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      {inCell && newRegister}

      {dialog !== null && !readOnly && (
        <div onClick={(event) => event.stopPropagation()}>
          <CashRegisterDialog
            site={site}
            register={dialog === "create" ? null : dialog}
            onClose={() => setDialog(null)}
            onUpdateRegister={applyUpdate}
            isUpdating={updateRegister.isPending}
          />
        </div>
      )}
    </section>
  );
}

/**
 * Create/rename dialog for one register of the site. It owns its form, like
 * the site dialog, and closes only after the server accepts the change.
 */
function CashRegisterDialog({
  site,
  register,
  onClose,
  onUpdateRegister,
  isUpdating,
}: {
  site: LocationSite;
  /** The register being renamed, or null to create a new one. */
  register: CashRegister | null;
  onClose: () => void;
  /** The shared update path the card actions use; resolves false on failure. */
  onUpdateRegister: (
    register: CashRegister,
    data: { name?: string; isDefault?: boolean; active?: boolean },
    successTitle: string,
    successDescription?: string,
  ) => Promise<boolean>;
  isUpdating: boolean;
}) {
  const toast = useToast();
  const createRegister = useCreateCashRegister();
  const [name, setName] = useState(register?.name ?? "");
  const [nameError, setNameError] = useState(false);
  const [isDefault, setIsDefault] = useState(false);
  const isSaving = createRegister.isPending || isUpdating;

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setNameError(true);
      return;
    }
    if (register) {
      const saved = await onUpdateRegister(
        register,
        { name: trimmed },
        "Caja actualizada",
        trimmed,
      );
      if (saved) onClose();
      return;
    }
    try {
      await createRegister.mutateAsync({
        name: trimmed,
        locationId: site.id,
        ...(isDefault ? { isDefault: true } : {}),
      });
      toast.success("Caja creada", { description: trimmed });
      onClose();
    } catch (error) {
      toast.error("No se pudo guardar la caja", {
        description: getApiErrorMessage(
          error,
          "Revisa el nombre de la caja o el cupo del plan.",
        ),
      });
    }
  };

  return (
    <Modal
      isOpen
      onClose={onClose}
      title={register ? "Renombrar caja" : "Nueva caja"}
      size="sm"
      footer={
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancelar
          </Button>
          <Button type="submit" form="cash-register-form" loading={isSaving}>
            {register ? "Guardar" : "Crear caja"}
          </Button>
        </div>
      }
    >
      <form id="cash-register-form" onSubmit={handleSubmit} className="space-y-4">
        <div>
          <Input
            label="Nombre"
            placeholder="Ej: Caja principal"
            value={name}
            maxLength={100}
            required
            aria-invalid={nameError || undefined}
            aria-describedby={nameError ? "cash-register-name-error" : undefined}
            onChange={(event) => {
              setName(event.target.value);
              if (event.target.value.trim()) setNameError(false);
            }}
          />
          {nameError && (
            <p
              id="cash-register-name-error"
              role="alert"
              className="mt-1.5 text-[13px] text-danger-text"
            >
              Ingresa un nombre válido
            </p>
          )}
        </div>
        {!register && (
          <label className="flex cursor-pointer items-center gap-2.5 rounded-lg border border-border/70 px-3 py-2">
            <input
              type="checkbox"
              className="h-4 w-4 accent-primary"
              checked={isDefault}
              onChange={() => setIsDefault((value) => !value)}
            />
            <span className="min-w-0 flex-1 truncate text-sm text-foreground">
              Es la caja principal de esta sede
            </span>
          </label>
        )}
      </form>
    </Modal>
  );
}
