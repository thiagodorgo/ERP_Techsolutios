// B-LEG-M05-04a — repasse gravado pelo sistema antigo, só para consulta. Nada aqui é recalculado com a regra de hoje.

/** O mínimo do grupo para decidir quem enxerga, contar e paginar, antes de ler qualquer valor. */
export type LegacyPayoutScopeCandidate = {
  readonly groupKey: string;
  readonly processId: string | null;
  readonly branchId: string | null;
  readonly yardId: string | null;
};

export type LegacyPayoutCandidate = LegacyPayoutScopeCandidate & {
  readonly id: string;
  /** Data gravada da quitação ou, sem ela, da emissão (`AAAA-MM-DD`). */
  readonly date: string | null;
};

export type LegacyPayoutPartRow = {
  readonly recordId: string;
  readonly groupKey: string;
  /** Colunas do sistema antigo, como texto. */
  readonly payload: Readonly<Record<string, string | null>>;
  /** Linha da carga M03: `cc_saldo` em centavos inteiros. Ausente ou falso: reais, como o antigo escrevia. */
  readonly balanceInCents?: boolean;
};

export type LegacyPayoutFilter = { readonly processId?: string; readonly from?: string; readonly to?: string; readonly status?: string };
export type LegacyPayoutCursor = { readonly date: string | null; readonly id: string };
export type LegacyPayoutListInput = LegacyPayoutFilter & { readonly limit: number; readonly cursor?: LegacyPayoutCursor };

/** Recorte de alcance que vai para o SQL: quem é de um pátio/filial não baixa (nem conta) os demais. */
export type LegacyPayoutScopeRestriction = {
  readonly organizationWide: boolean;
  readonly branchIds: ReadonlySet<string>;
  readonly yardIds: ReadonlySet<string>;
};

export type LegacyPayoutPage = { readonly limit: number; readonly cursor?: LegacyPayoutCursor };

export type LegacyPayoutCandidates = { readonly candidates: readonly LegacyPayoutCandidate[]; readonly hasMore: boolean };

export interface LegacyPayoutHistoryReader {
  /** Página de candidatos da organização, já recortada pelo alcance e ordenada; busca no máximo `page.limit + 1` para saber se há mais. */
  listCandidates(tenantId: string, scope: LegacyPayoutScopeRestriction, filter: LegacyPayoutFilter, page: LegacyPayoutPage): Promise<LegacyPayoutCandidates>;
  /** Total de grupos autorizados, com o mesmo recorte e filtro da lista — sem transferir a página. */
  countCandidates(tenantId: string, scope: LegacyPayoutScopeRestriction, filter: LegacyPayoutFilter): Promise<number>;
  findCandidate(tenantId: string, recordId: string): Promise<LegacyPayoutCandidate | null>;
  listPartsForGroups(tenantId: string, groupKeys: readonly string[]): Promise<readonly LegacyPayoutPartRow[]>;
}

export type LegacyPayoutPartDto = {
  readonly role: "yard" | "manager" | "unknown";
  readonly status: string | null;
  readonly amountCents: number | null;
  readonly balanceCents: number | null;
  readonly feeCents: number | null;
  readonly taxCents: number | null;
  readonly municipalTaxCents: number | null;
  readonly issuedAt: string | null;
  readonly dueAt: string | null;
  readonly paidAt: string | null;
};

export type LegacyPayoutGroupDto = {
  readonly id: string;
  readonly processId: string | null;
  readonly legacyChargeLabel: string;
  readonly date: string | null;
  readonly status: string | null;
  /** Valor da cobrança e impostos: o sistema antigo os repetia nas duas linhas; aqui contam uma vez. */
  readonly amountCents: number | null;
  readonly taxCents: number | null;
  readonly municipalTaxCents: number | null;
  readonly parts: readonly LegacyPayoutPartDto[];
  readonly incomplete: boolean;
  readonly warning: string;
};
