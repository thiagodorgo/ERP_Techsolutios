// clseguro-2812 · B-FROTA-INTERLIGADA F4-SEGURO (D-DONO-3012-SEGURO-PARCELAS) — tipos da AGENDA DE
// PARCELAS do seguro da frota no front. O backend é a autoridade: a pessoa informa a 1ª data e a
// quantidade, o sistema SUGERE datas/valores (GET preview), ela CORRIGE na grade e grava (POST). Uma
// conta a pagar por parcela, uma vez só. D-007: a UI NUNCA fabrica parcela — o estado "tem agenda" é
// DERIVADO do GET (installments.length > 0), nunca de flag local.

// Uma parcela já gravada (GET /payable/installments). `number`/`label` null = título único legado (sem
// parcela) que porventura ocupe a origem; a agenda parcelada sempre traz number 1..N e label "01/03".
export type InsuranceScheduleInstallment = {
  readonly titleId: string;
  readonly number: number | null;
  readonly label: string | null;
  readonly dueDate: string; // ISO
  readonly amount: number; // reais (2 casas)
  readonly paidAmount: number; // reais — parcela paga não muda
  readonly status: string; // enum de negócio (open/paid…); humanizado na UI, nunca cru como principal
  readonly competencia: string; // 'YYYY-MM'
};

export type InsuranceScheduleSource = "api" | "mock" | "fallback";

// Estado da agenda lida do backend (honesto: sem agenda → installments vazio).
export type InsuranceScheduleView = {
  readonly totalAmountCents: number;
  readonly installments: readonly InsuranceScheduleInstallment[];
  readonly source: InsuranceScheduleSource;
  readonly forbidden: boolean; // 403 → sem Financeiro habilitado ou sem permissão (não é queda)
};

// Sugestão do servidor (GET preview): valores em reais, datas ISO. Nada é gravado aqui.
export type InsurancePreviewInstallment = {
  readonly number: number;
  readonly label: string;
  readonly dueDate: string; // ISO
  readonly amount: number; // reais
};

export type InsuranceSchedulePreview = {
  readonly totalAmount: number; // reais (= prêmio)
  readonly installments: readonly InsurancePreviewInstallment[];
};

// Linha da grade CORRIGÍVEL pela pessoa antes de gravar (data + valor editáveis).
export type InsuranceScheduleDraftRow = {
  readonly label: string; // "01/03" — só leitura (identidade da parcela)
  dueDate: string; // valor de <input type="date"> (YYYY-MM-DD)
  amount: string; // valor em pt-BR editável (ex.: "333,34")
};

// Corpo do POST: ou a sugestão (1ª data + quantidade) ou a grade corrigida (soma exata ao centavo).
export type InsuranceScheduleLaunchBody =
  | { readonly first_due_date: string; readonly installment_count: number; readonly interval_months?: number }
  | { readonly installments: readonly { readonly due_date: string; readonly amount: number }[] };

// Estado "sem agenda" honesto (mock/erro/registro sem id): nunca fabrica parcela (D-007).
export function emptyInsuranceSchedule(source: InsuranceScheduleSource, forbidden = false): InsuranceScheduleView {
  return { totalAmountCents: 0, installments: [], source, forbidden };
}
