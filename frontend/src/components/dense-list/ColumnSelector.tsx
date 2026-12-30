import { Columns3 } from "lucide-react";
import type { CSSProperties } from "react";
import { useRef, useState } from "react";

import { Button, Checkbox } from "../ui";
import type { ColumnOption } from "./columnVisibility";

// B-LEG-M01-02 — seletor de colunas da biblioteca (o "Colunas" que a Conferência de Remunerações já usa: botão
// secundário pequeno + painel de caixas de seleção). Quem usa guarda a escolha por usuário com `columnVisibility.ts`.
// As colunas travadas (identificação, ações) não aparecem no painel: nunca somem.
const panelStyle: CSSProperties = {
  display: "flex",
  gap: "var(--space-12)",
  flexWrap: "wrap",
  padding: "var(--space-10)",
  border: "1px solid var(--border)",
  borderRadius: "var(--radius-md, 10px)",
};

export type ColumnPreset = {
  readonly label: string;
  readonly columns: readonly string[];
};

export function ColumnSelector({
  options,
  visible,
  onToggle,
  presets = [],
  onPreset,
  defaultOpen = false,
  menu = false,
  saveError,
}: {
  options: readonly ColumnOption[];
  visible: readonly string[];
  onToggle: (columnKey: string) => void;
  presets?: readonly ColumnPreset[];
  onPreset?: (columns: readonly string[]) => void;
  defaultOpen?: boolean;
  menu?: boolean;
  saveError?: string;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const container = useRef<HTMLDivElement>(null);
  const visibleSet = new Set(visible);
  return (
    <div
      ref={container}
      className={menu ? "column-selector column-selector--menu" : "column-selector"}
      onBlur={menu ? (event) => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      } : undefined}
      onKeyDown={menu ? (event) => {
        if (event.key !== "Escape" || !open) return;
        event.stopPropagation();
        setOpen(false);
        container.current?.querySelector("button")?.focus();
      } : undefined}
    >
      <Button type="button" size="sm" variant="secondary" onClick={() => setOpen((current) => !current)} aria-expanded={open} aria-label="Selecionar colunas visíveis">
        <Columns3 size={14} aria-hidden /> Colunas
      </Button>
      {open ? (
        <div className="column-selector__panel" style={{ ...panelStyle, display: menu ? "grid" : panelStyle.display }} role="group" aria-label="Colunas visíveis">
          {options
            .filter((option) => !option.locked)
            .map((option) => (
              <Checkbox key={option.key} label={option.label} checked={visibleSet.has(option.key)} onChange={() => onToggle(option.key)} />
            ))}
          {onPreset
            ? presets.map((preset) => (
                <Button key={preset.label} type="button" size="sm" variant="secondary" onClick={() => onPreset(preset.columns)}>
                  {preset.label}
                </Button>
              ))
            : null}
        </div>
      ) : null}
      {saveError ? <p role="status">{saveError}</p> : null}
    </div>
  );
}
