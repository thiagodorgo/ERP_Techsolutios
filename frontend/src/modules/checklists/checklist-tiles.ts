import {
  AlignLeft,
  ArrowLeftRight,
  Camera,
  Car,
  CircleDot,
  ClipboardCheck,
  Images,
  ListChecks,
  MapPin,
  PenLine,
} from "lucide-react";

import type { TenantChecklistStatus } from "./types";

// CHECKLIST P1 PR-02b — mapa canônico de cores/ícones por tipo de componente (CATALOG do
// protótipo Modelos de Checklist.dc.html; lucide equivalente). Extraído da lista (PR-02a) para
// módulo compartilhado: lista, editor e (nos PRs 02c/02d) inspector/preview leem a MESMA fonte —
// token único, nunca cor mágica duplicada.

export type ChecklistComponentTile = {
  readonly Icon: typeof Camera;
  readonly bg: string;
  readonly fg: string;
};

export const CHECKLIST_COMPONENT_TILE: Record<string, ChecklistComponentTile> = {
  vehicle_selector: { Icon: Car, bg: "var(--tela-info-fundo)", fg: "var(--tela-info)" },
  damage_map: { Icon: MapPin, bg: "var(--tela-perigo-fundo)", fg: "var(--tela-perigo-marca)" },
  photo_upload: { Icon: Camera, bg: "var(--tela-ok-fundo)", fg: "var(--tela-ok)" },
  observation: { Icon: AlignLeft, bg: "var(--surface-panel-muted)", fg: "var(--tela-texto-2)" },
  comparison: { Icon: ArrowLeftRight, bg: "var(--tela-info-fundo)", fg: "var(--tela-info)" },
  acknowledgement: { Icon: ClipboardCheck, bg: "var(--tela-roxo-fundo)", fg: "var(--tela-roxo)" },
  before_after: { Icon: Images, bg: "var(--tela-aviso-fundo)", fg: "var(--tela-aviso)" },
  single_choice: { Icon: CircleDot, bg: "var(--tela-ceu-fundo)", fg: "var(--tela-ceu)" },
  multi_choice: { Icon: ListChecks, bg: "var(--tela-ceu-fundo)", fg: "var(--tela-ceu)" },
  signature: { Icon: PenLine, bg: "var(--tela-roxo-fundo)", fg: "var(--tela-roxo)" },
};

// Fallback do protótipo: componente de tipo desconhecido (ou modelo vazio) usa o tile de Foto.
export const CHECKLIST_DEFAULT_TILE: ChecklistComponentTile = CHECKLIST_COMPONENT_TILE.photo_upload;

export function resolveChecklistComponentTile(type: string): ChecklistComponentTile {
  return CHECKLIST_COMPONENT_TILE[type] ?? CHECKLIST_DEFAULT_TILE;
}

// Pills de situação — tokens exatos do protótipo (STATUS).
export const CHECKLIST_STATUS_TONE: Record<TenantChecklistStatus, { readonly bg: string; readonly fg: string }> = {
  draft: { bg: "var(--tela-neutro-fundo)", fg: "var(--tela-texto-2)" },
  published: { bg: "var(--tela-ok-fundo-2)", fg: "var(--tela-ok)" },
  inactive: { bg: "var(--tela-neutro-fundo)", fg: "var(--tela-texto-3)" },
  archived: { bg: "var(--tela-neutro-fundo)", fg: "var(--tela-texto-4)" },
};
