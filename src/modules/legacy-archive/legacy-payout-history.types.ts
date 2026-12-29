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
};

export type LegacyPayoutFilter = { readonly processId?: string; readonly from?: string; readonly to?: string; readonly status?: string };
export type LegacyPayoutCursor = { readonly date: string | null; readonly id: string };
export type LegacyPayoutListInput = LegacyPayoutFilter & { readonly limit: number; readonly cursor?: LegacyPayoutCursor };

export interface LegacyPayoutHistoryReader {
  listCandidates(tenantId: string, filter: LegacyPayoutFilter): Promise<readonly LegacyPayoutCandidate[]>;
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
