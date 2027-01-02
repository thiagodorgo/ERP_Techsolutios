// Barra das caixas móveis: um botão por caixa (coberta vem à frente, aberta fecha, minimizada ou fechada abre).

import { RotateCcw } from "lucide-react";
import type { ReactNode } from "react";

import type { FloatingBoxesApi } from "./useFloatingBoxes";

export type FloatingBoxBarItem = {
  readonly id: string;
  readonly label: string;
  readonly icon: ReactNode;
  readonly count?: number | null;
  readonly disabled?: boolean;
};

export function FloatingBoxBar({ api, items, label }: {
  readonly api: FloatingBoxesApi;
  readonly items: readonly FloatingBoxBarItem[];
  readonly label: string;
}) {
  return (
    <div className="opmap-bar" role="toolbar" aria-label={label}>
      {items.map((item) => {
        const box = api.boxes[item.id];
        const state = !box?.aberta ? "fechada" : box.min ? "minimizada" : "aberta";
        const count = item.count === null || item.count === undefined ? "" : `, ${item.count}`;
        return (
          <button
            key={item.id}
            ref={(element) => api.registerBarButton(item.id, element)}
            type="button"
            className="opmap-bar__btn"
            data-bar={item.id}
            data-state={state}
            aria-pressed={state === "aberta"}
            aria-label={`${item.label}${count}, ${state}`}
            title={item.label}
            disabled={item.disabled}
            onClick={() => api.clickBar(item.id)}
          >
            {item.icon}
            <span className="opmap-bar__label">{item.label}</span>
            {count ? <span className="opmap-cnt">{item.count}</span> : null}
          </button>
        );
      })}
      <button type="button" className="opmap-bar__btn" aria-label="Restaurar posições" title="Restaurar posições" onClick={api.restore}>
        <RotateCcw size={16} aria-hidden="true" />
        <span className="opmap-bar__label">Restaurar posições</span>
      </button>
    </div>
  );
}
