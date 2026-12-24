import { AlertTriangle, Check, FileUp, Info, Lock, Route, Scale, ShieldCheck } from "lucide-react";
import type { FormEvent, ReactNode } from "react";
import { useMemo, useRef, useState } from "react";

import { Alert, Button, Input, Modal } from "../../../../components/ui";
import type { Appearance } from "../../../appearance";
import { useEntityAttachments } from "../../../attachments";
import { uploadAttachment } from "../../../attachments/attachments.service";
import type { AttachmentsApiContext, AttachmentView } from "../../../attachments/attachments.types";
import { formatMoney } from "../../charges/charges.adapter";
import { registerJudicialExit, ProcessExitError } from "../processes.service";
import type { ProcessDetail, ProcessExitAct, ProcessesApiContext } from "../processes.types";

// B-LEG-M01-01 (fatia 01c) — "Registrar saída" da ficha do processo (referência aprovada
// `screen-refs/outros-destinos-ordens-judiciais-3opcoes.reference.html`, partes T3/T4; molde `SpotPickerModal.tsx`).
// Dois tipos: ordem judicial (POST …/judicial-exit, impound:transition + release:process) e outro destino, que exige quem
// autorize (release:approve) e documento anexado. Os campos do outro destino voltam com o documento (B-SAIDA-SEM-AUTORIZACAO,
// 3ª entrega); até lá a janela explica e não envia. A tela valida o óbvio (obrigatórios, data nunca no futuro); o
// servidor decide o resto numa transação só (erro = nada muda). O débito mostrado é o SALDO que o servidor devolveu na guia
// de débitos: a tela não soma, não recalcula e não quita (E-01C-06). As três aparências da ficha mudam só a arrumação.

export type ExitKindChoice = "other" | "judicial";

const FUTURE_SKEW_MS = 5 * 60 * 1000;

/** "Agora" no formato do campo de data e hora (local, AAAA-MM-DDTHH:mm). */
export function nowLocalInput(now: Date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}`;
}

/** Valida a data da saída: obrigatória, nunca no futuro, nunca antes da entrada. Devolve a mensagem ou null. */
export function exitDateProblem(value: string, enteredAt: string | null, now: Date = new Date()): string | null {
  if (!value) return "Informe a data e a hora da saída.";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Informe a data e a hora da saída.";
  if (date.getTime() > now.getTime() + FUTURE_SKEW_MS) return "A saída não pode ser no futuro.";
  if (enteredAt) {
    const entered = new Date(enteredAt);
    if (!Number.isNaN(entered.getTime()) && date.getTime() < entered.getTime()) return "A saída não pode ser antes da entrada no pátio.";
  }
  return null;
}

/** Trava da saída judicial: bloqueio judicial ativo ou débito sem cálculo (saldo do servidor ausente ou zero). */
export function judicialLock(process: Pick<ProcessDetail, "status">, debtBalance: string | null): "hold" | "debt" | null {
  if (process.status === "JUDICIAL_HOLD") return "hold";
  if (debtBalance === null) return "debt";
  const amount = Number(debtBalance);
  if (!Number.isFinite(amount) || amount <= 0) return "debt";
  return null;
}

/**
 * Que gesto de saída a ficha oferece, só com o veículo em custódia (ativa ou em bloqueio judicial): outro destino é de quem
 * autoriza saídas; a ordem judicial, de quem pode liberar veículos. O botão "Registrar saída" aparece com um dos dois. Sem
 * permissão, nenhum gesto aparece (o servidor recusa de novo com 403).
 */
export function exitActions(
  can: (permission: string) => boolean,
  status: ProcessDetail["status"],
): { readonly register: boolean; readonly other: boolean; readonly judicial: boolean } {
  const inYard = status === "ACTIVE_CUSTODY" || status === "JUDICIAL_HOLD";
  const other = inYard && can("impound:transition") && can("release:approve"); // OTHER_DESTINATION_FOR_APPROVER
  const judicial = inYard && can("impound:transition") && can("release:process"); // JUDICIAL_KEEPS_ITS_RULE
  const register = [other, judicial].includes(true); // EXIT_BUTTON_FOR_EITHER
  return { register, other, judicial };
}

type FieldErrors = Partial<Record<string, string>>;

export function ExitProcessModal({
  process,
  context,
  canOther,
  canJudicial,
  debtBalance,
  currency,
  initialKind = "other",
  appearance = "A",
  onClose,
  onDone,
}: {
  readonly process: ProcessDetail;
  readonly context: ProcessesApiContext;
  /** Só quem autoriza saídas (release:approve) vê o outro destino. */
  readonly canOther: boolean;
  /** Só quem pode liberar veículos (release:process) vê a ordem judicial. */
  readonly canJudicial: boolean;
  /** Saldo devedor como o servidor devolveu (guia de débitos); null = sem resposta do servidor. */
  readonly debtBalance: string | null;
  readonly currency: string;
  readonly initialKind?: ExitKindChoice;
  readonly appearance?: Appearance;
  readonly onClose: () => void;
  readonly onDone: (act: ProcessExitAct) => void;
}) {
  const [kind, setKind] = useState<ExitKindChoice>(!canJudicial ? "other" : canOther ? initialKind : "judicial");
  const [exitAt, setExitAt] = useState(() => nowLocalInput());
  const [courtCaseNumber, setCourtCaseNumber] = useState("");
  const [courtName, setCourtName] = useState("");
  const [officerName, setOfficerName] = useState("");
  const [officerFunctionalId, setOfficerFunctionalId] = useState("");
  const [orderReference, setOrderReference] = useState("");
  // B-SAIDA-JUDICIAL-MANDADO — o mandado guardado desta passagem que sustenta a saída.
  const [orderDocumentId, setOrderDocumentId] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [step, setStep] = useState<1 | 2>(1);

  const closed = kind === "other";
  const lock = kind === "judicial" ? judicialLock(process, debtBalance) : null;
  const debtText = debtBalance === null ? null : formatMoney(debtBalance, currency);

  const attachmentsContext = useMemo<AttachmentsApiContext>(
    () => ({ token: context.token, tenantId: context.tenantId, branchId: context.branchId, role: context.role }),
    [context.token, context.tenantId, context.branchId, context.role],
  );
  const { items: attachments, loading: loadingDocuments, refresh: refreshDocuments } = useEntityAttachments(attachmentsContext, "custody_document", process.id);
  const mandados = useMemo(() => attachments.filter((item) => item.status === "stored" && item.documentType === "mandado"), [attachments]);

  async function attachMandado(file: File | undefined): Promise<void> {
    if (!file || uploading) return;
    setUploading(true);
    setUploadError(null);
    try {
      const saved = await uploadAttachment(attachmentsContext, "custody_document", process.id, file, undefined, undefined, "mandado");
      await refreshDocuments();
      if (saved) setOrderDocumentId(saved.id);
    } catch {
      setUploadError("Não foi possível guardar o mandado. Tente de novo.");
    } finally {
      setUploading(false);
      if (fileInput.current) fileInput.current.value = "";
    }
  }

  function validate(): FieldErrors {
    const errors: FieldErrors = {};
    const dateProblem = exitDateProblem(exitAt, process.enteredAt);
    if (dateProblem) errors.exitAt = dateProblem;
    if (!courtCaseNumber.trim()) errors.courtCaseNumber = "Informe o número do processo judicial.";
    if (!courtName.trim()) errors.courtName = "Informe a vara.";
    if (!officerName.trim()) errors.officerName = "Informe o nome do oficial de justiça.";
    if (!officerFunctionalId.trim()) errors.officerFunctionalId = "Informe a identificação funcional do oficial.";
    if (!orderReference.trim()) errors.orderReference = "Informe o documento da ordem.";
    if (kind === "judicial" && !mandados.some((item) => item.id === orderDocumentId)) errors.orderDocumentId = "Anexe ou escolha o mandado judicial.";
    return errors;
  }

  async function register() {
    if (closed) return;
    const errors = validate();
    setFieldErrors(errors);
    if (Object.keys(errors).length > 0 || lock) return;
    setSaving(true);
    setFailure(null);
    const exitIso = new Date(exitAt).toISOString();
    try {
      const act = await registerJudicialExit(context, process.id, { courtCaseNumber, courtName, officerName, officerFunctionalId, orderReference, documentId: orderDocumentId!, exitAt: exitIso });
      onDone(act);
    } catch (error) {
      setFailure(error instanceof ProcessExitError ? error.message : "Não foi possível registrar a saída.");
      setStep(1);
    } finally {
      setSaving(false);
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (appearance === "B" && step === 1 && !closed) {
      const errors = validate();
      setFieldErrors(errors);
      if (Object.keys(errors).length === 0 && !lock) setStep(2);
      return;
    }
    void register();
  }

  const subtitle = [process.vehiclePlate, [process.vehicleBrand, process.vehicleModel].filter(Boolean).join(" ")].filter(Boolean).join(" · ");
  const submitLabel = kind === "judicial" ? "Registrar saída judicial" : "Registrar saída";
  const lockReason = lock === "hold" ? "Registre o levantamento do bloqueio antes" : lock === "debt" ? "Calcule o débito antes de registrar a saída judicial" : null;

  const kindSelector = canOther && canJudicial ? (
    <div className="pat-seg" role="group" aria-label="Tipo de saída" style={{ display: "flex", gap: 8, marginBottom: 12 }}>
      <Button type="button" variant={kind === "other" ? "primary" : "secondary"} aria-pressed={kind === "other"} onClick={() => { setKind("other"); setStep(1); }}>
        <Route size={15} aria-hidden /> Outro destino
      </Button>
      <Button type="button" variant={kind === "judicial" ? "primary" : "secondary"} aria-pressed={kind === "judicial"} onClick={() => { setKind("judicial"); setStep(1); }}>
        <Scale size={15} aria-hidden /> Ordem judicial
      </Button>
    </div>
  ) : null;

  const dateField = (
    <Input
      type="datetime-local"
      label="Data e hora da saída *"
      value={exitAt}
      onChange={(event) => setExitAt(event.target.value)}
      helper={fieldErrors.exitAt ?? "Começa com agora; nunca no futuro."}
      aria-invalid={fieldErrors.exitAt ? true : undefined}
      data-campo="exitAt"
    />
  );

  const otherNotice = (
    <div data-outro-destino="fechado">
      <Alert title="A saída para outro destino exige documento anexado." tone="info">
        Ela ainda não é feita por esta tela. Para <b>reparo</b>, use a liberação do veículo, com autorização e data de volta. Para{" "}
        <b>outro pátio</b>, a troca ainda não está disponível: o veículo continua neste pátio, e quem orienta é o Gestor de unidade.
      </Alert>
    </div>
  );

  const judicialFields = (
    <div className="pat-ab-detail-grid" style={{ gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 12 }}>
      <Input label="Nº do processo judicial *" value={courtCaseNumber} onChange={(event) => setCourtCaseNumber(event.target.value)} helper={fieldErrors.courtCaseNumber} maxLength={160} data-campo="courtCaseNumber" />
      <Input label="Vara *" value={courtName} onChange={(event) => setCourtName(event.target.value)} helper={fieldErrors.courtName} maxLength={160} data-campo="courtName" />
      <Input label="Nome do oficial de justiça *" value={officerName} onChange={(event) => setOfficerName(event.target.value)} helper={fieldErrors.officerName} maxLength={160} data-campo="officerName" />
      <Input label="Identificação do oficial de justiça *" value={officerFunctionalId} onChange={(event) => setOfficerFunctionalId(event.target.value)} helper={fieldErrors.officerFunctionalId ?? "Matrícula ou identificação funcional."} maxLength={80} data-campo="officerFunctionalId" />
      <Input label="Documento da ordem *" value={orderReference} onChange={(event) => setOrderReference(event.target.value)} helper={fieldErrors.orderReference} maxLength={240} data-campo="orderReference" />
      {dateField}
      <div style={{ gridColumn: "1 / -1", border: "1px solid var(--border-subtle)", borderRadius: "var(--radius-8)", padding: "var(--space-12)", display: "grid", gap: "var(--space-8)" }} data-campo="orderDocumentId">
        <span style={{ fontSize: "var(--text-sm)", fontWeight: 700 }}>Mandado judicial *</span>
        {loadingDocuments ? (
          <p style={{ fontSize: "var(--text-xs)", color: "var(--text-secondary)", margin: 0 }}>Procurando os documentos guardados…</p>
        ) : mandados.length === 0 ? (
          <p style={{ fontSize: "var(--text-xs)", color: "var(--text-secondary)", margin: 0 }}>Nenhum mandado guardado para este veículo. Anexe o arquivo do mandado da ordem.</p>
        ) : (
          mandados.map((item: AttachmentView) => (
            <label key={item.id} style={{ display: "flex", alignItems: "center", gap: "var(--space-8)", minHeight: 44, fontSize: "var(--text-sm)", cursor: "pointer" }}>
              <input type="radio" name="mandado" checked={item.id === orderDocumentId} onChange={() => setOrderDocumentId(item.id)} disabled={uploading || loadingDocuments} />
              <span>Mandado anexado em {item.uploadedAt || "—"}</span>
            </label>
          ))
        )}
        {uploadError ? (
          <div role="alert">
            <Alert title="O mandado não foi guardado" tone="danger">
              {uploadError}
            </Alert>
          </div>
        ) : null}
        {fieldErrors.orderDocumentId ? (
          <div role="alert">
            <Alert title="Falta o mandado" tone="danger">
              {fieldErrors.orderDocumentId}
            </Alert>
          </div>
        ) : null}
        <div>
          <input
            ref={fileInput}
            type="file"
            accept=".pdf,.jpg,.jpeg,.png,.webp"
            hidden
            aria-label="Arquivo do mandado judicial"
            onChange={(event) => void attachMandado(event.target.files?.[0])}
          />
          <Button type="button" size="sm" variant="secondary" onClick={() => fileInput.current?.click()} disabled={uploading || loadingDocuments}>
            <FileUp size={14} aria-hidden /> {uploading ? "Guardando…" : mandados.length > 0 ? "Anexar outro mandado" : "Anexar mandado"}
          </Button>
        </div>
      </div>
    </div>
  );

  const debtPanel: ReactNode =
    kind !== "judicial" ? null : lock === "hold" ? (
      <div role="alert" className="pat-banner pat-banner--warning" data-trava="bloqueio">
        <Lock size={15} aria-hidden="true" />
        <span>
          <b>Este processo está em bloqueio judicial.</b> Registre primeiro o levantamento do bloqueio, com o fundamento, na ficha. Depois disso, a saída por ordem judicial fica liberada.
        </span>
      </div>
    ) : lock === "debt" ? (
      <div role="alert" className="pat-banner pat-banner--warning" data-trava="debito">
        <AlertTriangle size={15} aria-hidden="true" />
        <span>
          <b>O débito ainda não foi calculado.</b> A ordem judicial dispensa o pagamento, mas não o cálculo: calcule as diárias na ficha e volte para registrar a saída.
        </span>
      </div>
    ) : (
      <div className="pat-banner" data-debito-saida="">
        <Info size={15} aria-hidden="true" />
        <span>
          <b data-valor-debito="">Débito apurado: {debtText}</b> A ordem dispensa o pagamento, não a apuração: o valor fica registrado na saída e continua em aberto no histórico.
        </span>
      </div>
    );

  const whatHappens = (
    <ul className="pat-ab-detail-note" style={{ margin: 0, paddingLeft: 18, display: "grid", gap: 4 }} aria-label="O que vai acontecer">
      <li>A vaga fica livre e as diárias param de contar na data da saída.</li>
      <li>O débito fica registrado na saída, sem quitar.</li>
      <li>O veículo aparece em Ordens judiciais e em Outros destinos.</li>
      <li>O termo de liberação fica pronto para imprimir.</li>
      <li>Não dá para desfazer pela tela.</li>
    </ul>
  );

  const confirmation = (
    <dl className="pat-ab-detail-grid" style={{ gridTemplateColumns: "max-content minmax(0, 1fr)", gap: "6px 14px", margin: 0 }} data-passo="conferir">
      <dt>Tipo</dt>
      <dd>Saída por ordem judicial</dd>
      <dt>Processo</dt>
      <dd className="pat-mono">{courtCaseNumber}</dd>
      <dt>Vara</dt>
      <dd>{courtName}</dd>
      <dt>Oficial</dt>
      <dd>{officerName} · {officerFunctionalId}</dd>
      <dt>Documento</dt>
      <dd>{orderReference}</dd>
      <dt>Mandado</dt>
      <dd>{orderDocumentId ? "Anexado" : "—"}</dd>
      <dt>Débito</dt>
      <dd>{debtText ?? "—"} · fica em aberto</dd>
      <dt>Saída</dt>
      <dd>{exitAt.replace("T", " ")}</dd>
    </dl>
  );

  const body = closed ? otherNotice : (
    appearance === "B" && step === 2 ? (
      <>
        {confirmation}
        {whatHappens}
      </>
    ) : appearance === "C" ? (
      <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1.4fr) minmax(0, 1fr)", gap: 16, alignItems: "start" }}>
        <div>{judicialFields}</div>
        <aside aria-label="O que vai acontecer" style={{ display: "grid", gap: 10 }}>
          <strong>O que vai acontecer</strong>
          {debtPanel}
          {whatHappens}
        </aside>
      </div>
    ) : (
      <>
        {judicialFields}
        {debtPanel}
        {appearance === "B" ? null : whatHappens}
      </>
    )
  );

  const primaryLabel = appearance === "B" && step === 1 && !closed ? "Continuar" : saving ? "Registrando…" : submitLabel;
  const memoSubtitle = useMemo(() => subtitle, [subtitle]);

  return (
    <Modal title={appearance === "B" && step === 2 ? "Conferir a saída" : "Registrar saída do pátio"} open onClose={onClose} size="lg">
      <form onSubmit={handleSubmit} noValidate data-modal="registrar-saida" data-aparencia-modal={appearance}>
        <p className="pat-ab-detail-note" style={{ margin: "0 0 10px" }}>{memoSubtitle}</p>
        {failure ? (
          <Alert title="Não foi possível registrar a saída." tone="danger">
            Nada foi alterado: o processo, a vaga e o débito continuam como estavam. {failure}
          </Alert>
        ) : null}
        {appearance === "B" && step === 2 ? null : kindSelector}
        <div style={{ display: "grid", gap: 12 }}>{body}</div>
        <div className="exit-process-footer" data-rodape-modal="" style={{ display: "flex", justifyContent: "flex-end", alignItems: "center", gap: 8, marginTop: 16 }}>
          <span className="pat-ab-detail-note" style={{ marginRight: "auto", display: "inline-flex", alignItems: "center", gap: 6 }}>
            <ShieldCheck size={14} aria-hidden /> {closed ? "Só quem autoriza saídas vê esta opção." : "Só quem pode liberar veículos vê esta opção."}
          </span>
          {appearance === "B" && step === 2 ? (
            <Button type="button" variant="secondary" onClick={() => setStep(1)} disabled={saving}>
              Voltar
            </Button>
          ) : (
            <Button type="button" variant="secondary" onClick={onClose} disabled={saving}>
              Cancelar
            </Button>
          )}
          <Button type="submit" disabled={saving || closed || Boolean(lock)} title={lockReason ?? (closed ? "Esta saída ainda não é feita por esta tela" : undefined)} aria-busy={saving ? true : undefined} data-acao="registrar-saida">
            <Check size={14} aria-hidden /> {primaryLabel}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
