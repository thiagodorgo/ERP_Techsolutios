import { Ban, Pencil, RotateCcw } from "lucide-react";
import type { ReactNode } from "react";

import { StatusPill } from "../../../../components/patterns";
import { Button } from "../../../../components/ui";

export function RegistryStatus({ active }: { readonly active: boolean }) {
  return active ? (
    <StatusPill sm label="Ativa" bg="var(--ps-ok-fundo)" fg="var(--ps-ok)" dot="var(--ps-ok)" />
  ) : (
    <StatusPill sm label="Inativa" bg="var(--ps-superficie-2)" fg="var(--ps-texto-mudo)" dot="var(--ps-texto-mudo)" />
  );
}

export function RegistryActions({ name, active, onEdit, onToggle, children }: { readonly name: string; readonly active: boolean; readonly onEdit: () => void; readonly onToggle: () => void; readonly children?: ReactNode }) {
  return (
    <div className="pat-ab-detail-actions">
      <Button type="button" size="sm" variant="secondary" aria-label={`Editar ${name}`} onClick={onEdit}>
        <Pencil size={14} aria-hidden /> Editar
      </Button>
      {children}
      <Button type="button" size="sm" variant="secondary" aria-label={`${active ? "Desativar" : "Reativar"} ${name}`} onClick={onToggle}>
        {active ? <Ban size={14} aria-hidden /> : <RotateCcw size={14} aria-hidden />} {active ? "Desativar" : "Reativar"}
      </Button>
    </div>
  );
}
