import type { RemovalRawInput } from "./authority-removal.validators.js";

// Ω5P PR-18b — AuthorityRemovalRequest: registro da SOLICITAÇÃO de remoção originada pela AUTORIDADE credenciada no
// authority-portal (CTB art.269; Res. CONTRAN 1025/2026 art.9º-I identificação da autoridade + art.14 Termo). NÃO é
// a custódia (I1 = ImpoundProcess, aberto SÓ na CONCLUSÃO da OS pelo operador de campo): é o PEDIDO — que ORIGINA
// uma WorkOrder(open) quando a triagem o ACEITA; até lá fica em aberto, sem OS (work_order_id NULL). A autoria vem SEMPRE do credential_id da SESSÃO (nunca do corpo —
// anti-spoof do órgão); o nome do órgão NÃO entra na OS (white-label neutra). §2.8: a resposta é genérica
// ({received:true, joined}) — sem oráculo do pedido de outro órgão. Idempotência/anti-spam = índice PARCIAL
// único (tenant, plate) WHERE status='OPEN': no máx. 1 solicitação ABERTA por placa.

// B-LEG-M09-04b — status alargado para 4 (RECEIVED entra no ciclo da fila). A fila de chamados de remoção
// visível por pátio lista/recebe solicitações neste estado.
export const AUTHORITY_REMOVAL_STATUSES = ["OPEN", "RECEIVED", "DISPATCHED", "CANCELLED"] as const;
export type AuthorityRemovalStatus = (typeof AUTHORITY_REMOVAL_STATUSES)[number];

/** O pátio explícito do chamado ativo governa o acesso mesmo quando a custódia ainda está em outro pátio. */
export function authorityRemovalReachYards(status: string, callYardId: string | null, processYardId: string | null): string[] {
  if (callYardId !== null && (status === "OPEN" || status === "RECEIVED")) return [callYardId];
  return [callYardId, processYardId].filter((id): id is string => id !== null);
}

// Contexto de CONSUMO resolvido sob RLS (D-Ω5P-AUTH-07): a credencial da sessão + o catálogo de remoção do tenant.
// status re-checado ANTES de qualquer escrita (uma credencial revogada com JWE ainda válida NÃO origina remoção).
// removalServiceCatalogId (D-Ω5P-AUTH-06, fail-closed): o id do ÚNICO service_catalog ATIVO com custody_profile_id
// IS NOT NULL — `null` quando há 0 ou ≥2 (a triagem escolhe; NUNCA se chuta um catálogo).
export type AuthorityConsumptionContext = {
  readonly status: string; // ACTIVE | SUSPENDED | REVOKED (o serviço exige ACTIVE)
  readonly authorityName: string; // nome do ÓRGÃO — NUNCA entra na OS (só existe para trilha/labels internas)
  readonly removalServiceCatalogId: string | null;
  // B-LEG-M09-04a — unidade da credencial da sessão (resolve server-side; anti-spoof). null quando a
  // credencial não tem unidade vinculada → a solicitação/OS nascem sem authority_unit_id (fail-closed).
  readonly authorityUnitId: string | null;
};

// Porta de CONSUMO ESTREITA (NÃO o repositório cheio): resolve a credencial (status/nome) + o catálogo de remoção
// do tenant sob RLS, a partir do credentialId da SESSÃO. undefined = credencial inexistente NAQUELE tenant.
export interface AuthorityRemovalConsumptionPort {
  findConsumptionContext(tenantId: string, credentialId: string): Promise<AuthorityConsumptionContext | undefined>;
}

// Entrada da escrita ATÔMICA (1 tx sob RLS): grava o pedido (OPEN) ou junta o conteúdo ao pedido vivo da mesma placa.
// NÃO cria OS: a OS nasce no aceite da triagem. credentialId SEMPRE da sessão. Tudo o que faltar ou não couber no
// formato vem ausente, com o texto original em rawInput: o pedido do policial nunca é recusado por falta de dado.
export type CreateAuthorityRemovalInput = {
  readonly tenantId: string;
  readonly credentialId: string; // da SESSÃO JWE verificada — nunca do corpo (anti-spoof do órgão)
  readonly plate?: string; // normalizada (maiúsculas/alfanumérica)
  readonly ownerName?: string;
  readonly legalBasis?: string; // fundamento legal (art.14 do Termo)
  readonly locationNote?: string; // local do bem (art.14)
  readonly address?: string;
  readonly latitude?: number;
  readonly longitude?: number;
  readonly towType?: string;
  readonly occurrenceType?: string;
  readonly city?: string;
  readonly state?: string;
  readonly vehicleQuantity?: number;
  readonly vehicleDetail?: { readonly kind?: string; readonly make?: string; readonly model?: string; readonly note?: string } | null;
  readonly vehicleModel?: string;
  readonly vehicleColor?: string;
  readonly clientActionId?: string; // o mesmo envio repetido pelo portal tem um efeito só
  readonly requestedLinkedYardId?: string;
  readonly rawInput?: RemovalRawInput;
  readonly authorityUnitId?: string | null; // coluna authority_unit_id (server-side, da credencial)
  // Pátio informado na abertura. Inexistente, desativado ou de outra organização: vale o padrão ativo da unidade; sem ele,
  // o pedido entra sem pátio e a triagem escolhe.
  readonly yardId?: string | null;
  readonly sessionRef?: string; // ref OPACA da sessão (HMAC truncado; NUNCA a JWE crua)
  readonly removalServiceCatalogId: string | null; // resolvido server-side; null ⇒ a triagem escolhe o serviço
  readonly requestedAt: Date;
};

// Um conteúdo que chegou depois para o mesmo veículo. Fica no pedido principal; nada é descartado.
export type JoinedRemovalEntry = {
  readonly id: string;
  readonly receivedAt: string;
  readonly credentialId: string;
  readonly authorityUnitId: string | null;
  readonly yardId: string | null;
  readonly clientActionId: string | null;
  readonly fields: Readonly<Record<string, string>>;
  readonly truncated: readonly string[];
  readonly hash: string;
  readonly photoTargetRef?: string; // ausente apenas em entradas anteriores à referência do recibo
  readonly joined: boolean; // o que foi respondido ao órgão nesse envio
};

// Desfecho da escrita. `requestId` é a linha DA CREDENCIAL; `principalId`, a que o operador trata (a mesma, salvo quando
// outro órgão já tinha pedido o veículo). `joined` só é verdadeiro quando o pedido anterior é da mesma credencial.
export type CreateAuthorityRemovalResult = {
  readonly requestId: string;
  readonly principalId: string;
  readonly photoTargetRef: string;
  readonly created: boolean; // nasceu um pedido novo para a triagem
  readonly changed: boolean; // houve gravação (falso no reenvio idêntico)
  readonly joined: boolean;
  readonly yardIds: readonly string[]; // pátios do principal e do conteúdo que chegou, para o aviso
  readonly contentYardId: string | null; // pátio do conteúdo que chegou agora: só quem o alcança lê o que chegou
};

// Porta de ESCRITA (memory×prisma). Só devolve depois de gravar; falha técnica repetida LANÇA (5xx), nunca vira sucesso.
export interface AuthorityRemovalRepository {
  createRemoval(input: CreateAuthorityRemovalInput): Promise<CreateAuthorityRemovalResult>;
}

export const TERMINAL_WORK_ORDER_STATUSES = ["completed", "cancelled", "rejected"] as const;

// Pedido VIVO da placa: aberto sem OS, ou aberto/aceito com a OS em andamento. É a ele que o conteúdo novo se junta.
export function isActiveRemoval(row: { readonly status: string; readonly workOrderId: string | null; readonly workOrderStatus: string | null }): boolean {
  if (row.workOrderId === null) return row.status === "OPEN";
  const running = !(TERMINAL_WORK_ORDER_STATUSES as readonly string[]).includes(row.workOrderStatus ?? "");
  return running && (row.status === "OPEN" || row.status === "RECEIVED"); // TRI:m-05b
}
