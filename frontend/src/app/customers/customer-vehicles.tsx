"use client";

import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { useCreateCustomerVehicle, useCustomerVehicles, useUpdateCustomerVehicle } from "@/hooks/useCustomerVehicles";
import { getApiErrorMessage } from "@/lib/api";

export function CustomerVehicles({ customerId, children }: { customerId: string; children?: React.ReactNode }) {
  const { data: vehicles, isLoading, isError } = useCustomerVehicles(customerId);
  const create = useCreateCustomerVehicle();
  const update = useUpdateCustomerVehicle();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [plate, setPlate] = useState("");
  const [model, setModel] = useState("");
  const [error, setError] = useState("");
  const [isAdding, setIsAdding] = useState(false);
  const isFormOpen = isAdding || editingId !== null;

  function closeForm() {
    setIsAdding(false);
    setEditingId(null);
    setPlate("");
    setModel("");
    setError("");
  }

  async function addVehicle() {
    if (!plate.trim()) {
      setError("Ingresa una placa.");
      return;
    }
    try {
      setError("");
      if (editingId) {
        await update.mutateAsync({ customerId, vehicleId: editingId, plate: plate.trim(), model: model.trim() });
      } else {
        await create.mutateAsync({ customerId, plate: plate.trim(), ...(model.trim() ? { model: model.trim() } : {}) });
      }
      closeForm();
    } catch (cause) {
      setError(getApiErrorMessage(cause, "No se pudo agregar el vehículo."));
    }
  }

  return (
    <div role="group" aria-label="Vehículos" className="space-y-3 border-t border-border/60 pt-4">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-[13px] font-semibold text-muted-foreground">Vehículos</h3>
        {!isFormOpen && (
          <Button type="button" size="sm" variant="secondary" onClick={() => setIsAdding(true)}>Agregar vehículo</Button>
        )}
      </div>
      {children}
      {isLoading && <p role="status" className="text-[13px] text-muted-foreground">Cargando vehículos...</p>}
      {isError && <p role="alert" className="text-[13px] text-danger-text">No se pudieron cargar los vehículos.</p>}
      {vehicles && vehicles.length > 0 && (
        <ul className="divide-y divide-border/60 text-sm">
          {vehicles.map((vehicle) => (
            <li key={vehicle.id} className="flex items-center justify-between gap-2 py-1 first:pt-0 last:pb-0">
              <span className="min-w-0 break-words">{vehicle.plate}{vehicle.model ? ` · ${vehicle.model}` : ""}</span>
              <Button type="button" size="sm" variant="ghost" aria-label={`Editar ${vehicle.plate}`} onClick={() => { setEditingId(vehicle.id); setPlate(vehicle.plate); setModel(vehicle.model ?? ""); }}>Editar</Button>
            </li>
          ))}
        </ul>
      )}
      {isFormOpen && (
        <>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Input label="Placa" value={plate} onChange={(event) => setPlate(event.target.value)} maxLength={40} />
            <Input label="Modelo" value={model} onChange={(event) => setModel(event.target.value)} maxLength={120} />
          </div>
          {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="secondary" onClick={addVehicle} loading={create.isPending || update.isPending}>Guardar vehículo</Button>
            <Button type="button" variant="ghost" onClick={closeForm}>{editingId ? "Cancelar edición" : "Cancelar vehículo"}</Button>
          </div>
        </>
      )}
    </div>
  );
}
