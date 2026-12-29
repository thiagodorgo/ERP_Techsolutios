// Ω5P PR-16 — PortalAccessLog: trilha probatória IMUTÁVEL de TODO acesso à superfície pública (I10). §2.8/RN-POR-02:
// NUNCA placa/Renavam/IP CRUS — só o HMAC (query_fingerprint/ip_hash). NUNCA servido em resposta pública (o
// `outcome` interno FACTOR_MISMATCH×NOT_FOUND fica SÓ aqui — a resposta é uniforme).

// Qual portal originou o acesso (o owner é PR-16; o authority entra em PR-18 reusando a MESMA tabela).
export const PORTAL_NAMES = ["OWNER", "AUTHORITY", "EXTERNAL"] as const;
export type PortalName = (typeof PORTAL_NAMES)[number];

// Qual operação. CHALLENGE_ISSUED = emissão de PoW; LOOKUP = tentativa de consulta.
// Ω5P PR-17 (aditivo): DOSSIER_VIEWED = leitura do dossiê detalhado (exige sessão JWE); RELEASE_REQUESTED =
// registro da intenção de liberação. A migração 20260848000000 alarga o CHECK de action da tabela (aditivo).
// Ω5P PR-18a (aditivo): LOGIN = tentativa de login do authority-portal (superfície CREDENCIADA). A migração
// 20260849000000 alarga o CHECK de action (+LOGIN, aditivo/não-destrutivo).
// Ω5P PR-18b (aditivo): REMOVAL_REQUESTED = solicitação de remoção originada pela autoridade credenciada (I10:
// quem solicitou — credencial fingerprintada, de onde — ip_hash, quando). A migração 20260850000000 alarga o
// CHECK de action (+REMOVAL_REQUESTED, aditivo/não-destrutivo). process_id sempre NULL (§2.8: nunca a OS/processo).
// Ω5P PR-19 (aditivo): RELEASE_DECIDED = decisão APPROVE/REJECT da autoridade sobre a liberação in-system (I10:
// quem decidiu, o quê, quando). A migração 20260851000000 alarga o CHECK de action (+RELEASE_DECIDED, aditivo).
// process_id PRESENTE (FK composta tenant-first RESTRICT já existente); reference/note NUNCA entram no log (§2.8).
// Ω5P PR-17b (aditivo): PHOTO_VIEWED = leitura de UMA foto de evidência minimizada (I10: quem viu, quando, de
// onde). A migração 20260852000000 alarga o CHECK de action (+PHOTO_VIEWED, aditivo/não-destrutivo). MESMO
// allowlist do DOSSIER_VIEWED (A1 — junta-5): nunca attachmentId/opaqueRef em claro no log.
export const PORTAL_ACTIONS = [
  "CHALLENGE_ISSUED",
  "LOOKUP",
  "DOSSIER_VIEWED",
  "RELEASE_REQUESTED",
  "LOGIN",
  "REMOVAL_REQUESTED",
  "RELEASE_DECIDED",
  "PHOTO_VIEWED",
  "CUSTODY_DOCUMENT_UPLOADED",
  "CUSTODY_DOCUMENT_LISTED",
  "CUSTODY_DOCUMENT_DOWNLOADED",
  // B-LEG-M02-08 (aditivo): fotos de reparo da reapresentação pela autoridade (listar, enviar, baixar). A migração
  // 20261204100000 alarga o CHECK de action. MESMA allowlist: nunca attachmentId/opaqueRef/storage key no log.
  "REPAIR_PHOTO_LISTED",
  "REPAIR_PHOTO_UPLOADED",
  "REPAIR_PHOTO_DOWNLOADED",
  // B-LEG-M09-02 (aditivo): filas só-leitura do portal da autoridade — QUEUE_LISTED cobre as 5 filas E os
  // metadados de /queues; DASHBOARD_VIEWED cobre os contadores do painel. A migração 20261205000000 reescreve
  // o CHECK de action com a lista COMPLETA (14 valores vigentes + 2). MESMA allowlist §2.8: o log NUNCA
  // carrega placa, unitId, PII, tenant_id externo, storage key ou opaque ref — só credKey (HMAC)/ipHash/outcome.
  "QUEUE_LISTED",
  "DASHBOARD_VIEWED",
  // B-GRAVE-LOC-GATE-AUTORIDADE (aditivo): LOCATION_NOTICE_ACCEPTED = aceite versionado do aviso de localização
  // (I10: quem/o quê/quando — o QUÊ é a versão aceita, não PII). A migração 20261214211500_authority_location_notice
  // reescreve o CHECK de action com a lista COMPLETA (16 vigentes + 1). MESMA allowlist §2.8; process_id NULL.
  "LOCATION_NOTICE_ACCEPTED",
  // B-CRED-AUTORIDADE-LINK (aditivo): resgate do link de criar senha. Só ipHash e credKey; nunca o token. CHECK na
  // migração 20261227200000.
  "ACCESS_LINK_REDEEMED",
  "EXTERNAL_STATUS_QUERIED",
  "PAYMENT_PROJECTED",
  "PAYMENT_INTENT_REQUESTED",
  "PAYMENT_REQUERY_REQUESTED",
  "PAYMENT_CONFIRMED_VIEWED",
  "PAYER_RECORDED",
  // B-LEG-M10-02a (aditivo): a autoridade confirma a chegada do guincho. CHECK na migração 20270110135500.
  "REMOVAL_ARRIVAL_CONFIRMED",
  "REMOVAL_CALLS_LISTED",
] as const;
export type PortalAction = (typeof PORTAL_ACTIONS)[number];

// Desfecho INTERNO (NUNCA exposto). ISSUED = desafio emitido; FOUND/NOT_FOUND/FACTOR_MISMATCH = resultado da
// consulta (os dois últimos são UNIFORMES na resposta); RATE_LIMITED/CHALLENGE_FAILED = barreiras anti-abuso.
// Ω5P PR-17 (aditivo): AUTHORIZED = ação autorizada pela sessão JWE (dossiê lido / liberação registrada);
// SESSION_INVALID = sessão ausente/expirada/forjada/audience-errada (rejeição uniforme 401, sem oráculo).
// Ω5P PR-18a (aditivo): AUTHENTICATED = login OK (sessão authority emitida); CREDENTIAL_INVALID = username
// inexistente ∨ senha errada ∨ status≠ACTIVE (UNIFORME na resposta 401, sem oráculo); LOCKED = credencial em
// lockout (locked_until>now). Os três últimos são INTERNOS: a RESPOSTA do login é a MESMA para todos (§2.8).
// Ω5P PR-19 (aditivo): APPROVED/REJECTED = desfecho da decisão RELEASE_DECIDED (sem CHECK de banco — outcome
// nunca teve constraint, só a coluna action).
export const PORTAL_OUTCOMES = [
  "ISSUED",
  "FOUND",
  "NOT_FOUND",
  "FACTOR_MISMATCH",
  "RATE_LIMITED",
  "CHALLENGE_FAILED",
  "AUTHORIZED",
  "SESSION_INVALID",
  "AUTHENTICATED",
  "CREDENTIAL_INVALID",
  "LOCKED",
  "APPROVED",
  "REJECTED",
  // B-LEG-M02-08 (aditivo, só app): CONFLICT = envio de foto de reparo para reapresentação já encerrada (409). Sem
  // CHECK de banco para outcome; sempre com process_id NULL (o CHECK process_found não o aceita).
  "CONFLICT",
  // B-LEG-M10-01p (aditivo, só app): FORBIDDEN = envio de foto negado pela flag can_upload_photos=false (403, antes
  // do multipart). Sem CHECK de banco para outcome; sempre com process_id NULL (precedente CONFLICT).
  "FORBIDDEN",
  // B-REQUISITOS-DE-CRIACAO, J1154-G1 (aditivo, só app): YARD_UNAVAILABLE = pedido de remoção recusado porque a unidade está
  // sem pátio ativo; REMOVAL_UNAVAILABLE = recusado porque falta o serviço de remoção. Sem CHECK de banco para outcome; process_id NULL.
  "YARD_UNAVAILABLE",
  "REMOVAL_UNAVAILABLE",
  "INVALID_REQUEST",
] as const;
export type PortalOutcome = (typeof PORTAL_OUTCOMES)[number];

export type AppendPortalAccessLogInput = {
  readonly tenantId: string;
  readonly portal: PortalName;
  readonly action: PortalAction;
  readonly outcome: PortalOutcome;
  readonly processId?: string; // só FOUND (FK composta tenant-first RESTRICT — I9)
  readonly queryFingerprint?: string; // HMAC dos dois fatores da consulta, com domínio definido pelo portal.
  readonly ipHash: string; // HMAC(ip) — nunca IP cru
  readonly userAgent?: string; // truncado; nunca campo sensível
  readonly sessionId?: string;
  readonly occurredAt: Date;
};

export type PortalAccessLogRow = {
  readonly id: string;
  readonly tenantId: string;
  readonly portal: PortalName;
  readonly action: PortalAction;
  readonly outcome: PortalOutcome;
  readonly processId?: string;
  readonly queryFingerprint?: string;
  readonly ipHash: string;
  readonly userAgent?: string;
  readonly sessionId?: string;
  readonly occurredAt: Date;
  readonly createdAt: Date;
};

// APPEND-ONLY por construção: a interface NÃO expõe update/delete (o trigger do banco é o belt estrutural).
export interface PortalAccessLogRepository {
  append(input: AppendPortalAccessLogInput): Promise<void>;
}
