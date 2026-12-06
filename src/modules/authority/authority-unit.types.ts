// B-LEG-M09-02 — AuthorityUnit: a árvore de órgãos da autoridade (ORGAO → DELEGACIA → UOP → SETOR).
// P-M09-03=A: entidade SEPARADA da filial da organização (UOP pertence ao órgão, não à empresa do pátio).
// A tabela já existe (B-LEG-M09-01, migração 20261203120000: RLS ENABLE+FORCE+POLICY, CHECK de kind, FKs
// compostas tenant-first RESTRICT, UNIQUE(tenant_id,id)); este módulo entrega o CRUD + desativação LÓGICA +
// a resolução RECURSIVA de descendentes que alimenta o escopo do portal (P-M09-05=C: órgão + unidades
// filhas, no SERVIDOR, fail-closed). Desativação é is_active=false — nunca DELETE físico (credenciais e
// WorkOrders referenciam a unidade; a FK é RESTRICT).

export const AUTHORITY_UNIT_KINDS = ["ORGAO", "DELEGACIA", "UOP", "SETOR"] as const;
export type AuthorityUnitKind = (typeof AUTHORITY_UNIT_KINDS)[number];

export type AuthorityUnit = {
  readonly id: string;
  readonly tenantId: string;
  readonly kind: AuthorityUnitKind;
  readonly name: string;
  readonly parentUnitId: string | null;
  readonly defaultYardId: string | null;
  readonly isActive: boolean;
  readonly createdBy: string | null;
  readonly updatedBy: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

// Ator do CONSOLE (ERP autenticado). tenant SEMPRE da sessão/claims — nunca do corpo (o corpo é ignorado).
export type AuthorityUnitActorContext = {
  readonly tenantId: string;
  readonly userId: string;
};

// Teto de profundidade da recursão (backstop estrutural). O ciclo é impedido na ESCRITA (update valida que o
// novo pai não é self nem descendente — §5.2.3), e o teto garante que mesmo uma cadeia degenerada/corrompida
// nunca vira consulta ilimitada. A profundidade legada é ORGAO→DELEGACIA→UOP→SETOR (4 níveis); o teto é
// folgado mas FINITO, e a resolução deduplica (um id nunca sai duas vezes).
export const AUTHORITY_UNIT_MAX_DEPTH = 32;

// statusCode/code/reason espelham o duck-type de `sendRouteError` (core-saas/routes/http.ts) → o
// handleAsyncRoute traduz para o HTTP correto sem mapa extra (mesmo padrão AuthorityCredentialError).
export class AuthorityUnitError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    public readonly reason: string,
    message: string,
  ) {
    super(message);
    this.name = "AuthorityUnitError";
  }
}
