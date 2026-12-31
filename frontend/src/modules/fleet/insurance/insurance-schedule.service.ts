// clseguro-2812 · F4-SEGURO — service frontend da AGENDA DE PARCELAS do seguro. Base /api/v1:
//   GET    /insurance-policies/:id/payable/installments          → estado da agenda (ou vazio)
//   GET    /insurance-policies/:id/payable/installments/preview  → sugestão (1ª data + quantidade; nada grava)
//   POST   /insurance-policies/:id/payable/installments          → grava (sugestão OU grade corrigida)
//   DELETE /insurance-policies/:id/payable                        → retira TODAS as não pagas (ou nenhuma)
// Permissão HERDA o RBAC financeiro (financial_titles:read/create/update + insurance_policies:read +
// screen:fleet.insurance) — o backend é a autoridade final; a UI só molda/esconde. D-007: mock/erro →
// "sem agenda" honesto; 403 → forbidden (sem Financeiro/permissão). NUNCA fabrica parcela.
import { isMockMode } from "../../../config/env";
import { ApiError, apiRequest } from "../../../services/api/client";
import type { InsuranceApiContext } from "./insurance.types";
import type {
  InsuranceScheduleInstallment,
  InsuranceScheduleLaunchBody,
  InsuranceSchedulePreview,
  InsuranceScheduleView,
} from "./insurance-schedule.types";
import { emptyInsuranceSchedule } from "./insurance-schedule.types";

const installmentsPath = (id: string) => `/insurance-policies/${encodeURIComponent(id)}/payable/installments`;
const payablePath = (id: string) => `/insurance-policies/${encodeURIComponent(id)}/payable`;

// Teto do produto (o backend MAX_INSTALLMENTS é a autoridade; espelhado para feedback imediato na tela).
export const MAX_INSTALLMENTS = 99;

// Validação do plano (1ª data + quantidade) — PURA, espelha o backend; feedback imediato antes do GET
// preview. Mora no service (sem lucide-react) para ser testável sem o render do componente.
export function validatePlan(firstDueDate: string, count: string): string[] {
  const found: string[] = [];
  if (!firstDueDate.trim() || Number.isNaN(Date.parse(firstDueDate))) found.push("Informe a data do 1º vencimento.");
  const n = Number(count);
  if (!count.trim() || !Number.isInteger(n) || n < 1 || n > MAX_INSTALLMENTS) {
    found.push(`Informe uma quantidade de parcelas entre 1 e ${MAX_INSTALLMENTS}.`);
  }
  return found;
}

// GET da agenda. data.installments vazio ⇒ apólice SEM conta a pagar ativa (não lançada).
export async function getInsuranceSchedule(context: InsuranceApiContext, id: string): Promise<InsuranceScheduleView> {
  if (isMockMode()) return emptyInsuranceSchedule("mock"); // D-007: sem parcela fabricada em mock
  if (!id) return emptyInsuranceSchedule("api"); // registro ainda sem id
  try {
    const raw = await apiRequest<unknown>(installmentsPath(id), context);
    return { ...adaptSchedule(readData(raw)), source: "api", forbidden: false };
  } catch (err) {
    if (err instanceof ApiError && err.status === 403) return emptyInsuranceSchedule("fallback", true);
    return emptyInsuranceSchedule("fallback"); // erro real → "sem agenda" honesto
  }
}

// GET da sugestão (preview): o servidor calcula datas (fim de mês curto) e valores (resíduo nas primeiras).
// Erros propagam (ApiError) — o componente traduz para feedback inline (ex.: quantidade fora de 1..99).
export async function previewInsuranceSchedule(
  context: InsuranceApiContext,
  id: string,
  firstDueDate: string,
  installmentCount: number,
  intervalMonths?: number,
): Promise<InsuranceSchedulePreview> {
  const query = new URLSearchParams({ first_due_date: firstDueDate, installment_count: String(installmentCount) });
  if (intervalMonths && Number.isFinite(intervalMonths)) query.set("interval_months", String(intervalMonths));
  const raw = await apiRequest<unknown>(`${installmentsPath(id)}/preview?${query.toString()}`, context);
  return adaptPreview(readData(raw));
}

// POST: grava a agenda (sugestão {first_due_date, installment_count} OU grade corrigida {installments:[…]}).
// 201 { data: { totalAmount, installments:[…] } }. Erros propagam (409 já lançada · 422 soma/período · 400).
export async function launchInsuranceSchedule(
  context: InsuranceApiContext,
  id: string,
  body: InsuranceScheduleLaunchBody,
): Promise<InsuranceSchedulePreview> {
  const raw = await apiRequest<unknown>(installmentsPath(id), { ...context, method: "POST", body });
  return adaptPreview(readData(raw));
}

// DELETE: retira a agenda inteira (todas as não pagas, ou nenhuma). 200 { data: { removed, kept } }.
// Devolve quantas saíram e quantas ficaram de pé (parcela paga não muda). 409 só-pagas · 404 sem agenda.
export async function removeInsuranceSchedule(
  context: InsuranceApiContext,
  id: string,
): Promise<{ readonly removed: number; readonly kept: number }> {
  const raw = await apiRequest<unknown>(payablePath(id), { ...context, method: "DELETE" });
  const data = readData(raw) as { removed?: unknown[]; kept?: unknown[] } | null;
  return { removed: Array.isArray(data?.removed) ? data!.removed.length : 0, kept: Array.isArray(data?.kept) ? data!.kept.length : 0 };
}

// Normalização DEFENSIVA da agenda (D-007): sem identidade honesta (titleId) a parcela é descartada.
export function adaptSchedule(raw: unknown): { totalAmountCents: number; installments: InsuranceScheduleInstallment[] } {
  const row = (raw ?? {}) as Record<string, unknown>;
  const list = Array.isArray(row.installments) ? row.installments : [];
  const installments = list.flatMap((item) => {
    const r = item as Record<string, unknown>;
    const titleId = typeof r.titleId === "string" && r.titleId.trim() ? r.titleId : null;
    if (!titleId) return [];
    return [
      {
        titleId,
        number: typeof r.number === "number" ? r.number : null,
        label: typeof r.label === "string" ? r.label : null,
        dueDate: readString(r.dueDate),
        amount: readNumber(r.amount),
        paidAmount: readNumber(r.paidAmount),
        status: readString(r.status) || "open",
        competencia: readString(r.competencia),
      } as InsuranceScheduleInstallment,
    ];
  });
  const totalAmountCents = Number.isFinite(Number(row.totalAmountCents)) ? Number(row.totalAmountCents) : 0;
  return { totalAmountCents, installments };
}

// Normalização DEFENSIVA da sugestão/lançamento: { totalAmount (reais), installments:[{number,label,dueDate,amount}] }.
export function adaptPreview(raw: unknown): InsuranceSchedulePreview {
  const row = (raw ?? {}) as Record<string, unknown>;
  const list = Array.isArray(row.installments) ? row.installments : [];
  const installments = list.map((item, index) => {
    const r = item as Record<string, unknown>;
    return {
      number: typeof r.number === "number" ? r.number : index + 1,
      label: readString(r.label) || `${index + 1}`,
      dueDate: readString(r.dueDate),
      amount: readNumber(r.amount),
    };
  });
  return { totalAmount: readNumber(row.totalAmount), installments };
}

function readString(value: unknown): string {
  return typeof value === "string" && value.trim() ? value : "";
}
function readNumber(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : 0;
}

// GET/POST/DELETE envelopam em { data }. Desembrulha de forma defensiva.
function readData(response: unknown): unknown {
  if (response && typeof response === "object" && "data" in response) return (response as { data?: unknown }).data;
  return response;
}
