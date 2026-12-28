// B-LEG-M05-02 02a — tipos da configuração tributária do repasse (plano R1.1/R2.2, CA-05).
// O repasse tem resolvedor próprio: não reutiliza FiscalTaxRule nem toca src/modules/fiscal/.
// As taxas seguem a representação do motor (payout-allocation.engine.ts:18-19): string de porcentagem
// exata de 0 a 100 ("5", "3.5"), normalizada para 6 casas decimais no snapshot resolvido.

/** Vigência da organização (futuro TenantPayoutSetting): os dois tributos, já carregada por organização. */
export type TenantPayoutTaxSetting = {
  readonly id: string;
  /** Imposto de nota: somente a organização configura; o pátio nunca configura invoice. */
  readonly invoiceTaxRate: string;
  readonly municipalTaxRate: string;
  readonly validFrom: Date;
  /** null = vigência aberta (sem fim). */
  readonly validTo: Date | null;
};

/** Vigência do pátio (futuro YardPayoutTaxSetting): somente a substituição municipal, já carregada por pátio. */
export type YardPayoutTaxSetting = {
  readonly id: string;
  readonly municipalTaxRate: string;
  readonly validFrom: Date;
  readonly validTo: Date | null;
};

/** Snapshot puro: alimenta invoiceRate/municipalRate de PayoutCalculationInput; carrega ids, nunca objetos vivos. */
export type PayoutTaxSnapshot = {
  readonly invoiceRate: string;
  readonly municipalRate: string;
  /** Procedência por tributo: id da vigência vencedora; null quando o tributo não tem configuração eficaz. */
  readonly invoiceSettingId: string | null;
  readonly municipalSettingId: string | null;
};

/** Ausência eficaz: a decisão do dono mantém os tributos modelados e desativados — zero explícito, nunca 422. */
export const ZERO_PAYOUT_TAX_SNAPSHOT: PayoutTaxSnapshot = {
  invoiceRate: "0.000000",
  municipalRate: "0.000000",
  invoiceSettingId: null,
  municipalSettingId: null,
};
