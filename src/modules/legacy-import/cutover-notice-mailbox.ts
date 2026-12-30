/**
 * Caixa durável dos avisos externos (pagamento, nota) que chegam com o sistema
 * fechado. A recepção grava a referência durável ANTES de qualquer efeito,
 * sob deduplicação por organização + origem + identificador externo. Enfileirar
 * não confirma pagamento/documento/entrega. O consumo só ocorre com o ERP
 * aberto (OPEN/AFTER_OPEN) e cada aviso é consumido uma única vez. Se o ERP
 * seguir fechado depois de uma volta, o aviso permanece guardado, sem
 * encaminhamento (pergunta ao dono registrada na emenda 29/12 §4).
 */

export const CUTOVER_NOTICE_KINDS = ["payment", "invoice", "notice"] as const;
export type CutoverNoticeKind = (typeof CUTOVER_NOTICE_KINDS)[number];

/** Origens externas homologadas. Origem nova entra pelo censo/allowlist. */
export const CUTOVER_NOTICE_ORIGINS = [
  "stripe",
  "nfse",
  "gateway",
  "email",
  "fiscal",
] as const;

export type CutoverNotice = {
  readonly tenantId: string;
  readonly origin: string;
  readonly externalId: string;
  readonly kind: CutoverNoticeKind;
  /** Referência opaca para o envelope durável já persistido. Nunca payload, chave, token ou path. */
  readonly envelopeRef: string;
  readonly receivedAt: Date;
};

export type StoredCutoverNotice = CutoverNotice & { readonly id: string };

export type CutoverNoticeReceiveResult =
  | { readonly status: "stored"; readonly notice: StoredCutoverNotice }
  | { readonly status: "duplicate"; readonly existing: StoredCutoverNotice }
  | { readonly status: "rejected"; readonly reason: string };

export type CutoverNoticeConsumeResult =
  | { readonly status: "blocked"; readonly mode: string | undefined }
  | { readonly status: "consumed"; readonly notices: readonly StoredCutoverNotice[] };

export interface CutoverNoticeMailboxStore {
  /** Política corrente da organização sob a trava indicada. undefined = nunca entrou em corte. */
  readMode(tenantId: string, lock: "shared" | "exclusive"): Promise<string | undefined>;
  find(tenantId: string, origin: string, externalId: string): Promise<StoredCutoverNotice | undefined>;
  insert(notice: CutoverNotice): Promise<{
    readonly kind: "stored" | "duplicate";
    readonly notice: StoredCutoverNotice;
  }>;
  listPending(tenantId: string): Promise<readonly StoredCutoverNotice[]>;
  /** Marca consumidos somente os ainda pendentes; devolve os ids efetivamente marcados. */
  markConsumed(tenantId: string, ids: readonly string[]): Promise<readonly string[]>;
}

const OPAQUE_REF = /^[a-zA-Z0-9_-]{1,120}$/;
const EXTERNAL_ID = /^[a-zA-Z0-9._:-]{1,160}$/;

/** Validação e deduplicação precedem o ACK de recebimento durável. */
export function cutoverNoticeRejection(notice: Omit<CutoverNotice, "receivedAt">): string | undefined {
  if (!notice.tenantId || !/^[a-f0-9-]{36}$/i.test(notice.tenantId)) return "cutover_notice_invalid_tenant";
  if (!CUTOVER_NOTICE_ORIGINS.includes(notice.origin as (typeof CUTOVER_NOTICE_ORIGINS)[number])) {
    return "cutover_notice_invalid_origin";
  }
  if (!CUTOVER_NOTICE_KINDS.includes(notice.kind)) return "cutover_notice_invalid_kind";
  if (!OPAQUE_REF.test(notice.envelopeRef)) return "cutover_notice_invalid_envelope";
  if (!EXTERNAL_ID.test(notice.externalId)) return "cutover_notice_invalid_external_id";
  return undefined;
}

/**
 * Recebe o aviso na caixa durável. Enfileirar não confirma o efeito externo.
 * Falha ao persistir NÃO devolve ACK: o chamador só confirma o recebimento
 * depois de `stored`/`duplicate`.
 */
export async function receiveCutoverNotice(
  store: CutoverNoticeMailboxStore,
  notice: Omit<CutoverNotice, "receivedAt">,
  now: Date,
): Promise<CutoverNoticeReceiveResult> {
  const reason = cutoverNoticeRejection(notice);
  if (reason) return { status: "rejected", reason };
  const existing = await store.find(notice.tenantId, notice.origin, notice.externalId);
  if (existing) return { status: "duplicate", existing };
  const stored = await store.insert({ ...notice, receivedAt: now });
  return stored.kind === "duplicate"
    ? { status: "duplicate", existing: stored.notice }
    : { status: "stored", notice: stored.notice };
}

/**
 * Consumo pós-abertura, uma única vez por aviso. Bloqueia enquanto o ERP não
 * estiver aberto; o consumidor reconfirma a fase antes de qualquer efeito.
 */
export async function consumePendingCutoverNotices(
  store: CutoverNoticeMailboxStore,
  tenantId: string,
  apply: (notice: StoredCutoverNotice) => Promise<void>,
  accepts: (notice: StoredCutoverNotice) => boolean = () => true,
): Promise<CutoverNoticeConsumeResult> {
  const mode = await store.readMode(tenantId, "exclusive");
  if (mode !== "OPEN") return { status: "blocked", mode };
  const pending = (await store.listPending(tenantId)).filter(accepts);
  if (pending.length === 0) return { status: "consumed", notices: [] };
  for (const notice of pending) await apply(notice);
  const marked = await store.markConsumed(tenantId, pending.map((entry) => entry.id));
  if (marked.length !== pending.length) throw new Error("cutover_notice_mark_conflict");
  return { status: "consumed", notices: pending };
}
