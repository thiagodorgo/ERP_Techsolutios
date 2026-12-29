import type { AuthorityUnitDraft, AuthorityUnitItem, AuthorityUnitKind, AuthorityUnitNode, UnitYards } from "./authority-units.types";

export const UNIT_KINDS: readonly AuthorityUnitKind[] = ["ORGAO", "DELEGACIA", "UOP", "SETOR"];
export const UNIT_KIND_LABEL: Readonly<Record<AuthorityUnitKind, string>> = {
  ORGAO: "Órgão",
  DELEGACIA: "Delegacia",
  UOP: "Unidade operacional",
  SETOR: "Setor",
};

const record = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
const text = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value.trim() : null);

export function toAuthorityUnit(value: unknown): AuthorityUnitItem {
  const source = record(value);
  const id = text(source?.id);
  const name = text(source?.name);
  const kind = UNIT_KINDS.find((known) => known === source?.kind);
  if (!source || !id || !name || !kind || typeof source.isActive !== "boolean") throw new Error("Resposta inesperada do cadastro de unidades.");
  return {
    id,
    name,
    kind,
    isActive: source.isActive,
    parentUnitId: text(source.parentUnitId),
    defaultYardId: text(source.defaultYardId),
    createdAt: text(source.createdAt),
    updatedAt: text(source.updatedAt),
  };
}

/** Resposta fora do formato é erro, nunca lista vazia. */
export function toAuthorityUnits(value: unknown): AuthorityUnitItem[] {
  const data = record(value)?.data;
  if (!Array.isArray(data)) throw new Error("Resposta inesperada do cadastro de unidades.");
  return data.map(toAuthorityUnit);
}

export function toUnitYards(value: unknown): UnitYards {
  const source = record(value);
  if (!source || !Array.isArray(source.items)) throw new Error("Resposta inesperada dos pátios da unidade.");
  return {
    defaultYardId: text(source.defaultYardId),
    items: source.items.map((raw) => {
      const item = record(raw);
      const id = text(item?.id);
      const name = text(item?.name);
      if (!item || !id || !name || typeof item.active !== "boolean" || typeof item.selected !== "boolean") throw new Error("Resposta inesperada dos pátios da unidade.");
      return { id, name, active: item.active, selected: item.selected };
    }),
  };
}

/** Coloca cada unidade logo abaixo da superior, em ordem alfabética dentro de cada nível. */
export function buildUnitTree(items: readonly AuthorityUnitItem[]): AuthorityUnitNode[] {
  const known = new Set(items.map((item) => item.id));
  const byParent = new Map<string | null, AuthorityUnitItem[]>();
  for (const item of [...items].sort((left, right) => left.name.localeCompare(right.name, "pt-BR"))) {
    const parent = item.parentUnitId && known.has(item.parentUnitId) ? item.parentUnitId : null;
    byParent.set(parent, [...(byParent.get(parent) ?? []), item]);
  }
  const nodes: AuthorityUnitNode[] = [];
  const placed = new Set<string>();
  const place = (item: AuthorityUnitItem, path: readonly string[]) => {
    if (placed.has(item.id)) return;
    placed.add(item.id);
    const children = byParent.get(item.id) ?? [];
    nodes.push({ ...item, depth: path.length, order: nodes.length, path, childIds: children.map((child) => child.id) });
    for (const child of children) place(child, [...path, item.name]);
  };
  for (const root of byParent.get(null) ?? []) place(root, []);
  for (const item of items) place(item, []);
  return nodes;
}

/** A própria unidade e tudo o que está abaixo dela: nenhuma dessas pode ser a superior. */
export function unitAndDescendants(items: readonly AuthorityUnitItem[], unitId: string): Set<string> {
  const found = new Set([unitId]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const item of items) {
      if (item.parentUnitId && found.has(item.parentUnitId) && !found.has(item.id)) {
        found.add(item.id);
        grew = true;
      }
    }
  }
  return found;
}

export function normalizeText(value: string): string {
  return value.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLocaleLowerCase("pt-BR").trim();
}

export const sameName = (left: string, right: string): boolean => normalizeText(left) === normalizeText(right);

export function validateUnitDraft(draft: AuthorityUnitDraft): Partial<Record<"name" | "yard", string>> {
  const errors: Partial<Record<"name" | "yard", string>> = {};
  const name = draft.name.trim();
  if (!name) errors.name = "Informe o nome.";
  else if (name.length < 2 || name.length > 200) errors.name = "O nome precisa ter de 2 a 200 letras.";
  if (!draft.defaultYardId) errors.yard = "Escolha o pátio que atende.";
  return errors;
}

export function toUnitBody(draft: AuthorityUnitDraft) {
  return { kind: draft.kind, name: draft.name.trim(), parent_unit_id: draft.parentUnitId, default_yard_id: draft.defaultYardId };
}

/** Na edição só vai o que a pessoa mudou. */
export function toUnitChanges(current: AuthorityUnitItem, draft: AuthorityUnitDraft): Partial<ReturnType<typeof toUnitBody>> {
  const body = toUnitBody(draft);
  return {
    ...(body.kind !== current.kind ? { kind: body.kind } : {}),
    ...(body.name !== current.name ? { name: body.name } : {}),
    ...(body.parent_unit_id !== current.parentUnitId ? { parent_unit_id: body.parent_unit_id } : {}),
    ...(body.default_yard_id !== current.defaultYardId ? { default_yard_id: body.default_yard_id } : {}),
  };
}

export function sameUnit(item: AuthorityUnitItem, draft: AuthorityUnitDraft): boolean {
  return Object.keys(toUnitChanges(item, draft)).length === 0;
}

export function formatDay(value: string | null): string {
  const date = value ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime()) ? new Intl.DateTimeFormat("pt-BR").format(date) : "—";
}
