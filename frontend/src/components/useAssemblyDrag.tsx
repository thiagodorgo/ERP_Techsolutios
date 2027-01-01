import { useEffect, useRef, useState } from "react";
import type { DragEvent, KeyboardEvent } from "react";

export type AssemblySource = { readonly kind: "available" | "existing"; readonly id: string };
export type AssemblyPosition = { readonly section: number; readonly beforeId: string | null };
export const ASSEMBLY_MIME = {
  available: "application/x-erp-assembly-available",
  existing: "application/x-erp-assembly-existing",
} as const;

/** Native drag and keyboard placement. Domain validation stays in the shared click/drop callback. */
export function useAssemblyDrag({ enabled, positions, onPlace }: {
  readonly enabled: boolean;
  readonly positions: readonly AssemblyPosition[];
  readonly onPlace: (source: AssemblySource, position: AssemblyPosition) => void;
}) {
  const active = useRef<{ source: AssemblySource; keyboard: boolean } | null>(null);
  const [source, setSource] = useState<AssemblySource | null>(null);
  const [position, setPosition] = useState<AssemblyPosition | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const same = (a: AssemblyPosition, b: AssemblyPosition) => a.section === b.section && a.beforeId === b.beforeId;
  const valid = (at: AssemblyPosition) => positions.some(p => same(p, at));

  function cancel() {
    active.current = null;
    setSource(null);
    setPosition(null);
  }

  useEffect(() => { if (!enabled) cancel(); }, [enabled]);

  function place(at: AssemblyPosition) {
    const current = active.current;
    if (enabled && current && valid(at)) {
      onPlace(current.source, at);
      setAnnouncement(`Item colocado na seção ${at.section + 1}.`);
    }
    cancel();
  }

  function accepts(event: DragEvent<HTMLElement>) {
    const current = active.current;
    return enabled && current && !current.keyboard && !event.dataTransfer.types.includes("Files") &&
      event.dataTransfer.types.includes(ASSEMBLY_MIME[current.source.kind]);
  }

  function keyboard(event: KeyboardEvent<HTMLElement>, picked?: AssemblySource) {
    if (event.target !== event.currentTarget && (event.target as HTMLElement).tagName !== "BUTTON") return;
    if (enabled && picked && event.shiftKey && event.code === "Space") {
      event.preventDefault();
      event.stopPropagation();
      active.current = { source: picked, keyboard: true };
      setSource(picked);
      setPosition(positions[0] ?? null);
      setAnnouncement("Item escolhido. Use as setas para posicionar, Enter para soltar e Escape para cancelar.");
      return;
    }
    if (!active.current?.keyboard) return;
    if (event.key === "Escape") {
      event.preventDefault();
      cancel();
      setAnnouncement("Arraste cancelado.");
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      if (position) place(position);
    } else if (["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) {
      event.preventDefault();
      const index = position ? positions.findIndex(p => same(p, position)) : 0;
      const next = event.key === "Home" ? 0 : event.key === "End" ? positions.length - 1 :
        Math.max(0, Math.min(positions.length - 1, index + (event.key === "ArrowUp" ? -1 : 1)));
      setPosition(positions[next] ?? null);
      setAnnouncement(`Posição ${next + 1} de ${positions.length}, seção ${(positions[next]?.section ?? 0) + 1}. Enter para soltar.`);
    } else return;
    event.stopPropagation();
  }

  function sourceProps(picked: AssemblySource) {
    return {
      draggable: enabled,
      "data-assembly-item": picked.kind === "existing" ? picked.id : undefined,
      "data-assembly-dragging": source?.kind === picked.kind && source.id === picked.id || undefined,
      "aria-description": enabled ? `${picked.kind === "available" ? "Clique para adicionar." : "Clique para selecionar."} Shift+Espaço para arrastar; setas posicionam, Enter solta e Escape cancela.` : undefined,
      "aria-keyshortcuts": enabled ? "Shift+Space" : undefined,
      onDragStart(event: DragEvent<HTMLElement>) {
        if (!enabled) { event.preventDefault(); return; }
        event.stopPropagation();
        event.dataTransfer.effectAllowed = picked.kind === "available" ? "copy" : "move";
        event.dataTransfer.setData(ASSEMBLY_MIME[picked.kind], picked.id);
        active.current = { source: picked, keyboard: false };
        setSource(picked);
      },
      onDragEnd: cancel,
      onKeyDown: (event: KeyboardEvent<HTMLElement>) => keyboard(event, picked),
    };
  }

  function targetProps(at: AssemblyPosition, after?: AssemblyPosition) {
    const destination = (event: DragEvent<HTMLElement>) => {
      if (!after && at.beforeId === null) {
        // No intervalo entre cartões, usa o próximo cartão, não o fim da seção.
        for (const item of event.currentTarget.querySelectorAll<HTMLElement>("[data-assembly-item]")) {
          const id = item.dataset.assemblyItem;
          if (!id || !valid({ section: at.section, beforeId: id })) continue;
          const box = item.getBoundingClientRect();
          if (event.clientY < box.top + box.height / 2) return { section: at.section, beforeId: id };
        }
        return at;
      }
      const box = event.currentTarget.getBoundingClientRect();
      return after && event.clientY > box.top + box.height / 2 ? after : at;
    };
    return {
      onDragOver(event: DragEvent<HTMLElement>) {
        if (!accepts(event)) {
          // Rejeita a fonte e impede o navegador de abrir um arquivo sobre o rascunho.
          event.preventDefault();
          event.dataTransfer.dropEffect = "none";
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = active.current?.source.kind === "available" ? "copy" : "move";
        setPosition(destination(event));
      },
      onDragLeave(event: DragEvent<HTMLElement>) {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setPosition(null);
      },
      onDrop(event: DragEvent<HTMLElement>) {
        event.preventDefault();
        if (!accepts(event)) return;
        event.stopPropagation();
        const current = active.current;
        if (current && event.dataTransfer.getData(ASSEMBLY_MIME[current.source.kind]) === current.source.id) place(destination(event));
        else cancel();
      },
      onKeyDown: (event: KeyboardEvent<HTMLElement>) => keyboard(event),
    };
  }

  return { source, position, sourceProps, targetProps, cancel, announcement };
}

/** Shares the existing layout: no visible control or wrapper is added. */
export function AssemblyDragAnnouncement({ message }: { readonly message: string }) {
  return <span className="assembly-drag-announcement" role="status" aria-live="polite">{message}</span>;
}
