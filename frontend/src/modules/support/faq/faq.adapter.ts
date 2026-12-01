import type {
  FaqCreatePayload,
  FaqFieldError,
  FaqItem,
  FaqData,
  FaqFilters,
  FaqPagination,
} from "./faq.types";

const TOPIC_MAX = 120;
const SUBJECT_MAX = 200;
const ANSWER_MAX = 20000;

// A listagem de FAQ vem SEM envelope `data` ({ items, pagination } direto — faq.dto.ts
// `toFaqListDto` é o corpo). A criação/edição/leitura de um item vêm com `data` e são
// desembrulhadas pelo apiData antes de chegar aqui.
export function adaptFaqListResponse(response: unknown, source: FaqData["source"] = "api", fallbackReason?: string): FaqData {
  const payload = readRecord(response);
  const itemsSource = Array.isArray(response) ? response : readArray(payload?.items);
  const items = (itemsSource ?? []).map((item) => adaptFaq(item)).filter((item): item is FaqItem => Boolean(item));

  return {
    items,
    pagination: adaptPagination(payload, items.length),
    source,
    fallbackReason,
  };
}

export function adaptFaqResponse(response: unknown): FaqItem | null {
  return adaptFaq(response);
}

export function filterFaq(items: readonly FaqItem[], filters: { search: string; isActive: FaqFilters["isActive"] }): FaqItem[] {
  const search = normalize(filters.search);

  return items.filter((item) => {
    if (filters.isActive === "active" && !item.isActive) return false;
    if (filters.isActive === "inactive" && item.isActive) return false;
    if (!search) return true;

    return [item.topic, item.subject, item.answer].some((value) => normalize(value).includes(search));
  });
}

export function validateFaq(input: FaqCreatePayload): FaqFieldError[] {
  const errors: FaqFieldError[] = [];

  const topic = (input.topic ?? "").trim();
  if (!topic) errors.push({ field: "topic", message: "Tópico é obrigatório." });
  else if (topic.length > TOPIC_MAX) errors.push({ field: "topic", message: `Tópico deve ter no máximo ${TOPIC_MAX} caracteres.` });

  const subject = (input.subject ?? "").trim();
  if (!subject) errors.push({ field: "subject", message: "Assunto é obrigatório." });
  else if (subject.length > SUBJECT_MAX) errors.push({ field: "subject", message: `Assunto deve ter no máximo ${SUBJECT_MAX} caracteres.` });

  const answer = (input.answer ?? "").trim();
  if (!answer) errors.push({ field: "answer", message: "Resposta é obrigatória." });
  else if (answer.length > ANSWER_MAX) errors.push({ field: "answer", message: `Resposta deve ter no máximo ${ANSWER_MAX} caracteres.` });

  return errors;
}

export function getFaqStatusLabel(isActive: boolean): string {
  return isActive ? "Ativa" : "Inativa";
}

export function getFaqStatusTone(isActive: boolean) {
  return isActive ? ("success" as const) : ("default" as const);
}

// Nada de termo técnico na UI: item global aparece como "todas as organizações".
export function getFaqScopeLabel(isGlobal: boolean): string {
  return isGlobal ? "Todas as organizações" : "Esta organização";
}

export function truncateText(value: string | null | undefined, max = 80): string {
  const text = (value ?? "").trim();
  if (!text) return "—";
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

export function formatFaqDate(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";

  return new Intl.DateTimeFormat("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(date);
}

function adaptFaq(input: unknown): FaqItem | null {
  const item = readRecord(input);
  if (!item) return null;

  const id = readString(item, ["id"]);
  const topic = readString(item, ["topic"]);
  if (!id || !topic) return null;

  return {
    id,
    topic,
    subject: readString(item, ["subject"]) ?? "",
    answer: readString(item, ["answer"]) ?? "",
    isGlobal: readBoolean(item, ["isGlobal", "is_global"]) ?? false,
    isActive: readBoolean(item, ["isActive", "is_active"]) ?? true,
    createdAt: readString(item, ["createdAt", "created_at"]) ?? new Date().toISOString(),
    updatedAt: readString(item, ["updatedAt", "updated_at"]) ?? new Date().toISOString(),
  };
}

function adaptPagination(payload: Record<string, unknown> | undefined, fallbackTotal: number): FaqPagination {
  const pagination = readRecord(payload?.pagination);
  return {
    limit: readNumber(pagination, ["limit"]) ?? 20,
    offset: readNumber(pagination, ["offset"]) ?? 0,
    total: readNumber(pagination, ["total"]) ?? fallbackTotal,
  };
}

function readArray(value: unknown): unknown[] | undefined {
  return Array.isArray(value) ? value : undefined;
}

function readRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function readString(input: Record<string, unknown> | undefined, keys: readonly string[]): string | undefined {
  if (!input) return undefined;
  for (const key of keys) {
    const value = input[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return undefined;
}

function readNumber(input: Record<string, unknown> | undefined, keys: readonly string[]): number | undefined {
  if (!input) return undefined;
  for (const key of keys) {
    const value = input[key];
    const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value) : Number.NaN;
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function readBoolean(input: Record<string, unknown>, keys: readonly string[]): boolean | undefined {
  for (const key of keys) {
    const value = input[key];
    if (typeof value === "boolean") return value;
    if (value === "true") return true;
    if (value === "false") return false;
  }
  return undefined;
}

function normalize(value: string): string {
  return value.trim().toLowerCase();
}
