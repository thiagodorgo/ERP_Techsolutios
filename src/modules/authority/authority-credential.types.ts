// Ω5P PR-18a — AuthorityCredential: a 1ª ENTIDADE de identidade da AUTORIDADE SOLICITANTE (persona credenciada
// recorrente do authority-portal). É PRÓPRIA e ISOLADA: ≠ User/AuthSession/Cognito do ERP (D-Ω5P-AUTH-01) e ≠ posse
// do owner (placa+Renavam). NÃO recebe roles/permissions do ERP e NÃO alcança /api/v1 — a única coisa que ela
// autentica é a sessão JWE do authority-portal (audience própria). Tabela MUTÁVEL (rotação de senha + lockout);
// as ESCRITAS de provisionamento passam pela auditoria global do ERP (Ω4C). §2.8: o password_hash NUNCA sai em
// resposta/log/auditoria; contadores/locked_until NUNCA vão para a resposta pública do login.
// B-LEG-M09-02 (aditivo) — campos do AGENTE e vínculo de UNIDADE (colunas já criadas pela migração
// 20261203120000 do B-LEG-M09-01): registration_number (matrícula), functional_card (cartão funcional),
// agent_name (nome do agente) e authority_unit_id (FK composta tenant-first → authority_units). O vínculo
// de unidade é o que ESCOPEIA o portal (P-M09-05=C); sem unidade a credencial vê fila VAZIA (fail-closed).

export const AUTHORITY_CREDENTIAL_STATUSES = ["ACTIVE", "SUSPENDED", "REVOKED"] as const;
export type AuthorityCredentialStatus = (typeof AUTHORITY_CREDENTIAL_STATUSES)[number];

// B-CRED-AUTORIDADE-LINK — situação do acesso, separada do status: só PASSWORD_SET entra no portal.
export const AUTHORITY_ACCESS_STATUSES = ["AWAITING_SEND", "LINK_SENT", "PASSWORD_SET"] as const;
export type AuthorityAccessStatus = (typeof AUTHORITY_ACCESS_STATUSES)[number];

export type AuthorityCredential = {
  readonly id: string;
  readonly tenantId: string;
  readonly authorityName: string; // nome do ÓRGÃO (não pessoal) — white-label; é o único campo que a resposta do login expõe
  readonly username: string; // normalizado (minúsculas/trim) — chave natural (tenant_id, username)
  readonly passwordHash: string; // scrypt self-describing (scrypt$N$r$p$salt$hash) — NUNCA a senha em claro
  readonly status: AuthorityCredentialStatus;
  readonly failedLoginCount: number; // lockout persistente (sobrevive a restart — vive na linha sob RLS)
  readonly lockedUntil: Date | null;
  readonly lastLoginAt: Date | null;
  // B-LEG-M09-02 — dados do agente (opcionais; superfície do CONSOLE) e unidade da autoridade (escopo do portal).
  readonly registrationNumber: string | null;
  readonly functionalCard: string | null;
  readonly agentName: string | null;
  readonly authorityUnitId: string | null;
  // Contato do agente: obrigatório no cadastro novo; nulo só nas credenciais anteriores ao acesso por link.
  readonly agentPhone: string | null;
  readonly agentEmail: string | null;
  readonly accessStatus: AuthorityAccessStatus;
  // B-LEG-M10-01p — "pode lançar foto" por credencial (P-02=A). Vai ao DTO de GESTÃO do console (NUNCA ao login
  // do portal). Existentes=true (migração DEFAULT true); novas=false (DEFAULT final + serviço grava false explícito).
  readonly canUploadPhotos: boolean;
  readonly createdBy: string | null; // userId do admin do ERP que provisionou (metadata; sem FK dura)
  // B-GRAVE-LOC-GATE-AUTORIDADE — aceite do aviso de localização. Ambos nullable (ausência ⇒ locationNoticeRequired).
  // version = versão aceita (comparada contra AUTHORITY_LOCATION_NOTICE_VERSION no BFF); acceptedAt = carimbo do
  // aceite (gravado na MESMA transação do PortalAccessLog LOCATION_NOTICE_ACCEPTED).
  readonly locationNoticeVersion: string | null;
  readonly locationNoticeAcceptedAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

// Ator do PROVISIONAMENTO (console autenticado do ERP). `permissions` decide se ele pode criar ou completar a unidade
// digitada; ausente vale como nenhuma.
export type AuthorityActorContext = {
  readonly tenantId: string;
  readonly userId: string;
  readonly permissions?: readonly string[];
};

// statusCode/code/reason/message espelham o duck-type de `sendRouteError` (core-saas/routes/http.ts) → o
// handleAsyncRoute traduz para o HTTP correto sem mapa extra.
export class AuthorityCredentialError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    public readonly reason: string,
    message: string,
  ) {
    super(message);
    this.name = "AuthorityCredentialError";
  }
}
