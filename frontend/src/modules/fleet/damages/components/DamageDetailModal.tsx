import { Ban, Download, FileWarning, ImageOff, ImagePlus, Trash2, Wallet } from "lucide-react";
import type { CSSProperties, ChangeEvent } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router-dom";

import { Alert, Button, Checkbox, Chip, Input, Modal, Skeleton } from "../../../../components/ui";
import {
  buildDiscountChargeDraft,
  buildDiscountDecisionPayload,
  DAMAGE_DISCOUNT_REASON_MAX,
  formatDamageDate,
  formatFileSize,
  formatValor,
  getDamageDispositionLabel,
  getDamageDispositionTone,
  getDamageDiscountLabel,
  getDamageDiscountTone,
  getDamageStatusLabel,
  getDamageStatusTone,
  getGravidadeLabel,
  getGravidadeTone,
  interpretDamageDecisionError,
  interpretDamageUploadError,
  isImageMimeType,
  validateDiscountChargeDraft,
  validateDiscountWaiveReason,
} from "../damages.adapter";
import {
  decideDamageDiscount,
  deleteDamageAttachment,
  downloadDamageAttachment,
  getDamage,
  revokeDamageAttachmentUrl,
  uploadDamageAttachment,
} from "../damages.service";
import type { Damage, DamageApiContext, DamageAttachment, DamageDiscountChargeDraft, DamageStatementDebit } from "../damages.types";

const fieldGridStyle: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: "var(--space-12)" };
const fieldStyle: CSSProperties = { display: "flex", flexDirection: "column", gap: "var(--space-2)" };
const fieldLabelStyle: CSSProperties = { fontSize: "var(--text-sm)", color: "var(--text-secondary)", fontWeight: 700 };
const fieldValueStyle: CSSProperties = { fontSize: "var(--text-sm)" };
const mutedStyle: CSSProperties = { fontSize: "var(--text-sm)", color: "var(--text-secondary)" };
const sectionTitleStyle: CSSProperties = { fontSize: "var(--text-sm)", fontWeight: 700, margin: "var(--space-16) 0 var(--space-8)" };
const descricaoStyle: CSSProperties = { whiteSpace: "pre-wrap", fontSize: "var(--text-sm)" };
const galleryStyle: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(160px, 1fr))", gap: "var(--space-10)" };
const uploadRowStyle: CSSProperties = { display: "flex", alignItems: "center", gap: "var(--space-8)", flexWrap: "wrap", marginTop: "var(--space-8)" };
const cardStyle: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: "var(--space-6)",
  padding: "var(--space-8)",
  borderRadius: "var(--radius-6)",
  border: "1px solid var(--border-subtle)",
  background: "var(--surface-panel)",
};
const thumbBoxStyle: CSSProperties = {
  position: "relative",
  height: 120,
  borderRadius: "var(--radius-4)",
  overflow: "hidden",
  background: "var(--surface-panel-muted)",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
};
const thumbImgStyle: CSSProperties = { width: "100%", height: "100%", objectFit: "cover" };
const cardActionsStyle: CSSProperties = { display: "flex", alignItems: "center", gap: "var(--space-6)", justifyContent: "space-between" };

export function DamageDetailModal({
  damage,
  vehicleLabel,
  workOrderCode,
  responsibleName,
  canUpload,
  canDelete,
  context,
  onClose,
  onChanged,
}: {
  readonly damage: Damage;
  readonly vehicleLabel?: string;
  readonly workOrderCode?: string;
  // §2.8 — nome do responsável resolvido pela lista de Profissionais (nunca vem no DTO/CNH).
  readonly responsibleName?: string | null;
  readonly canUpload: boolean;
  readonly canDelete: boolean;
  readonly context: DamageApiContext;
  readonly onClose: () => void;
  readonly onChanged: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [attachments, setAttachments] = useState<DamageAttachment[]>(damage.attachments ?? []);
  // Ω4C PR-09 — snapshot do detalhe (traz statementDebit derivado do extrato; a lista não o carrega).
  const [snapshot, setSnapshot] = useState<Damage>(damage);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busyAttachmentId, setBusyAttachmentId] = useState<string | null>(null);

  // Recarrega o dano (GET /:id inclui os anexos + o débito ativo) ao abrir — a lista não traz as fotos.
  const reload = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const fresh = await getDamage(context, damage.id);
      if (fresh) setSnapshot(fresh);
      setAttachments(fresh?.attachments ?? []);
    } catch {
      setLoadError("Não foi possível carregar as fotos deste dano.");
    } finally {
      setLoading(false);
    }
  }, [context, damage.id]);

  useEffect(() => {
    void reload();
  }, [reload]);

  async function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    setUploading(true);
    setUploadError(null);
    setActionError(null);
    try {
      await uploadDamageAttachment(context, damage.id, file, {});
      if (inputRef.current) inputRef.current.value = "";
      await reload();
      onChanged();
    } catch (error) {
      // 415/400 unsupported_media_type → "Formato de imagem não suportado".
      setUploadError(interpretDamageUploadError(error));
    } finally {
      setUploading(false);
    }
  }

  async function handleDelete(attachment: DamageAttachment) {
    setBusyAttachmentId(attachment.id);
    setActionError(null);
    try {
      await deleteDamageAttachment(context, damage.id, attachment.id);
      await reload();
      onChanged();
    } catch {
      setActionError("Não foi possível remover a foto. Tente novamente.");
    } finally {
      setBusyAttachmentId(null);
    }
  }

  return (
    <Modal title="Detalhes do dano" open onClose={onClose}>
      <div style={fieldGridStyle}>
        <div style={fieldStyle}>
          <span style={fieldLabelStyle}>Situação</span>
          <span>
            <Chip tone={getDamageStatusTone(damage.status)}>{getDamageStatusLabel(damage.status)}</Chip>
          </span>
        </div>
        <div style={fieldStyle}>
          <span style={fieldLabelStyle}>Gravidade</span>
          <span>
            <Chip tone={getGravidadeTone(damage.gravidade)}>{getGravidadeLabel(damage.gravidade)}</Chip>
          </span>
        </div>
        <div style={fieldStyle}>
          <span style={fieldLabelStyle}>Viatura</span>
          <span style={fieldValueStyle}>
            <Link
              to="/cadastros/viaturas"
              aria-label={vehicleLabel ? `Ver viatura ${vehicleLabel} em Cadastros` : "Ver viaturas em Cadastros"}
            >
              {vehicleLabel ?? "Viatura"}
            </Link>
          </span>
        </div>
        <div style={fieldStyle}>
          <span style={fieldLabelStyle}>OS de origem</span>
          <span style={fieldValueStyle}>
            {damage.workOrderId ? (
              <Link to={`/work-orders/${damage.workOrderId}`} aria-label={`Abrir OS de origem ${workOrderCode ?? damage.workOrderId}`}>
                {workOrderCode ?? "Abrir OS"}
              </Link>
            ) : (
              <span style={mutedStyle}>—</span>
            )}
          </span>
        </div>
        <div style={fieldStyle}>
          <span style={fieldLabelStyle}>Data</span>
          <span style={fieldValueStyle}>{formatDamageDate(damage.data)}</span>
        </div>
        <div style={fieldStyle}>
          <span style={fieldLabelStyle}>Custo estimado</span>
          <span style={fieldValueStyle}>{formatValor(damage.custoEstimado)}</span>
        </div>
        <div style={fieldStyle}>
          <span style={fieldLabelStyle}>Valor Total</span>
          <span style={fieldValueStyle}>{formatValor(snapshot.custoReal ?? damage.custoReal)}</span>
        </div>
        <div style={fieldStyle}>
          <span style={fieldLabelStyle}>Responsável</span>
          <span style={fieldValueStyle}>{responsibleName ?? "—"}</span>
        </div>
        <div style={fieldStyle}>
          <span style={fieldLabelStyle}>Disposição</span>
          <span>
            {snapshot.statementDebit || snapshot.disposition === "statement" ? (
              <Chip tone={getDamageDispositionTone("statement")}>{getDamageDispositionLabel("statement")}</Chip>
            ) : (
              <span style={mutedStyle}>—</span>
            )}
          </span>
        </div>
      </div>

      {snapshot.statementDebit ? (
        <p style={{ ...mutedStyle, marginTop: "var(--space-8)" }}>
          Desconto no extrato do profissional: {formatValor(snapshot.statementDebit.totalAmount)} em {snapshot.statementDebit.installmentTotal}x.
        </p>
      ) : null}

      <div style={{ marginTop: "var(--space-12)" }}>
        <span style={fieldLabelStyle}>Descrição</span>
        <p style={descricaoStyle}>{damage.descricao}</p>
      </div>

      <h3 style={sectionTitleStyle}>Fotos do dano</h3>

      {loadError ? (
        <Alert title="Falha ao carregar fotos" tone="warning">
          {loadError}
        </Alert>
      ) : null}
      {uploadError ? (
        <Alert title="Envio não concluído" tone="danger">
          {uploadError}
        </Alert>
      ) : null}
      {actionError ? (
        <Alert title="Ação não concluída" tone="danger">
          {actionError}
        </Alert>
      ) : null}

      {canUpload ? (
        <div style={uploadRowStyle}>
          <input
            ref={inputRef}
            id="damage-attachment-upload"
            className="ui-input"
            type="file"
            accept="image/*"
            disabled={uploading}
            onChange={handleFileChange}
            aria-label="Enviar foto do dano"
          />
          <span style={mutedStyle}>
            <ImagePlus size={14} aria-hidden /> {uploading ? "Enviando foto…" : "Anexe uma imagem (JPG, PNG ou WebP)."}
          </span>
        </div>
      ) : null}

      {loading ? (
        <Skeleton lines={3} />
      ) : attachments.length === 0 ? (
        <p style={mutedStyle}>Nenhuma foto anexada a este dano.</p>
      ) : (
        <div style={galleryStyle}>
          {attachments.map((attachment) => (
            <DamageAttachmentCard
              key={attachment.id}
              attachment={attachment}
              damageId={damage.id}
              context={context}
              canDelete={canDelete}
              busy={busyAttachmentId === attachment.id}
              onDelete={() => void handleDelete(attachment)}
            />
          ))}
        </div>
      )}

      <footer style={{ display: "flex", justifyContent: "flex-end", gap: "var(--space-8)", marginTop: "var(--space-16)" }}>
        <Button type="button" variant="ghost" onClick={onClose}>
          Fechar
        </Button>
      </footer>
    </Modal>
  );
}

// Miniatura via stream autenticado: baixa o blob, gera object URL para o <img> e revoga no unmount.
// Não-imagem/erro → cartão com nome/tamanho + botão "Baixar" (também autenticado).
function DamageAttachmentCard({
  attachment,
  damageId,
  context,
  canDelete,
  busy,
  onDelete,
}: {
  readonly attachment: DamageAttachment;
  readonly damageId: string;
  readonly context: DamageApiContext;
  readonly canDelete: boolean;
  readonly busy: boolean;
  readonly onDelete: () => void;
}) {
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [thumbError, setThumbError] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const isImage = isImageMimeType(attachment.mimeType) || attachment.mimeType === undefined;

  useEffect(() => {
    if (!isImage) return;
    let active = true;
    let createdUrl: string | null = null;

    void downloadDamageAttachment(context, damageId, attachment.id)
      .then((result) => {
        if (!active) {
          revokeDamageAttachmentUrl(result.objectUrl);
          return;
        }
        createdUrl = result.objectUrl;
        setObjectUrl(result.objectUrl);
      })
      .catch(() => {
        if (active) setThumbError(true);
      });

    return () => {
      active = false;
      if (createdUrl) revokeDamageAttachmentUrl(createdUrl);
    };
  }, [attachment.id, context, damageId, isImage]);

  async function handleDownload() {
    setDownloading(true);
    try {
      const result = await downloadDamageAttachment(context, damageId, attachment.id);
      triggerBrowserDownload(result.objectUrl, result.fileName);
      // O object URL do download é revogado logo após o clique programático.
      setTimeout(() => revokeDamageAttachmentUrl(result.objectUrl), 0);
    } catch {
      setThumbError(true);
    } finally {
      setDownloading(false);
    }
  }

  const caption = attachment.fileName ?? "Foto do dano";
  const size = formatFileSize(attachment.sizeBytes);

  return (
    <figure style={cardStyle}>
      <div style={thumbBoxStyle}>
        {isImage && objectUrl && !thumbError ? (
          <img src={objectUrl} alt={caption} style={thumbImgStyle} onError={() => setThumbError(true)} />
        ) : thumbError ? (
          <ImageOff size={28} aria-hidden />
        ) : isImage ? (
          <Skeleton lines={1} />
        ) : (
          <FileWarning size={28} aria-hidden />
        )}
      </div>
      <figcaption style={mutedStyle} title={caption}>
        {caption}
        {size ? ` · ${size}` : ""}
      </figcaption>
      <div style={cardActionsStyle}>
        <Button type="button" size="sm" variant="secondary" onClick={() => void handleDownload()} disabled={downloading} aria-label={`Baixar ${caption}`}>
          <Download size={14} aria-hidden /> {downloading ? "Baixando…" : "Baixar"}
        </Button>
        {canDelete ? (
          <Button type="button" size="sm" variant="ghost" onClick={onDelete} disabled={busy} aria-label={`Remover ${caption}`}>
            <Trash2 size={14} aria-hidden /> Remover
          </Button>
        ) : null}
      </div>
    </figure>
  );
}

function triggerBrowserDownload(objectUrl: string, fileName: string): void {
  if (typeof document === "undefined" || typeof document.createElement !== "function") return;
  const anchor = document.createElement("a");
  anchor.href = objectUrl;
  anchor.download = fileName;
  anchor.click();
}

// ── B-FROTA-DANO-APROVACAO F2 (CA-16) — painel da decisão do desconto ─────────────────────────────────────────
// Referência: opção A de `screen-refs/frota-danos-3opcoes.reference.html` (o detalhe traz "Cobrar do motorista" e
// "Não cobrar"). A tela só ESCONDE (sem `damages:approve_discount`), DESLIGA (para quem registrou) e EXPLICA; quem
// decide é o servidor (403 registrante/motorista, 409 já decidido, 422 dados). "Proposta" (`discountProposed*`, de
// quem registrou) e "Lançado" (`statementDebit`, o que entrou no extrato) nunca se confundem.

/** `client_action_id` da decisão: UUID, gerado UMA vez por janela aberta e repetido em todo reenvio dela. */
function newDecisionActionId(): string {
  const random = globalThis.crypto?.randomUUID?.();
  if (random) return random;
  const bytes = new Uint8Array(16);
  if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(bytes);
  else for (let index = 0; index < bytes.length; index += 1) bytes[index] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function formatDateTime(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(date);
}

function describeInstallments(total: number | null | undefined, installments: number | null | undefined, firstDueDate: string | null | undefined): string {
  if (total === null || total === undefined || !Number.isFinite(total)) return "—";
  const parts = [formatValor(total)];
  if (installments) parts.push(`em ${installments} ${installments === 1 ? "parcela" : "parcelas"}`);
  if (firstDueDate) parts.push(`· 1º desconto em ${formatDamageDate(firstDueDate)}`);
  return parts.join(" ");
}

function describeDebit(debit: DamageStatementDebit | null): string {
  return debit ? describeInstallments(debit.totalAmount, debit.installmentTotal, debit.firstDueDate) : "—";
}

const decisionNoteStyle: CSSProperties = { fontSize: "var(--text-sm)", color: "var(--text-secondary)", margin: 0 };
const decisionGridStyle: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: "var(--space-12)" };
const decisionFooterStyle: CSSProperties = { display: "flex", justifyContent: "flex-end", gap: "var(--space-8)", marginTop: "var(--space-12)" };

export function DamageDiscountDecisionPanel({
  damage,
  responsibleName,
  canApproveDiscount,
  currentUserId,
  context,
  onDecided,
}: {
  readonly damage: Damage;
  readonly responsibleName?: string | null;
  readonly canApproveDiscount: boolean;
  readonly currentUserId: string | null;
  readonly context: DamageApiContext;
  /** Depois de decidir (ou de um 409/404 da decisão): a tela recarrega a lista. */
  readonly onDecided: (message: string) => void;
}) {
  const status = damage.discountStatus;
  // CA-07/CA-16 — quem registrou não decide o próprio registro (o servidor recusa com 403; aqui só desliga).
  const canDecideDiscount = canApproveDiscount && damage.createdBy !== currentUserId;
  const motorista = responsibleName?.trim() || "o motorista";

  const [mode, setMode] = useState<"charge" | "waive" | null>(null);
  const [draft, setDraft] = useState<DamageDiscountChargeDraft>(() => buildDiscountChargeDraft(damage));
  const [reason, setReason] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const actionIdRef = useRef<string | null>(null);

  function open(next: "charge" | "waive") {
    actionIdRef.current = newDecisionActionId();
    setDraft(buildDiscountChargeDraft(damage));
    setReason("");
    setFormError(null);
    setMode(next);
  }

  function close() {
    if (submitting) return;
    setMode(null);
    setFormError(null);
  }

  async function submit() {
    if (!mode || submitting) return;
    const invalid = mode === "charge" ? validateDiscountChargeDraft(draft) : validateDiscountWaiveReason(reason);
    if (invalid) {
      setFormError(invalid);
      return;
    }
    const actionId = actionIdRef.current ?? newDecisionActionId();
    actionIdRef.current = actionId;
    setSubmitting(true);
    setFormError(null);
    try {
      await decideDamageDiscount(context, damage.id, buildDiscountDecisionPayload(actionId, mode === "charge" ? { kind: "charge", draft } : { kind: "waive", reason }));
      setMode(null);
      onDecided(
        mode === "charge"
          ? `Cobrança aprovada: o desconto foi lançado no extrato de ${motorista}.`
          : `Decisão registrada: nada foi lançado no extrato de ${motorista}.`,
      );
    } catch (error) {
      const message = interpretDamageDecisionError(error);
      const status409or404 = typeof error === "object" && error !== null && [404, 409].includes((error as { status?: number }).status ?? 0);
      if (status409or404) {
        // Corrida/estado mudou: fecha e recarrega a lista com a decisão atual (o servidor é a verdade).
        setMode(null);
        onDecided(message);
      } else {
        setFormError(message);
      }
    } finally {
      setSubmitting(false);
    }
  }

  const fields: Array<[string, string]> = [];
  if (status === "pending") {
    fields.push(["Proposta", damage.discountProposedAmount !== null ? describeInstallments(damage.discountProposedAmount, damage.discountProposedInstallments, damage.discountProposedFirstDueDate) : "Sem valor proposto"]);
  }
  if (status === "approved") {
    if (damage.discountProposedAmount !== null) fields.push(["Proposta", describeInstallments(damage.discountProposedAmount, damage.discountProposedInstallments, damage.discountProposedFirstDueDate)]);
    fields.push(["Lançado", describeDebit(damage.statementDebit)]);
    fields.push(["Decidido em", formatDateTime(damage.discountDecidedAt)]);
  }
  if (status === "rejected") {
    if (damage.discountProposedAmount !== null) fields.push(["Proposta", describeInstallments(damage.discountProposedAmount, damage.discountProposedInstallments, damage.discountProposedFirstDueDate)]);
    fields.push(["Decidido em", formatDateTime(damage.discountDecidedAt)]);
    fields.push(["Motivo", damage.discountDecisionReason ?? "—"]);
  }
  if (status === "no_driver") fields.push(["Por quê", "Sem motorista, não há desconto"]);
  if (status === "legacy" && damage.statementDebit) fields.push(["Lançado", describeDebit(damage.statementDebit)]);

  return (
    <div className="pat-ab-detail-content" data-discount-panel={status}>
      <div className="pat-ab-detail-field">
        <span className="pat-ab-detail-label">Desconto</span>
        <span className="pat-ab-detail-val">
          <Chip tone={getDamageDiscountTone(status)}>{getDamageDiscountLabel(status)}</Chip>
        </span>
      </div>
      {fields.map(([label, value]) => (
        <div key={label} className="pat-ab-detail-field">
          <span className="pat-ab-detail-label">{label}</span>
          <span className="pat-ab-detail-val">{value}</span>
        </div>
      ))}
      {status === "legacy" ? <p style={decisionNoteStyle}>Registro anterior à aprovação do desconto: o que já foi lançado segue como está.</p> : null}

      {status === "pending" ? (
        canApproveDiscount ? (
          <div className="pat-ab-detail-actions">
            <Button type="button" size="sm" disabled={!canDecideDiscount || submitting} onClick={() => open("charge")} title={canDecideDiscount ? undefined : "Quem registrou o dano não decide o desconto"}>
              <Wallet size={14} aria-hidden /> Cobrar do motorista
            </Button>
            <Button type="button" size="sm" variant="secondary" disabled={!canDecideDiscount || submitting} onClick={() => open("waive")} title={canDecideDiscount ? undefined : "Quem registrou o dano não decide o desconto"}>
              <Ban size={14} aria-hidden /> Não cobrar
            </Button>
            {!canDecideDiscount ? (
              <p className="pat-ab-detail-note" style={decisionNoteStyle}>
                <strong>Quem registrou o dano não decide o desconto.</strong> A decisão de cobrar ou não fica com outro administrador.
              </p>
            ) : null}
          </div>
        ) : (
          <p style={decisionNoteStyle}>Aguardando a decisão do administrador sobre cobrar ou não do motorista. Nada foi lançado no extrato.</p>
        )
      ) : null}

      {/* A janela abre no `body` (portal): o detalhe vive dentro de uma célula da tabela, e sem o portal o
          contexto de empilhamento do conteúdo deixava a sidebar por cima dela (medido na conferência visual). */}
      {mode !== null && typeof document !== "undefined" && document.body ? createPortal(
      <Modal title={mode === "charge" ? "Cobrar do motorista" : "Não cobrar do motorista"} open onClose={close} size="lg">
        <p style={{ ...decisionNoteStyle, marginTop: 0 }}>
          <strong>{damage.descricao}</strong> · motorista <strong>{motorista}</strong>
        </p>
        {mode === "charge" ? (
          <>
            <div style={decisionGridStyle}>
              <Input label="Valor a descontar (R$) *" inputMode="decimal" value={draft.amount} onChange={(event) => setDraft({ ...draft, amount: event.target.value })} />
              <Input label="Parcelas *" inputMode="numeric" value={draft.installmentTotal} onChange={(event) => setDraft({ ...draft, installmentTotal: event.target.value })} />
              <Input label="Data do 1º desconto *" type="date" value={draft.firstDueDate} onChange={(event) => setDraft({ ...draft, firstDueDate: event.target.value })} />
            </div>
            <Checkbox label={`Confirmo o lançamento deste desconto no extrato de ${motorista}.`} checked={draft.confirmed} onChange={(event) => setDraft({ ...draft, confirmed: event.target.checked })} />
            <p style={decisionNoteStyle}>
              Veio da proposta de quem registrou; você pode ajustar valor e parcelas. Ao confirmar, o desconto entra no extrato do motorista e a decisão fica na auditoria, com quem e quando.
            </p>
          </>
        ) : (
          <>
            <label className="ui-field">
              <span>Motivo *</span>
              <textarea className="ui-input" rows={3} maxLength={DAMAGE_DISCOUNT_REASON_MAX} value={reason} placeholder="Por que não cobrar (pelo menos 3 caracteres)" onChange={(event) => setReason(event.target.value)} />
            </label>
            <p style={decisionNoteStyle}>Nada vai para o extrato do motorista. A decisão e o motivo ficam na auditoria, com quem e quando.</p>
          </>
        )}
        {formError ? (
          <p role="alert" className="pat-banner pat-banner--error" style={{ marginTop: "var(--space-8)" }}>
            {formError}
          </p>
        ) : null}
        <div style={decisionFooterStyle}>
          <Button type="button" variant="ghost" onClick={close} disabled={submitting}>
            Cancelar
          </Button>
          <Button type="button" variant={mode === "waive" ? "danger" : "primary"} onClick={() => void submit()} disabled={submitting}>
            {submitting ? "Registrando…" : mode === "charge" ? "Confirmar a cobrança" : "Não cobrar"}
          </Button>
        </div>
      </Modal>,
      document.body,
      ) : null}
    </div>
  );
}
