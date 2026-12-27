import { AlertTriangle, Check, FileUp, Info, Lock, Route, Scale, ShieldCheck } from "lucide-react";
import type { FormEvent, ReactNode } from "react";
import { useEffect, useMemo, useRef, useState } from "react";

import { Alert, Button, Input, Modal, Select } from "../../../../components/ui";
import { ApiError } from "../../../../services/api/client";
import type { Appearance } from "../../../appearance";
import { uploadAttachment } from "../../../attachments/attachments.service";
import type { AttachmentsApiContext } from "../../../attachments/attachments.types";
import { formatMoney } from "../../charges/charges.adapter";
import { getStatement } from "../../charges/charges.service";
import { formatDateTime } from "../processes.adapter";
import {
  listCustodyDocuments,
  registerJudicialExit,
  registerOtherDestinationExit,
  ProcessExitError,
} from "../processes.service";
import { getYardOccupancy } from "../../yards/yards.service";
import type { YardItem, YardSpotItem } from "../../yards/yards.types";
import { listTransferDestinationYards, startYardTransfer } from "../yard-transfers.service";
import { SpotPickerSelectors } from "./SpotPickerModal";
import type {
  CustodyDocumentOption,
  ExitDocumentKind,
  ProcessDetail,
  ProcessExitAct,
  ProcessesApiContext,
} from "../processes.types";

// B-LEG-M01-01 (fatia 01c) — "Registrar saída" da ficha do processo (referência aprovada
// `screen-refs/outros-destinos-ordens-judiciais-3opcoes.reference.html`, partes T3/T4; molde `SpotPickerModal.tsx`).
// Dois tipos: ordem judicial (POST …/judicial-exit, impound:transition + release:process) e outro destino (B-SAIDA-SEM-
// AUTORIZACAO, 3ª entrega), que exige quem autorize (release:approve), documento guardado do veículo e o que ele é. A tela
// valida o óbvio (obrigatórios, data nunca no futuro); o servidor decide o resto numa transação só (erro = nada muda).
// O débito mostrado é o SALDO que o servidor devolveu na guia de débitos: a tela não soma, não recalcula e não quita
// (E-01C-06). As três aparências da ficha mudam só a arrumação. O reparo continua pelo caminho dele: não aparece
// aqui. Outro pátio da empresa pede também pátio e vaga livre, e a resposta é uma troca em andamento, não um ato de saída;
// a dívida vai junto com o veículo, sem quitar nem reajustar nada. A ordem judicial exige mandado guardado (B-SAIDA-JUDICIAL-MANDADO), conferido no servidor, e usa a
// MESMA grade/lista/rodapé do outro destino, com o débito sempre à vista sem rolar.

export type ExitKindChoice = "other" | "judicial";

/** Destinos de saída que o servidor aceita nesta tela: reparo usa a liberação. */
export type ExitDestination = "AUTHORITY" | "OTHER" | "THEFT_REPORT" | "SAME_TENANT_YARD";

export const EXIT_DESTINATION_LABELS: Readonly<Record<ExitDestination, string>> = {
  AUTHORITY: "Órgão público",
  OTHER: "Outro destino",
  THEFT_REPORT: "Comunicação de furto",
  SAME_TENANT_YARD: "Outro pátio da empresa",
};

/** Recusas que tiram a vaga escolhida do jogo: a tela relê as vagas e pede outra. */
const SPOT_REFUSALS: readonly string[] = ["spot_not_free", "destination_spot_not_found", "destination_spot_yard_mismatch"];

export const EXIT_DOCUMENT_KIND_LABELS: Readonly<Record<ExitDocumentKind, string>> = {
  RELEASE_DOCUMENT: "Documento de liberação",
  WRITTEN_ORDER: "Ordem escrita",
  POLICE_REPORT: "Boletim de furto",
};

/** O boletim entra como ofício (não há tipo próprio); os demais aceitam ofício ou mandado — igual ao servidor. */
export function exitDocumentTypesFor(kind: ExitDocumentKind): readonly ("oficio" | "mandado")[] {
  return kind === "POLICE_REPORT" ? ["oficio"] : ["oficio", "mandado"];
}

const FUTURE_SKEW_MS = 5 * 60 * 1000;

/** "Agora" no formato do campo de data e hora (local, AAAA-MM-DDTHH:mm). */
export function nowLocalInput(now: Date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}`;
}

/** "Ofício · guardado em … · por …": o que a pessoa usa para saber qual arquivo é. */
export function documentDetails(item: Pick<CustodyDocumentOption, "documentType" | "uploadedAt" | "uploadedByName">): string {
  const type = item.documentType === "mandado" ? "Mandado" : "Ofício";
  return `${type} · Guardado em ${formatDateTime(item.uploadedAt)}${item.uploadedByName ? ` · por ${item.uploadedByName}` : ""}`;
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
  canAttach = false,
  canReadDebt = false,
  onRefreshStatement,
  debtBalance,
  currency,
  initialKind = "other",
  appearance = "A",
  onClose,
  onDone,
  onTransferStarted,
}: {
  readonly process: ProcessDetail;
  readonly context: ProcessesApiContext;
  /** Só quem autoriza saídas (release:approve) vê o outro destino. */
  readonly canOther: boolean;
  /** Só quem pode liberar veículos (release:process) vê a ordem judicial. */
  readonly canJudicial: boolean;
  /** Só quem pode anexar documento ao veículo (impound:create) vê o botão de anexar. */
  readonly canAttach?: boolean;
  /** A guia só é lida e exibida a quem tem acesso à cobrança. */
  readonly canReadDebt?: boolean;
  readonly onRefreshStatement?: () => Promise<void>;
  /** Saldo devedor como o servidor devolveu (guia de débitos); null = sem resposta do servidor. */
  readonly debtBalance: string | null;
  readonly currency: string;
  readonly initialKind?: ExitKindChoice;
  readonly appearance?: Appearance;
  readonly onClose: () => void;
  readonly onDone: (act: ProcessExitAct) => void;
  /** A troca de pátio começou. Sem ele (quem não lê o cadastro de pátios), "Outro pátio da empresa" não é oferecido. */
  readonly onTransferStarted?: () => void;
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
  const [uploadError, setUploadError] = useState<string | null>(null);
  // Outro destino — o que a pessoa declara; quem confere cada um é o servidor.
  const [destination, setDestination] = useState<ExitDestination>("AUTHORITY");
  const [documentKind, setDocumentKind] = useState<ExitDocumentKind>("RELEASE_DOCUMENT");
  const [documentId, setDocumentId] = useState("");
  const [authorityReference, setAuthorityReference] = useState("");
  const [issuerName, setIssuerName] = useState("");
  const [issuerBody, setIssuerBody] = useState("");
  const [samePersonReason, setSamePersonReason] = useState("");
  // Só aparece quando o servidor exige (recusa release_second_person_required): some por padrão.
  const [samePersonRequired, setSamePersonRequired] = useState(false);
  const samePersonRef = useRef<HTMLTextAreaElement>(null);
  const [reason, setReason] = useState("");
  const [documents, setDocuments] = useState<readonly CustodyDocumentOption[]>([]);
  const [documentsError, setDocumentsError] = useState<null | "forbidden" | "error">(null);
  const [loadingDocuments, setLoadingDocuments] = useState(true);
  const [attachType, setAttachType] = useState<"oficio" | "mandado">("oficio");
  const [uploading, setUploading] = useState(false);
  const [attachError, setAttachError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  // Recusa clara do servidor (nada gravado) é diferente de resposta perdida (pode ter gravado).
  const [transferRefused, setTransferRefused] = useState(false);
  const [refusedDebt, setRefusedDebt] = useState<null | "loading" | "unavailable" | { balance: string; currency: string }>(null);
  const [isDebtRefusal, setIsDebtRefusal] = useState(false);
  const [step, setStep] = useState<1 | 2>(1);
  // Outro pátio da empresa — pátio de destino e vaga livre, lidos só quando esse destino é escolhido.
  const [yards, setYards] = useState<readonly YardItem[]>([]);
  const [yardId, setYardId] = useState("");
  const [spots, setSpots] = useState<readonly YardSpotItem[]>([]);
  const [spotId, setSpotId] = useState("");
  const [loadingYards, setLoadingYards] = useState(false);
  const [loadingSpots, setLoadingSpots] = useState(false);
  const [yardsError, setYardsError] = useState<string | null>(null);
  const [spotsError, setSpotsError] = useState<string | null>(null);
  const [yardsRead, setYardsRead] = useState(0);
  const [spotsRead, setSpotsRead] = useState(0);

  const visibleBalance = refusedDebt === null ? debtBalance : typeof refusedDebt === "object" ? refusedDebt.balance : null;
  const visibleCurrency = refusedDebt !== null && typeof refusedDebt === "object" ? refusedDebt.currency : currency;
  // Depois de uma recusa, saldo sem leitura não é "débito não calculado": o envio relê antes de gravar.
  const rereadPending = canReadDebt && refusedDebt !== null && typeof refusedDebt !== "object";
  const lock = kind !== "judicial" ? null : rereadPending && process.status !== "JUDICIAL_HOLD" ? null : judicialLock(process, visibleBalance);
  const debtText = visibleBalance === null ? null : formatMoney(visibleBalance, visibleCurrency);
  const isTheft = destination === "THEFT_REPORT";
  const isTransfer = kind === "other" && destination === "SAME_TENANT_YARD";
  const effectiveKind: ExitDocumentKind = isTheft ? "POLICE_REPORT" : documentKind;
  const acceptedTypes = exitDocumentTypesFor(effectiveKind);
  const offeredDocuments = documents.filter((item) => item.documentType !== null && (acceptedTypes as readonly string[]).includes(item.documentType));
  const chosenDocument = offeredDocuments.find((item) => item.id === documentId) ?? null;

  function showDocuments(items: readonly CustodyDocumentOption[] | null) {
    setDocuments(items ?? []);
    setDocumentsError(items === null ? "forbidden" : null);
  }

  function showDocumentsFailure(error: unknown) {
    setDocuments([]);
    setDocumentsError(error instanceof ApiError && error.status === 403 ? "forbidden" : "error");
  }

  useEffect(() => {
    let cancelled = false;
    setLoadingDocuments(true);
    setDocumentsError(null);
    listCustodyDocuments(context, process.id).then((items) => {
      if (!cancelled) showDocuments(items);
    }).catch((error: unknown) => {
      if (!cancelled) showDocumentsFailure(error);
    }).finally(() => { if (!cancelled) setLoadingDocuments(false); });
    return () => {
      cancelled = true;
    };
  }, [context, process.id]);

  useEffect(() => {
    // O boletim só entra como ofício; trocou para furto, o anexo novo não é mais um mandado.
    const only = acceptedTypes[0];
    if (acceptedTypes.length === 1 && only && attachType !== only) setAttachType(only);
  }, [acceptedTypes, attachType]);

  useEffect(() => {
    // Trocar o destino ou o tipo do documento pode deixar a escolha incompatível (ex.: mandado num furto, que só
    // aceita ofício): limpa a escolha para não enviar o documento errado junto do tipo novo (B-SAIDA-SEM-AUTORIZACAO).
    if (documentId && !chosenDocument) setDocumentId("");
  }, [documentId, chosenDocument]);

  useEffect(() => {
    if (samePersonRequired) samePersonRef.current?.focus();
  }, [samePersonRequired]);

  useEffect(() => {
    if (!isTransfer) return undefined;
    let active = true;
    setLoadingYards(true);
    setYardsError(null);
    listTransferDestinationYards(context, process.yardId).then(
      (items) => {
        if (active) setYards(items);
      },
      () => {
        if (active) setYardsError("Tente novamente para consultar os pátios disponíveis.");
      },
    ).finally(() => {
      if (active) setLoadingYards(false);
    });
    return () => {
      active = false;
    };
  }, [context, isTransfer, process.yardId, yardsRead]);

  useEffect(() => {
    if (!isTransfer || !yardId) return undefined;
    let active = true;
    setLoadingSpots(true);
    setSpotsError(null);
    getYardOccupancy(context, yardId).then(
      (occupancy) => {
        if (active) setSpots(occupancy.items.filter((spot) => spot.status === "FREE"));
      },
      () => {
        if (active) setSpotsError("Tente novamente para consultar as vagas livres.");
      },
    ).finally(() => {
      if (active) setLoadingSpots(false);
    });
    return () => {
      active = false;
    };
  }, [context, isTransfer, yardId, spotsRead]);

  function chooseYard(next: string) {
    setYardId(next);
    setSpotId("");
    setSpots([]);
    setSpotsError(null);
    setLoadingSpots(Boolean(next));
  }

  const attachmentsContext = useMemo<AttachmentsApiContext>(
    () => ({ token: context.token, tenantId: context.tenantId, branchId: context.branchId, role: context.role }),
    [context.token, context.tenantId, context.branchId, context.role],
  );
  const mandados = useMemo(() => documents.filter((item) => item.documentType === "mandado"), [documents]);

  /** Relê a ficha depois de anexar; o arquivo recém-guardado fica escolhido. Falha de releitura não é falha do envio. */
  async function reloadDocuments(savedId: string | undefined, choose: (id: string) => void): Promise<void> {
    try {
      showDocuments(await listCustodyDocuments(context, process.id));
      if (savedId) choose(savedId);
    } catch (error) {
      showDocumentsFailure(error);
    }
  }

  async function attachMandado(file: File | undefined): Promise<void> {
    if (!canAttach || !file || uploading) return;
    setUploading(true);
    setUploadError(null);
    try {
      const saved = await uploadAttachment(attachmentsContext, "custody_document", process.id, file, undefined, undefined, "mandado");
      await reloadDocuments(saved?.id, setOrderDocumentId);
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
    if (kind === "judicial") {
      if (!courtCaseNumber.trim()) errors.courtCaseNumber = "Informe o número do processo judicial.";
      if (!courtName.trim()) errors.courtName = "Informe a vara.";
      if (!officerName.trim()) errors.officerName = "Informe o nome do oficial de justiça.";
      if (!officerFunctionalId.trim()) errors.officerFunctionalId = "Informe a identificação funcional do oficial.";
      if (!orderReference.trim()) errors.orderReference = "Informe o documento da ordem.";
      if (!mandados.some((item) => item.id === orderDocumentId)) errors.orderDocumentId = "Anexe ou escolha o mandado judicial.";
      return errors;
    }
    if (isTransfer) {
      if (!yardId) errors.destinationYardId = "Escolha o pátio de destino.";
      if (!spotId) errors.destinationSpotId = "Escolha a vaga de destino.";
    }
    if (!chosenDocument) errors.documentId = "Escolha ou anexe o documento que autoriza a saída.";
    if (!authorityReference.trim()) errors.authorityReference = "Informe o número do documento que autoriza a saída.";
    if (!reason.trim()) errors.reason = "Informe o motivo da saída.";
    if ((!isTheft && documentKind === "WRITTEN_ORDER") || isTheft) {
      if (!issuerBody.trim()) errors.issuerBody = isTheft ? "Informe a delegacia do boletim." : "Informe o órgão que mandou liberar.";
    }
    if (!isTheft && documentKind === "WRITTEN_ORDER" && !issuerName.trim()) errors.issuerName = "Informe quem mandou liberar.";
    if (samePersonRequired && !samePersonReason.trim()) errors.samePersonReason = "Informe o motivo de autorizar sozinho.";
    return errors;
  }

  /** Relê o saldo no servidor e mostra o que veio; nunca reaproveita o anterior. */
  async function rereadDebt(): Promise<void> {
    setRefusedDebt("loading");
    if (!canReadDebt) {
      setRefusedDebt("unavailable");
      return;
    }
    try {
      const latest = await getStatement(context, process.id);
      setRefusedDebt(latest?.balance == null ? "unavailable" : { balance: latest.balance, currency: latest.currency });
    } catch {
      setRefusedDebt("unavailable");
    }
    try { await onRefreshStatement?.(); } catch { /* O saldo relido acima segue independente da guia. */ }
  }

  /** O servidor não gravou a saída por causa do débito (há valor a pagar, ou o valor conferido mudou). */
  async function handleDebtRefusal(error: unknown): Promise<void> {
    if (!(error instanceof ProcessExitError) || (error.reason !== "exit_debts_unsettled" && error.reason !== "exit_debt_changed")) return;
    setIsDebtRefusal(true);
    await rereadDebt();
  }

  async function register() {
    if (kind === "other") {
      const errors = validate();
      setFieldErrors(errors);
      if (Object.values(errors).some(Boolean)) return;
      // Sem valor na tela não há o que confirmar: lê primeiro e pede a confirmação.
      if (canReadDebt && visibleBalance === null) {
        setSaving(true);
        await rereadDebt();
        setSaving(false);
        setStep(1);
        return;
      }
      const confirmedDebtAmount = visibleBalance ?? undefined;
      setSaving(true);
      setFailure(null);
      setIsDebtRefusal(false);
      setRefusedDebt((current) => current === null ? null : "unavailable");
      const exitIso = new Date(exitAt).toISOString();
      try {
        const input = {
          exitAt: exitIso,
          reason: reason.trim(),
          documentId,
          documentKind: effectiveKind,
          authorityReference: authorityReference.trim(),
          ...(effectiveKind === "WRITTEN_ORDER" ? { issuerName: issuerName.trim(), issuerBody: issuerBody.trim() } : {}),
          ...(effectiveKind === "POLICE_REPORT" ? { issuerBody: issuerBody.trim() } : {}),
          ...(samePersonReason.trim() ? { samePersonReason: samePersonReason.trim() } : {}),
          ...(confirmedDebtAmount === undefined ? {} : { confirmedDebtAmount }),
        };
        if (destination === "SAME_TENANT_YARD") {
          await startYardTransfer(context, process.id, { ...input, destinationYardId: yardId, destinationSpotId: spotId });
          onTransferStarted?.();
          return;
        }
        onDone(await registerOtherDestinationExit(context, process.id, { ...input, destinationType: destination }));
      } catch (error) {
        if (error instanceof ProcessExitError && error.reason && SPOT_REFUSALS.includes(error.reason)) {
          setSpotId("");
          setSpots([]);
          setSpotsRead((value) => value + 1);
        }
        setTransferRefused(error instanceof ProcessExitError && error.status >= 400 && error.status < 500);
        // A recusa por segunda pessoa é o servidor PEDINDO o motivo: revela o campo e devolve o foco a ele.
        if (error instanceof ProcessExitError && error.reason === "release_second_person_required") {
          setSamePersonRequired(true);
        }
        setFailure(error instanceof ProcessExitError ? error.message : "Não foi possível registrar a saída.");
        setStep(1);
        await handleDebtRefusal(error);
      } finally {
        setSaving(false);
      }
      return;
    }
    const errors = validate();
    setFieldErrors(errors);
    if (Object.keys(errors).length > 0 || lock) return;
    if (rereadPending) {
      setSaving(true);
      await rereadDebt();
      setSaving(false);
      setStep(1);
      return;
    }
    setSaving(true);
    setFailure(null);
    setIsDebtRefusal(false);
    const confirmedDebtAmount = visibleBalance ?? undefined;
    setRefusedDebt((current) => current === null ? null : "unavailable");
    const exitIso = new Date(exitAt).toISOString();
    try {
      const act = await registerJudicialExit(context, process.id, { courtCaseNumber, courtName, officerName, officerFunctionalId, orderReference, documentId: orderDocumentId!, exitAt: exitIso, ...(confirmedDebtAmount === undefined ? {} : { confirmedDebtAmount }) });
      onDone(act);
    } catch (error) {
      setFailure(error instanceof ProcessExitError ? error.message : "Não foi possível registrar a saída.");
      setStep(1);
      await handleDebtRefusal(error);
    } finally {
      setSaving(false);
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (appearance === "B" && step === 1) {
      const errors = validate();
      setFieldErrors(errors);
      if (!Object.values(errors).some(Boolean) && !lock) setStep(2);
      return;
    }
    void register();
  }

  async function attach(file: File | undefined): Promise<void> {
    if (!file || uploading) return;
    setUploading(true);
    setAttachError(null);
    try {
      const saved = await uploadAttachment(context, "custody_document", process.id, file, undefined, undefined, attachType);
      await reloadDocuments(saved?.id, setDocumentId);
    } catch (error) {
      setAttachError(attachErrorMessage(error));
    } finally {
      setUploading(false);
      if (fileInput.current) fileInput.current.value = "";
    }
  }

  const subtitle = [process.vehiclePlate, [process.vehicleBrand, process.vehicleModel].filter(Boolean).join(" ")].filter(Boolean).join(" · ");
  const submitLabel = kind === "judicial" ? "Registrar saída judicial" : isTransfer ? "Iniciar troca de pátio" : "Registrar saída";
  const lockReason = lock === "hold" ? "Registre o levantamento do bloqueio antes" : lock === "debt" ? "Calcule o débito antes de registrar a saída judicial" : null;

  const kindSelector = canOther && canJudicial ? (
    <div className="pat-seg" role="group" aria-label="Tipo de saída" style={{ display: "flex", gap: 8, marginBottom: 12 }}>
      <Button type="button" variant={kind === "other" ? "primary" : "secondary"} aria-pressed={kind === "other"} onClick={() => { setKind("other"); setStep(1); setFieldErrors({}); }}>
        <Route size={15} aria-hidden /> Outro destino
      </Button>
      <Button type="button" variant={kind === "judicial" ? "primary" : "secondary"} aria-pressed={kind === "judicial"} onClick={() => { setKind("judicial"); setStep(1); setFieldErrors({}); }}>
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

  const documentTypeOptions = (
    <>
      <option value="oficio">Ofício</option>
      {acceptedTypes.includes("mandado") ? <option value="mandado">Mandado</option> : null}
    </>
  );

  function documentRow(item: CustodyDocumentOption, name: string, checked: boolean, choose: (id: string) => void) {
    return (
      <label key={item.id} style={{ display: "flex", alignItems: "center", gap: 8, minHeight: 44, cursor: "pointer", fontSize: 14 }} data-documento-linha={item.id}>
        <input type="radio" name={name} data-documento-id={item.id} checked={checked} onChange={() => choose(item.id)} disabled={uploading} />
        <span style={{ display: "grid", gap: 2, minWidth: 0 }}>
          <span style={{ fontWeight: 600, overflowWrap: "anywhere" }}>{item.fileName ?? "Arquivo sem nome"}</span>
          <span style={{ fontSize: 12, color: "var(--text-secondary)" }}>{documentDetails(item)}</span>
        </span>
      </label>
    );
  }

  const documentsProblem = loadingDocuments ? (
    <p style={{ margin: 0 }}>Procurando os documentos guardados…</p>
  ) : documentsError === "forbidden" ? (
    <p role="alert" style={{ margin: 0 }}>Você não tem acesso aos documentos deste veículo.</p>
  ) : documentsError ? (
    <p role="alert" style={{ margin: 0 }}>Não foi possível carregar os documentos. Tente novamente.</p>
  ) : null;

  const documentPicker = (
    <fieldset className="pat-ab-detail-note" style={{ border: "1px solid var(--border-subtle)", borderRadius: 8, padding: 12, margin: 0 }} data-documento-picker="">
      <legend style={{ fontWeight: 700, padding: "0 4px" }}>Documento guardado do veículo *</legend>
      {documentsProblem ?? (offeredDocuments.length === 0 ? (
        <p style={{ margin: 0 }}>Nenhum documento guardado para este veículo. Anexe o arquivo que autoriza a saída.</p>
      ) : (
        <div className="exit-process-documents" data-lista-documentos="">
          {offeredDocuments.map((item) => documentRow(item, "exit-document", item.id === chosenDocument?.id, setDocumentId))}
        </div>
      ))}
      {attachError ? <Alert title="O documento não foi guardado" tone="danger">{attachError}</Alert> : null}
      {canAttach ? (
        <div style={{ display: "flex", gap: 8, alignItems: "flex-end", marginTop: 8, flexWrap: "wrap" }}>
          <Select label="Tipo do arquivo" value={attachType} onChange={(event) => setAttachType(event.target.value as "oficio" | "mandado")} data-campo="attachType" style={{ maxWidth: 180 }}>
            {documentTypeOptions}
          </Select>
          <input
            ref={fileInput}
            type="file"
            accept=".pdf,.jpg,.jpeg,.png,.webp"
            hidden
            aria-label="Arquivo do documento"
            onChange={(event) => void attach(event.target.files?.[0])}
          />
          <Button type="button" size="sm" variant="secondary" onClick={() => fileInput.current?.click()} disabled={uploading} data-acao="anexar-documento">
            <FileUp size={14} aria-hidden /> {uploading ? "Guardando…" : "Anexar documento"}
          </Button>
        </div>
      ) : (
        <p style={{ margin: "8px 0 0" }}>Você não pode anexar documentos deste veículo. Peça a quem cuida do pátio.</p>
      )}
      {fieldErrors.documentId ? <small role="alert" style={{ color: "var(--color-status-danger)" }}>{fieldErrors.documentId}</small> : null}
    </fieldset>
  );

  // Um novo ato exige nova escolha e novos dados, mesmo quando o arquivo anterior é compatível.
  function clearOtherActFields() {
    setDocumentId("");
    setAuthorityReference("");
    setIssuerName("");
    setIssuerBody("");
    setReason("");
    setSamePersonReason("");
    setSamePersonRequired(false);
    setFieldErrors({});
    chooseYard("");
  }

  const transferProblems = [
    !loadingYards && !yardsError && yards.length === 0 ? "Você não alcança nenhum outro pátio ativo da empresa." : null,
    yardId && !loadingSpots && !spotsError && spots.length === 0 ? "Nenhuma vaga livre neste pátio. Escolha outro pátio." : null,
    yardId ? null : fieldErrors.destinationYardId,
    spotId ? null : fieldErrors.destinationSpotId,
  ].filter((problem): problem is string => Boolean(problem));

  const otherFields = (
    <div className="exit-process-fields">
      <Select label="Destino *" value={destination} onChange={(event) => { const next = event.target.value as ExitDestination; if (next !== destination) clearOtherActFields(); setDestination(next); setDocumentKind("RELEASE_DOCUMENT"); }} data-campo="destinationType">
        <option value="AUTHORITY">{EXIT_DESTINATION_LABELS.AUTHORITY}</option>
        <option value="OTHER">{EXIT_DESTINATION_LABELS.OTHER}</option>
        <option value="THEFT_REPORT">{EXIT_DESTINATION_LABELS.THEFT_REPORT}</option>
        {onTransferStarted ? <option value="SAME_TENANT_YARD">{EXIT_DESTINATION_LABELS.SAME_TENANT_YARD}</option> : null}
      </Select>
      {isTransfer ? (
        <>
          <SpotPickerSelectors
            yards={yards}
            yardId={yardId}
            spots={spots}
            spotId={spotId}
            loadingYards={loadingYards}
            loadingSpots={loadingSpots}
            yardsError={yardsError}
            spotsError={spotsError}
            onYardChange={chooseYard}
            onSpotChange={setSpotId}
            onRetryYards={() => setYardsRead((value) => value + 1)}
            onRetrySpots={() => setSpotsRead((value) => value + 1)}
          />
          {transferProblems.map((problem) => (
            <small key={problem} role="alert" className="exit-field-full" style={{ color: "var(--color-status-danger)" }}>{problem}</small>
          ))}
        </>
      ) : null}
      {isTheft ? (
        <div className="ui-field" data-documento-fixo="boletim">
          <span>O que o documento é</span>
          <span style={{ fontSize: 14 }}>{EXIT_DOCUMENT_KIND_LABELS.POLICE_REPORT} — o furto só sai com o boletim.</span>
        </div>
      ) : (
        <Select label="O que o documento é *" value={documentKind} onChange={(event) => { const next = event.target.value as ExitDocumentKind; if (next !== documentKind) clearOtherActFields(); setDocumentKind(next); }} data-campo="documentKind">
          <option value="RELEASE_DOCUMENT">{EXIT_DOCUMENT_KIND_LABELS.RELEASE_DOCUMENT}</option>
          <option value="WRITTEN_ORDER">{EXIT_DOCUMENT_KIND_LABELS.WRITTEN_ORDER}</option>
        </Select>
      )}
      <Input label={isTheft ? "Número do boletim *" : "Número do documento *"} value={authorityReference} onChange={(event) => setAuthorityReference(event.target.value)} helper={fieldErrors.authorityReference} maxLength={120} data-campo="authorityReference" />
      {dateField}
      {!isTheft && documentKind === "WRITTEN_ORDER" ? (
        <Input label="Quem mandou *" value={issuerName} onChange={(event) => setIssuerName(event.target.value)} helper={fieldErrors.issuerName} maxLength={160} data-campo="issuerName" />
      ) : null}
      {isTheft || (!isTheft && documentKind === "WRITTEN_ORDER") ? (
        <Input label={isTheft ? "Delegacia *" : "Órgão *"} value={issuerBody} onChange={(event) => setIssuerBody(event.target.value)} helper={fieldErrors.issuerBody} maxLength={160} data-campo="issuerBody" />
      ) : null}
      <div className="exit-field-full">
        <label className="ui-field" htmlFor="other-destination-reason">
          <span>Motivo da saída *</span>
          <textarea id="other-destination-reason" className="ui-input" value={reason} onChange={(event) => setReason(event.target.value)} rows={2} maxLength={500} data-campo="reason" />
          {fieldErrors.reason ? <small role="alert">{fieldErrors.reason}</small> : <small>{isTransfer ? "Ex.: pátio lotado, veículo vai para onde há vaga." : "Ex.: veículo reivindicado pelo órgão, com a documentação apresentada."}</small>}
        </label>
      </div>
      <div className="exit-field-full">{documentPicker}</div>
      {samePersonRequired ? (
        <div className="exit-field-full">
          <label className="ui-field" htmlFor="other-same-person-reason">
            <span>Motivo de autorizar sozinho *</span>
            <textarea ref={samePersonRef} id="other-same-person-reason" className="ui-input" value={samePersonReason} onChange={(event) => setSamePersonReason(event.target.value)} rows={2} maxLength={500} data-campo="samePersonReason" aria-invalid={fieldErrors.samePersonReason ? true : undefined} />
            {fieldErrors.samePersonReason ? <small role="alert">{fieldErrors.samePersonReason}</small> : <small>Se você conferiu a cobrança do sistema antigo deste veículo, o certo é outra pessoa autorizar; se autorizar sozinho, escreva o motivo aqui — ele fica registrado e os gestores são avisados.</small>}
          </label>
        </div>
      ) : null}
    </div>
  );

  const judicialMandadoPicker = (
    <fieldset className="pat-ab-detail-note" style={{ border: "1px solid var(--border-subtle)", borderRadius: 8, padding: 12, margin: 0 }} data-campo="orderDocumentId">
      <legend style={{ fontWeight: 700, padding: "0 4px" }}>Mandado judicial *</legend>
      {documentsProblem ?? (mandados.length === 0 ? (
        <p style={{ margin: 0 }}>Nenhum mandado guardado para este veículo. {canAttach ? "Anexe o arquivo do mandado da ordem." : "Peça a quem pode anexar o mandado."}</p>
      ) : (
        <div className="exit-process-documents" data-lista-mandados="">
          {mandados.map((item) => documentRow(item, "mandado", item.id === orderDocumentId, setOrderDocumentId))}
        </div>
      ))}
      {uploadError ? (
        <Alert title="O mandado não foi guardado" tone="danger">{uploadError}</Alert>
      ) : null}
      {fieldErrors.orderDocumentId ? (
        <Alert title="Falta o mandado" tone="danger">{fieldErrors.orderDocumentId}</Alert>
      ) : null}
      {canAttach ? (
        <div style={{ display: "flex", gap: 8, alignItems: "flex-end", marginTop: 8 }}>
          <input
            ref={fileInput}
            type="file"
            accept=".pdf,.jpg,.jpeg,.png,.webp"
            hidden
            aria-label="Arquivo do mandado judicial"
            onChange={(event) => void attachMandado(event.target.files?.[0])}
          />
          <Button type="button" size="sm" variant="secondary" onClick={() => fileInput.current?.click()} disabled={uploading || loadingDocuments} data-acao="anexar-mandado">
            <FileUp size={14} aria-hidden /> {uploading ? "Guardando…" : mandados.length > 0 ? "Anexar outro mandado" : "Anexar mandado"}
          </Button>
        </div>
      ) : null}
    </fieldset>
  );

  const judicialFields = (
    <div className="exit-process-fields">
      <Input label="Nº do processo judicial *" value={courtCaseNumber} onChange={(event) => setCourtCaseNumber(event.target.value)} helper={fieldErrors.courtCaseNumber} maxLength={160} data-campo="courtCaseNumber" aria-invalid={fieldErrors.courtCaseNumber ? true : undefined} />
      <Input label="Vara *" value={courtName} onChange={(event) => setCourtName(event.target.value)} helper={fieldErrors.courtName} maxLength={160} data-campo="courtName" aria-invalid={fieldErrors.courtName ? true : undefined} />
      <Input label="Nome do oficial de justiça *" value={officerName} onChange={(event) => setOfficerName(event.target.value)} helper={fieldErrors.officerName} maxLength={160} data-campo="officerName" aria-invalid={fieldErrors.officerName ? true : undefined} />
      <Input label="Identificação do oficial de justiça *" value={officerFunctionalId} onChange={(event) => setOfficerFunctionalId(event.target.value)} helper={fieldErrors.officerFunctionalId ?? "Matrícula ou identificação funcional."} maxLength={80} data-campo="officerFunctionalId" aria-invalid={fieldErrors.officerFunctionalId ? true : undefined} />
      <Input label="Documento da ordem *" value={orderReference} onChange={(event) => setOrderReference(event.target.value)} helper={fieldErrors.orderReference} maxLength={240} data-campo="orderReference" aria-invalid={fieldErrors.orderReference ? true : undefined} />
      {dateField}
      <div className="exit-field-full">{judicialMandadoPicker}</div>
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
    ) : debtText === null ? (
      <div role="alert" className="pat-banner pat-banner--warning" data-trava="releitura">
        <AlertTriangle size={15} aria-hidden="true" />
        <span><b>O valor do débito ainda não foi relido.</b> Registre de novo para ler o valor atual antes de confirmar.</span>
      </div>
    ) : (
      <div className="pat-banner" data-debito-saida="">
        <Info size={15} aria-hidden="true" />
        <span>
          <b data-valor-debito="">Débito apurado: {debtText}</b> A ordem dispensa o pagamento, não a apuração: o valor fica registrado na saída e continua em aberto no histórico.
        </span>
      </div>
    );

  const otherDebtNote: ReactNode =
    isTransfer ? (
      <div className="pat-banner" data-outro-debito="">
        <Info size={15} aria-hidden="true" />
        <span>
          <b>{debtText ? `Débito apurado: ${debtText}. ` : null}A dívida vai junto com o veículo</b>
          {canReadDebt && !debtText ? " O valor ainda não foi lido; ele aparece aqui para você conferir antes de a troca começar." : null}
        </span>
      </div>
    ) : kind !== "other" || visibleBalance === null ? null : (
      <div className="pat-banner" data-outro-debito="">
        <Info size={15} aria-hidden="true" />
        <span><b>Débito apurado: {debtText}</b> Recebido do servidor; a tela não soma nem quita.</span>
      </div>
    );

  const judicialWhatHappens = (
    <ul className="pat-ab-detail-note" style={{ margin: 0, paddingLeft: 18, display: "grid", gap: 4 }} aria-label="O que vai acontecer">
      <li>A vaga fica livre no registro. As diárias são apuradas até o registro, se ainda não foram encerradas. Uma data anterior não apaga as diárias já apuradas.</li>
      <li>O débito fica registrado na saída, sem quitar.</li>
      <li>O veículo aparece em Ordens judiciais e em Outros destinos.</li>
      <li>O termo de liberação fica pronto para imprimir.</li>
      <li>Não dá para desfazer pela tela.</li>
    </ul>
  );

  const otherWhatHappens = (
    <ul className="pat-ab-detail-note" style={{ margin: 0, paddingLeft: 18, display: "grid", gap: 4 }} aria-label="O que vai acontecer">
      <li>A vaga fica livre no registro. As diárias são apuradas até o registro, se ainda não foram encerradas. Uma data anterior não apaga as diárias já apuradas.</li>
      <li>O documento, o número e quem mandou ficam gravados no ato da saída.</li>
      <li>Se houver valor a pagar, o servidor avisa e a saída não acontece.</li>
      <li>Não dá para desfazer pela tela.</li>
    </ul>
  );

  const transferWhatHappens = (
    <ul className="pat-ab-detail-note" style={{ margin: 0, paddingLeft: 18, display: "grid", gap: 4 }} aria-label="O que vai acontecer">
      <li>A vaga daqui fica livre agora, e a vaga escolhida fica reservada no pátio de destino.</li>
      <li>O chamado aberto do órgão vai junto com o veículo.</li>
      <li>O pátio de destino confere a placa e confirma a chegada.</li>
      <li>Enquanto o veículo estiver a caminho, a troca pode ser cancelada, com o motivo.</li>
    </ul>
  );

  const whatHappens = kind === "judicial" ? judicialWhatHappens : isTransfer ? transferWhatHappens : otherWhatHappens;

  const judicialConfirmation = (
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
      <dd>{mandados.find((item) => item.id === orderDocumentId)?.fileName ?? (orderDocumentId ? "Anexado" : "—")}</dd>
      <dt>Débito</dt>
      <dd>{debtText ?? "—"} · fica em aberto</dd>
      <dt>Saída</dt>
      <dd>{exitAt.replace("T", " ")}</dd>
    </dl>
  );

  const otherConfirmation = (
    <dl className="pat-ab-detail-grid" style={{ gridTemplateColumns: "max-content minmax(0, 1fr)", gap: "6px 14px", margin: 0 }} data-passo="conferir">
      <dt>Destino</dt>
      <dd>{EXIT_DESTINATION_LABELS[destination]}</dd>
      {isTransfer ? (
        <>
          <dt>Pátio e vaga</dt>
          <dd>{yards.find((yard) => yard.id === yardId)?.name} · {spots.find((spot) => spot.id === spotId)?.code}</dd>
        </>
      ) : null}
      <dt>Documento</dt>
      <dd>{EXIT_DOCUMENT_KIND_LABELS[effectiveKind]}</dd>
      <dt>Número</dt>
      <dd className="pat-mono">{authorityReference}</dd>
      {effectiveKind === "WRITTEN_ORDER" ? (
        <>
          <dt>Quem mandou</dt>
          <dd>{issuerName}</dd>
          <dt>Órgão</dt>
          <dd>{issuerBody}</dd>
        </>
      ) : effectiveKind === "POLICE_REPORT" ? (
        <>
          <dt>Delegacia</dt>
          <dd>{issuerBody}</dd>
        </>
      ) : null}
      <dt>Motivo</dt>
      <dd>{reason}</dd>
      {debtText ? (
        <>
          <dt>Débito</dt>
          <dd>{debtText}</dd>
        </>
      ) : null}
      <dt>Saída</dt>
      <dd>{exitAt.replace("T", " ")}</dd>
    </dl>
  );

  const confirmation = kind === "judicial" ? judicialConfirmation : otherConfirmation;

  const body = appearance === "B" && step === 2 ? (
    <>
      {confirmation}
      {whatHappens}
    </>
  ) : appearance === "C" ? (
    <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1.4fr) minmax(0, 1fr)", gap: 16, alignItems: "start" }}>
      <div>{kind === "judicial" ? judicialFields : otherFields}</div>
      <aside aria-label="O que vai acontecer" style={{ display: "grid", gap: 10 }}>
        <strong>O que vai acontecer</strong>
        {kind === "judicial" || isTransfer ? null : otherDebtNote}
        {whatHappens}
      </aside>
    </div>
  ) : (
    <>
      {kind === "judicial" ? judicialFields : otherFields}
      {kind === "judicial" || isTransfer ? null : otherDebtNote}
      {appearance === "B" ? null : whatHappens}
    </>
  );

  const primaryLabel = appearance === "B" && step === 1 ? "Continuar" : saving ? "Registrando…" : submitLabel;
  const memoSubtitle = useMemo(() => subtitle, [subtitle]);

  return (
    <Modal title={appearance === "B" && step === 2 ? "Conferir a saída" : "Registrar saída do pátio"} open onClose={onClose} size="lg">
      <form onSubmit={handleSubmit} noValidate data-modal="registrar-saida" data-aparencia-modal={appearance}>
        <div className="exit-process-head" data-cabecalho-modal="">
          <p className="pat-ab-detail-note" style={{ margin: "0 0 10px" }}>{memoSubtitle}</p>
          {failure ? (
            <Alert title={isTransfer ? "Não foi possível iniciar a troca de pátio." : "Não foi possível registrar a saída."} tone="danger">
              {isTransfer && transferRefused ? "A troca não começou." : isDebtRefusal ? "A saída não foi realizada." : "Não foi possível confirmar a saída. Confira a ficha e o extrato antes de tentar de novo."} {failure}
              {isDebtRefusal ? (refusedDebt === "loading" ? " Atualizando o extrato…" : refusedDebt === "unavailable" ? " Não foi possível atualizar o extrato. Consulte a guia de débitos." : refusedDebt ? ` Extrato atualizado: débito agora de ${debtText}.` : null) : null}
            </Alert>
          ) : null}
          {appearance === "B" && step === 2 ? null : kindSelector}
          {kind === "judicial" ? debtPanel : isTransfer ? otherDebtNote : null}
        </div>
        <div className="exit-process-miolo">{body}</div>
        <div className="exit-process-footer" data-rodape-modal="">
          <span className="pat-ab-detail-note" style={{ marginRight: "auto", display: "inline-flex", alignItems: "center", gap: 6 }}>
            <ShieldCheck size={14} aria-hidden /> {kind === "other" ? "Só quem autoriza saídas vê esta opção." : "Só quem pode liberar veículos vê esta opção."}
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
          <Button type="submit" disabled={saving || Boolean(lock)} title={lockReason ?? undefined} aria-busy={saving ? true : undefined} data-acao="registrar-saida">
            <Check size={14} aria-hidden /> {primaryLabel}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function attachErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 503) return "A verificação de segurança dos arquivos está fora do ar. Sem ela o documento não é guardado e a saída não pode ser autorizada. Tente de novo em alguns minutos.";
    if (error.status === 413) return "O arquivo é grande demais. Envie um arquivo menor.";
    if (error.status === 415) return "Envie o documento em PDF, JPG, PNG ou WEBP.";
    if (error.status === 422) return "O arquivo foi recusado na verificação de segurança. Confira o arquivo e tente com outro.";
    if (error.status === 403) return "Você não tem permissão para anexar documentos deste veículo.";
    if (error.status === 404) return "Este veículo não foi encontrado nos pátios em que você trabalha.";
  }
  return "Não foi possível enviar o arquivo. Confira a conexão e tente de novo.";
}