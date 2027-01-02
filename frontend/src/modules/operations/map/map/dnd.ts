import { isAllocatableFieldLocationStatus } from "./mapMarkers";
import type { FieldLocationStatus } from "../operations-map.types";

/**
 * J-MAPAS-10 (PLANO-MAPA-PIXEL, D5.3) — núcleo PURO do drag-and-drop nativo HTML5 (ZERO lib):
 * arrastar um card de OS recebida até a linha do técnico aloca. Payload MÍNIMO (LGPD §12):
 * SÓ o id da OS no tipo "text/os" (verbatim do protótipo) — nunca coordenada/PII.
 * Separado dos componentes para ser testável em node --test sem DOM.
 */

export const OS_DRAG_MIME = "text/os";

type DataTransferLike = {
  setData(format: string, data: string): void;
  getData(format: string): string;
  effectAllowed?: string;
  dropEffect?: string;
};

/** dragstart do card de OS: grava SÓ o id no payload "text/os". */
export function beginWorkOrderDrag(dataTransfer: DataTransferLike, workOrderId: string): void {
  dataTransfer.setData(OS_DRAG_MIME, workOrderId);
  dataTransfer.effectAllowed = "move";
}

/** drop na linha do técnico: lê o id da OS do payload; vazio/ausente → null (drop ignorado). */
export function readDraggedWorkOrderId(dataTransfer: DataTransferLike): string | null {
  const id = dataTransfer.getData(OS_DRAG_MIME);
  return id ? id : null;
}

/**
 * Técnico explicitamente indisponível (pausado, offline, bloqueado) NÃO aceita drop; status
 * ausente (`unknown`) aceita — o backend decide. Sem a permissão de alocar (field_dispatch:create)
 * nenhum drop é aceito (gating D5).
 */
export function canDropOnTechnician(status: FieldLocationStatus, canAllocate: boolean): boolean {
  return canAllocate && isAllocatableFieldLocationStatus(status);
}

/** Soltar no mapa: o canvas acha o técnico; aqui se decide se ele recebe. */
export function resolveMapDropTarget<T extends { readonly status: FieldLocationStatus }>(location: T | null | undefined, canAllocate: boolean): T | null {
  if (!location) return null;
  if (!canDropOnTechnician(location.status, canAllocate)) return null;
  return location;
}

/** O técnico desenhado mais perto do ponteiro, dentro do raio do marcador. */
export function nearestOnScreen<T>(pointer: { readonly x: number; readonly y: number }, points: readonly { readonly item: T; readonly x: number; readonly y: number }[], radius = 28): T | null {
  let best: T | null = null;
  let bestDistance = radius;
  for (const point of points) {
    const distance = Math.hypot(point.x - pointer.x, point.y - pointer.y);
    if (distance <= bestDistance) { best = point.item; bestDistance = distance; }
  }
  return best;
}
