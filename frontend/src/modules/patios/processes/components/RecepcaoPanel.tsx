import { STATE_PANEL_LABELS } from "../../../../components/patterns/statePanelLabels";
import { StatePanel } from "../../../../components/patterns";
import { EntryInspectionPrintAction } from "./documents/EntryInspectionPrintAction";
import { Camera, CheckCircle2, ClipboardCheck, ShieldCheck } from "lucide-react";
import type { ReactNode } from "react";
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";

import { KpiStatCard } from "../../../../components/patterns";
import { Alert, Button, Card, Chip, Modal, Skeleton } from "../../../../components/ui";
import { ApiError } from "../../../../services/api/client";
import { EVALUATION_PERMISSION } from "../evaluation.logic";
import { TransitionError, transitionProcess } from "../fsm";
import { formatDateTime } from "../processes.adapter";
import { completeInspection, confirmReceptionDocuments, getEntrySuggestion, getInspection, getReceptionDocuments, saveInspection, uploadInspectionPhoto } from "../processes.service";
import type { EntrySuggestion, ImpoundStatus, InspectionPhotoPositionDescriptor, InspectionView, ProcessesApiContext, ReceptionDocuments, ReceptionDocumentType } from "../processes.types";
import {
  dirtyFields,
  draftPatch,
  emptyFieldsWithSuggestion,
  emptyReceptionValues,
  fieldSuggestions,
  FIX_FIELD_MESSAGE,
  isAcceptedReceptionPhoto,
  mergeServerValues,
  NEW_DRAFT_REVISION,
  newPhotoActionId,
  ODOMETER_MESSAGE,
  PHOTO_REFUSED_MESSAGE,
  RECEPTION_FIELDS,
  RECEPTION_STATE_FIELDS,
  receptionErrorMessage,
  receptionFieldError,
  receptionGaps,
  receptionPhotoErrorMessage,
  receptionPhotoHint,
  receptionReadErrorMessage,
  receptionValuesOf,
  sameAsSuggestion,
  SIGNATURE_OPTIONS,
  type FieldSuggestion,
  type ReceptionConflicts,
  type ReceptionField,
  type ReceptionFieldSpec,
  type ReceptionGap,
  type ReceptionValues,
} from "../recepcao.logic";
import { buildInspectionPhotoRows, buildRequiredEntryProgress, canUploadInspectionPhotoStage } from "./InspectionPhotosPanel";
import { RegistrarPendencia } from "./RegistrarPendencia";

// B-FECHA-RECEPCAO-TELA (F1b) — "Recepção do veículo": o resumo no dossiê (`RecepcaoPanel`) e a janela que preenche,
// fotografa, conclui e ativa a custódia (`RecepcaoDialog`). Tela-modelo da janela: `InspectionCorrectionDialog`; das
// fotos: `InspectionPhotosPanel`. A janela é IRMÃ da vista do dossiê, nunca filha: a releitura de fundo que falha troca a
// vista por um aviso, e o que a pessoa digitou tem de continuar na tela. Nada do rascunho vai para o armazenamento do
// navegador, porque há nome de pessoa.

export type ReceptionTarget = "dados" | "fotos" | "conclusao";
type LoadedView = NonNullable<InspectionView>;

function canAssessReception(context: ProcessesApiContext): boolean {
  return Boolean(context.permissions?.includes("impound:inspect") && context.permissions.includes(EVALUATION_PERMISSION));
}

const errorStatus = (error: unknown): number | undefined => (error instanceof ApiError ? error.status : undefined);
const errorReason = (error: unknown): string | undefined => (error instanceof ApiError ? error.reason : undefined);
const clock = (date: Date): string => new Intl.DateTimeFormat("pt-BR", { hour: "2-digit", minute: "2-digit" }).format(date);

const ICON = { iconColor: "var(--color-status-info)", iconBg: "var(--surface-panel-muted)" } as const;
const TAG_DONE = { label: "Completo", bg: "var(--surface-panel-muted)", fg: "var(--color-status-success)" } as const;
const TAG_MISSING = { label: "Falta", bg: "var(--surface-panel-muted)", fg: "var(--color-status-danger)" } as const;

export type InspectionReading = {
  readonly state: "reading" | "failed" | "read";
  readonly view: InspectionView;
  readonly message: string | null;
  /** O servidor recusou (401/403): não é falha, e tentar de novo não resolve. */
  readonly refused: boolean;
  readonly retry: () => void;
};

/**
 * O estado da leitura para as seções que só recebem a vistoria (`null` = não veio). Sem o provedor (vista isolada), vale o
 * que elas já diziam.
 */
const InspectionReadingContext = createContext<InspectionReading | null>(null);
export const InspectionReadingProvider = InspectionReadingContext.Provider;

/**
 * O que dizer no lugar da vistoria que não veio. "Ainda não registrada" só vale quando a leitura deu certo e voltou vazia.
 */
export function InspectionAbsence({ children }: { readonly children: ReactNode }) {
  const reading = useContext(InspectionReadingContext);
  if (reading?.state === "failed") return <InspectionUnreadable reading={reading} />;
  if (reading?.state === "reading") return <p role="status" style={{ margin: 0 }}>Lendo a vistoria…</p>;
  return <>{children}</>;
}

type OwnReading = Pick<InspectionReading, "state" | "view" | "message" | "refused">;
const READING: OwnReading = { state: "reading", view: null, message: null, refused: false };

/**
 * O dossiê entrega `null` tanto para "não existe" quanto para "a leitura falhou ou foi recusada". Antes de a tela afirmar
 * que não há vistoria (ou foto), esta leitura própria confirma: só o "não encontrado" do servidor vira vazio.
 *
 * Tudo aqui tem dono: ao trocar de veículo sem desmontar a tela, nem a vistoria que o dossiê ainda guarda do anterior nem a
 * resposta da leitura própria anterior valem para o novo. Quem mostra vistoria usa o `view` daqui, nunca o do dossiê.
 */
export function useInspectionReading(context: ProcessesApiContext, processId: string | undefined, view: InspectionView, enabled: boolean): InspectionReading {
  const mine = view && (!view.inspection.processId || view.inspection.processId === processId) ? view : null;
  const [own, setOwn] = useState<{ readonly processId: string | undefined; readonly reading: OwnReading }>({ processId: undefined, reading: READING });
  const [attempt, setAttempt] = useState(0);
  const needed = mine === null && enabled && Boolean(processId);
  useEffect(() => {
    if (!needed || !processId) return undefined;
    let active = true;
    const settle = (reading: OwnReading) => {
      if (active) setOwn({ processId, reading });
    };
    settle(READING);
    getInspection(context, processId)
      .then((read) => settle({ state: "read", view: read, message: null, refused: false }))
      .catch((error: unknown) => settle({ state: "failed", view: null, message: receptionReadErrorMessage(errorStatus(error)), refused: [401, 403].includes(errorStatus(error) ?? 0) }));
    return () => {
      active = false;
    };
  }, [attempt, context, needed, processId]);
  const retry = useCallback(() => setAttempt((count) => count + 1), []);
  if (mine) return { state: "read", view: mine, message: null, refused: false, retry };
  return { ...(own.processId === processId ? own.reading : READING), retry };
}

/** O motivo de a vistoria não aparecer, no lugar de "ainda indisponível". */
export function InspectionUnreadable({ reading }: { readonly reading: InspectionReading }) {
  return (
    <div role="alert">
      <Alert title={reading.refused ? "Sem acesso à vistoria" : "A vistoria não pôde ser lida"} tone="warning">
        {reading.message}{" "}
        {reading.refused ? null : (
          <span className="dossie-print__hide">
            <Button type="button" size="sm" variant="secondary" onClick={reading.retry}>
              Tentar de novo
            </Button>
          </span>
        )}
      </Alert>
    </div>
  );
}

const DOCUMENT_LABELS: Readonly<Record<ReceptionDocumentType, string>> = { crlv: "CRLV", trv: "Guia de recolhimento (TRV)" };

type DocumentsLoad =
  | { readonly status: "loading" | "forbidden" | "error" }
  | { readonly status: "ready"; readonly data: ReceptionDocuments | null };

/**
 * FP-6 — "Documentos de entrada". Faltar documento avisa e NÃO trava o recebimento (o que falta se completa no cadastro).
 */
function EntryDocuments({ processId, context, canConfirm, onConfirmed }: {
  readonly processId: string;
  readonly context: ProcessesApiContext;
  readonly canConfirm: boolean;
  readonly onConfirmed?: () => void;
}) {
  const [load, setLoad] = useState<DocumentsLoad>({ status: "loading" });
  const [paper, setPaper] = useState<readonly ReceptionDocumentType[]>([]);
  const [attempt, setAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ readonly title: string; readonly text: string } | null>(null);

  useEffect(() => {
    let active = true;
    setLoad({ status: "loading" });
    getReceptionDocuments(context, processId)
      .then((data) => {
        if (!active) return;
        setPaper(data?.paper ?? []);
        setLoad({ status: "ready", data });
      })
      .catch((error: unknown) => {
        if (active) setLoad({ status: errorStatus(error) === 403 ? "forbidden" : "error" });
      });
    return () => {
      active = false;
    };
  }, [attempt, context, processId]);

  const reload = () => setAttempt((count) => count + 1);
  const data = load.status === "ready" ? load.data : null;

  const confirm = async (version: number) => {
    if (saving) return;
    setSaving(true);
    setNotice(null);
    try {
      const data = await confirmReceptionDocuments(context, processId, { version, paper });
      setLoad({ status: "ready", data });
      onConfirmed?.();
    } catch (error) {
      const reason = errorReason(error);
      if (reason === "reception_documents_changed") {
        setNotice({ title: "Dados atualizados", text: "A conferência mudou enquanto você conferia. Relemos os documentos; confira e confirme de novo." });
        reload();
      } else if (reason === "reception_required") {
        setNotice({ title: "Conferência não registrada", text: "O veículo não está mais em recepção. Atualize a página." });
      } else if (errorStatus(error) === 403) {
        setNotice({ title: STATE_PANEL_LABELS.forbidden, text: "O seu perfil não pode confirmar a conferência." });
      } else {
        setNotice({ title: "Conferência não registrada", text: "Não foi possível confirmar a conferência. Sua marcação continua aqui; tente de novo." });
      }
    } finally {
      setSaving(false);
    }
  };

  const missing = data?.missingCount ?? 0;
  return (
    <section className="recepcao__docs" aria-label="Documentos de entrada">
      <header>
        <h3>Documentos de entrada</h3>
        {data && data.items.length > 0 ? (
          <Chip tone={missing === 0 ? "success" : "warning"}>{missing === 0 ? "Documentos completos" : missing === 1 ? "Falta 1 documento" : `Faltam ${missing} documentos`}</Chip>
        ) : null}
      </header>
      {notice ? (
        <div role="alert">
          <Alert title={notice.title} tone="warning">
            {notice.text}
          </Alert>
        </div>
      ) : null}
      {load.status === "loading" ? (
        <div role="status" aria-label="Carregando os documentos de entrada">
          <Skeleton lines={2} />
        </div>
      ) : null}
      {load.status === "forbidden" ? (
        <StatePanel embedded tone="forbidden" title="Acesso não permitido" detail="O seu perfil não pode ver os documentos deste veículo." />
      ) : null}
      {load.status === "error" ? (
        <div role="alert">
          <Alert title="Não foi possível ler os documentos" tone="danger">
            <span>A conferência não chegou. </span>
            <Button type="button" size="sm" variant="secondary" onClick={reload}>
              Ler os documentos de novo
            </Button>
          </Alert>
        </div>
      ) : null}
      {load.status === "ready" && (!data || data.items.length === 0) ? (
        <StatePanel tone="empty" title="Nenhum documento a conferir" detail="Não há documentos de entrada para este veículo neste ambiente." />
      ) : null}
      {data && data.items.length > 0 ? (
        <>
          <ul>
            {data.items.map((item) => (
              <li key={item.type}>
                <strong>{DOCUMENT_LABELS[item.type]}</strong>
                <Chip tone={item.present ? "success" : "warning"}>{item.present ? "Presente" : "Faltando"}</Chip>
                {item.present && !data.paper.includes(item.type) ? <span>Anexado</span> : null}
                {canConfirm ? (
                  <label>
                    <input
                      type="checkbox"
                      checked={paper.includes(item.type)}
                      disabled={saving}
                      aria-label={`${DOCUMENT_LABELS[item.type]}: veio em papel`}
                      onChange={(event) => {
                        const marked = event.target.checked;
                        setPaper((current) => (marked ? [...current, item.type] : current.filter((type) => type !== item.type)));
                      }}
                    />
                    Veio em papel
                  </label>
                ) : null}
              </li>
            ))}
          </ul>
          {missing > 0 ? (
            <p>{canConfirm ? "Você pode receber o veículo mesmo assim; o documento que falta se completa no cadastro." : "O documento que falta pode ser completado no cadastro."}</p>
          ) : null}
          <div className="recepcao__docs-acao">
            <p>
              {data.checkedAt ? `Conferido em ${formatDateTime(data.checkedAt)}${data.checkedBy ? ` por ${data.checkedBy}` : ""}.` : "Ainda não conferido."}
            </p>
            {canConfirm ? (
              <Button type="button" variant="secondary" disabled={saving} aria-busy={saving} onClick={() => void confirm(data.version)}>
                {saving ? "Confirmando…" : "Confirmar conferência"}
              </Button>
            ) : null}
          </div>
        </>
      ) : null}
    </section>
  );
}

/** O resumo no topo da seção de vistoria. Existe em remoção (só a orientação) e em recepção; depois da ativação, some. */
export function RecepcaoPanel({
  processId,
  context,
  status,
  reading,
  canInspect,
  canTransition,
  canReceive,
  canConfirmDocuments = false,
  canRegisterPending = false,
  canReceiveVehicle = false,
  onReceiptChanged,
  onReceived,
  onOpen,
}: {
  readonly processId: string;
  readonly context: ProcessesApiContext;
  readonly status: ImpoundStatus;
  readonly reading: InspectionReading;
  readonly canInspect: boolean;
  readonly canTransition: boolean;
  readonly canReceive: boolean;
  readonly canConfirmDocuments?: boolean;
  /** FP-7: resposta do servidor para quem está lendo. */
  readonly canRegisterPending?: boolean;
  readonly canReceiveVehicle?: boolean;
  readonly onReceiptChanged?: () => void;
  readonly onReceived?: () => void;
  readonly onOpen: (target: ReceptionTarget) => void;
}) {
  const receiving = useRef(false);
  const [receiptSaving, setReceiptSaving] = useState(false);
  const [receiptDone, setReceiptDone] = useState(false);
  const [receiptError, setReceiptError] = useState<string | null>(null);
  if (status === "IN_REMOVAL") {
    return (
      <Card title="Recepção do veículo">
        <p style={{ margin: 0 }}>Registre a chegada do veículo para começar a vistoria.</p>
      </Card>
    );
  }
  if (status !== "RECEPTION") return null;

  const current = reading.view;
  const documents = (
    <>
      <EntryDocuments key={processId} processId={processId} context={context} canConfirm={canReceive && canConfirmDocuments} onConfirmed={onReceiptChanged} />
      {canReceive && canRegisterPending ? <RegistrarPendencia key={`pendencia-${processId}`} processId={processId} context={context} /> : null}
    </>
  );
  if (reading.state !== "read") {
    return (
      <Card title="Recepção do veículo">
        {reading.state === "failed" ? <InspectionUnreadable reading={reading} /> : <Skeleton lines={3} />}
        {documents}
      </Card>
    );
  }

  const values = current ? receptionValuesOf(current.inspection) : emptyReceptionValues();
  const missingFields = RECEPTION_STATE_FIELDS.filter((field) => !values[field.key].trim());
  const photos = current ? buildRequiredEntryProgress(current) : null;
  const noRequiredPhotos = current?.requiredSets.length === 0;
  const photosDone = photos !== null && photos.done === photos.required;
  const completed = Boolean(current?.inspection.completedAt);
  const ready = completed && (current?.complete ?? false);
  const canConfirmReceipt = ready && canTransition && canReceive && canReceiveVehicle;
  const receive = async () => {
    if (!canConfirmReceipt || receiving.current) return;
    receiving.current = true;
    setReceiptSaving(true);
    setReceiptError(null);
    try {
      await transitionProcess(context, processId, "ACTIVE_CUSTODY");
      setReceiptDone(true);
      onReceived?.();
    } catch (error) {
      receiving.current = false;
      setReceiptError(error instanceof TransitionError ? error.message : "Não foi possível receber o veículo. Confira a conexão e tente de novo.");
    } finally {
      setReceiptSaving(false);
      onReceiptChanged?.();
    }
  };
  const open = (target: ReceptionTarget) => (canInspect ? () => onOpen(target) : undefined);
  const situation = ready ? "Vistoria concluída" : completed ? (noRequiredPhotos ? "Dados pendentes" : "Falta foto") : current ? "Vistoria em andamento" : "Vistoria não iniciada";
  const requiredWork = noRequiredPhotos ? "os dados" : "os dados e as fotos";

  return (
    <Card title="Recepção do veículo" action={<Chip tone={ready ? "success" : "warning"}>{situation}</Chip>}>
      <div className="recepcao__resumo">
        <KpiStatCard
          icon={ClipboardCheck}
          {...ICON}
          value={`${RECEPTION_STATE_FIELDS.length - missingFields.length} de ${RECEPTION_STATE_FIELDS.length}`}
          label="Dados do veículo"
          hint={missingFields.length > 0 ? `Falta: ${missingFields.map((field) => field.label).join(", ")}` : "Tudo preenchido"}
          tag={missingFields.length > 0 ? TAG_MISSING : TAG_DONE}
          onClick={open("dados")}
          ariaLabel="Abrir os dados do veículo na vistoria"
        />
        <KpiStatCard
          icon={Camera}
          {...ICON}
          value={photos && !noRequiredPhotos ? `${photos.done} de ${photos.required}` : "—"}
          label={noRequiredPhotos ? "Nenhuma foto obrigatória" : "Fotos obrigatórias"}
          hint={noRequiredPhotos ? undefined : photos ? (photosDone ? "Todas enviadas" : `Próxima: ${photos.missingLabels[0] ?? "foto obrigatória"}`) : "Aparecem ao começar a vistoria"}
          tag={noRequiredPhotos ? undefined : photosDone ? TAG_DONE : TAG_MISSING}
          onClick={open("fotos")}
          ariaLabel="Abrir as fotos obrigatórias na vistoria"
        />
        <KpiStatCard
          icon={ShieldCheck}
          {...ICON}
          value={completed ? "Concluída" : "Pendente"}
          label="Conclusão"
          hint={completed ? `Em ${formatDateTime(current?.inspection.completedAt)}` : "Libera a ativação da custódia"}
          tag={ready ? TAG_DONE : TAG_MISSING}
          onClick={open("conclusao")}
          ariaLabel="Abrir a conclusão da vistoria"
        />
      </div>
      <div className="recepcao__resumo-acao">
        <p>
          {ready
            ? canConfirmReceipt ? "Vistoria e conferência registradas." : "A vistoria está pronta. Confira os documentos de entrada para receber o veículo."
            : completed
              ? (noRequiredPhotos
                  ? "Confira os dados da vistoria antes de ativar a custódia."
                  : "Uma foto obrigatória está faltando: envie outra no lugar dela para liberar a custódia.")
              : canInspect
                ? `Complete ${requiredWork} para liberar a custódia do veículo.`
                : `Seu perfil só consulta a vistoria. Quem faz a vistoria no pátio completa ${requiredWork}.`}
        </p>
        <EntryInspectionPrintAction processId={processId} context={context} completed={completed} />
        {canInspect ? (
          <Button type="button" variant={completed ? "secondary" : "primary"} onClick={() => onOpen(completed ? "conclusao" : "dados")}>
            {completed ? "Ver vistoria" : current ? "Continuar vistoria" : "Preencher vistoria"}
          </Button>
        ) : null}
      </div>
      {documents}
      {receiptError ? <div role="alert"><Alert title="Recebimento não confirmado" tone="danger">{receiptError}</Alert></div> : null}
      {receiptDone ? <p role="status">Veículo recebido.</p> : null}
      {canConfirmReceipt && !receiptDone ? (
        <div className="recepcao__resumo-acao" style={{ justifyContent: "flex-end", marginTop: "var(--space-12)" }}>
          <Button type="button" onClick={() => void receive()} disabled={receiptSaving} aria-busy={receiptSaving}>
            {receiptSaving ? "Recebendo…" : "Receber veículo"}
          </Button>
        </div>
      ) : null}
    </Card>
  );
}

type SaveState =
  | { readonly kind: "idle" }
  | { readonly kind: "saving" }
  | { readonly kind: "saved"; readonly at: Date }
  | { readonly kind: "error"; readonly message: string };

type PhotoState = { readonly file: File; readonly actionId: string; readonly sending: boolean; readonly error: string | null };
type Busy = "concluir" | "ativar" | "fechar" | null;

type RecepcaoDialogProps = {
  readonly processId: string;
  readonly vehicleLabel: string;
  readonly vehicleDetail?: string;
  readonly status: ImpoundStatus;
  readonly context: ProcessesApiContext;
  readonly canTransition: boolean;
  readonly initialTarget?: ReceptionTarget;
  readonly onClose: () => void;
  readonly onReceived?: () => void;
  /** A vistoria ou a custódia mudou no servidor: o dossiê relê. */
  readonly onChanged: () => void;
};

/** Uma janela por veículo: mudou o processo, nasce outra. Rascunho, foto que falhou e resposta atrasada ficam na anterior. */
export function RecepcaoDialog(props: RecepcaoDialogProps) {
  return <ReceptionWindow key={props.processId} {...props} />;
}

function ReceptionWindow({
  processId,
  vehicleLabel,
  vehicleDetail,
  status,
  context,
  canTransition,
  initialTarget = "dados",
  onClose,
  onReceived,
  onChanged,
}: RecepcaoDialogProps) {
  const [phase, setPhase] = useState<{ readonly kind: "loading" | "ready" } | { readonly kind: "error"; readonly message: string }>({ kind: "loading" });
  const [view, setViewState] = useState<LoadedView | null>(null);
  const [values, setValuesState] = useState<ReceptionValues>(emptyReceptionValues);
  const [conflicts, setConflictsState] = useState<ReceptionConflicts>({});
  const [save, setSave] = useState<SaveState>({ kind: "idle" });
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<ReceptionField, string>>>({});
  const [photos, setPhotosState] = useState<Readonly<Record<string, PhotoState>>>({});
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notStored, setNotStored] = useState<readonly string[]>([]);
  const [busy, setBusyState] = useState<Busy>(null);
  const [askClose, setAskClose] = useState(false);
  const [app, setApp] = useState<AppAnswers>({ state: "reading" });
  const [appAttempt, setAppAttempt] = useState(0);
  const [confirming, setConfirming] = useState<ReceptionField | null>(null);

  // O salvamento é uma fila que atravessa vários renders: ela lê e escreve sempre o valor corrente, nunca o do render.
  const viewRef = useRef<LoadedView | null>(null);
  const valuesRef = useRef(values);
  const savedRef = useRef(values);
  const revisionRef = useRef<string | undefined>(undefined);
  const conflictsRef = useRef<ReceptionConflicts>({});
  const photosRef = useRef(photos);
  const uploadsRef = useRef(0);
  const busyRef = useRef(false);
  const changedRef = useRef(false);
  const focusedRef = useRef(false);
  const queueRef = useRef<Promise<unknown>>(Promise.resolve());
  const contextRef = useRef(context);
  contextRef.current = context;

  const setView = (next: LoadedView) => {
    viewRef.current = next;
    setViewState(next);
  };
  const setValues = (next: ReceptionValues) => {
    valuesRef.current = next;
    setValuesState(next);
  };
  const setConflicts = (next: ReceptionConflicts) => {
    conflictsRef.current = next;
    setConflictsState(next);
  };
  const setPhoto = (code: string, next: PhotoState | null) => {
    const all = { ...photosRef.current };
    if (next) all[code] = next;
    else delete all[code];
    photosRef.current = all;
    setPhotosState(all);
  };
  const setBusy = (next: Busy) => {
    busyRef.current = next !== null;
    setBusyState(next);
  };
  const reread = () => getInspection(contextRef.current, processId).catch(() => null);

  /** Vistoria concluída (agora ou por outra pessoa): o formulário vira consulta e o que não foi gravado fica listado. */
  const adoptCompleted = (fresh: LoadedView) => {
    const typed = valuesRef.current;
    const pending = dirtyFields(savedRef.current, typed);
    if (pending.length > 0) {
      setNotStored(RECEPTION_FIELDS.filter((field) => pending.includes(field.key)).map((field) => `${field.label}: ${typed[field.key].trim() || "(vazio)"}`));
    }
    savedRef.current = receptionValuesOf(fresh.inspection);
    revisionRef.current = fresh.draftRevision;
    setValues(savedRef.current);
    setConflicts({});
    setFieldErrors({});
    setView(fresh);
  };

  /** Traz o que o servidor tem agora para baixo do que a pessoa digitou. Devolve os campos em disputa. */
  const adoptServerDraft = (fresh: LoadedView): ReceptionConflicts => {
    const server = receptionValuesOf(fresh.inspection);
    const merged = mergeServerValues({ base: savedRef.current, server, typed: valuesRef.current });
    savedRef.current = server;
    revisionRef.current = fresh.draftRevision;
    setValues(merged.values);
    setView(fresh);
    return merged.conflicts;
  };

  const load = useCallback(async () => {
    setPhase({ kind: "loading" });
    let writing = false;
    try {
      // `getInspection` só volta vazio quando o servidor diz que a vistoria não existe; qualquer falha cai no catch, e
      // então NADA é criado nem regravado.
      let fresh = await getInspection(contextRef.current, processId);
      if (!fresh) {
        try {
          writing = true;
          await saveInspection(contextRef.current, processId, { inspected_at: new Date().toISOString() }, NEW_DRAFT_REVISION);
          changedRef.current = true;
        } catch (error) {
          if (errorReason(error) !== "entry_draft_conflict") throw error;
        }
        writing = false;
        fresh = await getInspection(contextRef.current, processId);
      }
      if (!fresh) throw new ApiError(404, "Processo não encontrado.");
      savedRef.current = receptionValuesOf(fresh.inspection);
      valuesRef.current = savedRef.current;
      revisionRef.current = fresh.draftRevision;
      viewRef.current = fresh;
      setValuesState(savedRef.current);
      setViewState(fresh);
      setPhase({ kind: "ready" });
    } catch (error) {
      const known = errorStatus(error);
      const answered = known === 401 || known === 403 || known === 404;
      setPhase({ kind: "error", message: known === 404 || (writing && answered) ? receptionErrorMessage(known, errorReason(error)) : receptionReadErrorMessage(known, true) });
    }
  }, [processId]);

  useEffect(() => {
    void load();
  }, [load]);

  const persist = async (): Promise<boolean> => {
    if (Object.keys(conflictsRef.current).length > 0) return false;
    let mergedOther = false;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const patch = draftPatch(savedRef.current, valuesRef.current, new Date(), canAssessReception(contextRef.current));
      if (Object.keys(patch).length === 0) {
        const clean = dirtyFields(savedRef.current, valuesRef.current).length === 0;
        if (clean) setSave((previous) => (previous.kind === "saving" || previous.kind === "error" ? { kind: "saved", at: new Date() } : previous));
        else setSave({ kind: "error", message: FIX_FIELD_MESSAGE });
        return clean;
      }
      const sent = valuesRef.current;
      setSave({ kind: "saving" });
      try {
        const result = await saveInspection(contextRef.current, processId, patch, revisionRef.current);
        const stored = receptionValuesOf(result.inspection);
        // O valor gravado volta normalizado (hodômetro com uma casa, espaços aparados). Só troca o campo que seguiu neste
        // envio, ou que não tinha mudança, e que a pessoa não alterou enquanto a resposta vinha.
        const next = { ...valuesRef.current };
        for (const { key, bodyKey } of RECEPTION_FIELDS) {
          const settled = bodyKey in patch || sent[key].trim() === savedRef.current[key].trim();
          if (settled && next[key] === sent[key]) next[key] = stored[key];
        }
        savedRef.current = stored;
        revisionRef.current = result.draftRevision;
        changedRef.current = true;
        setValues(next);
        if (viewRef.current) setView({ ...viewRef.current, inspection: result.inspection });
        setSave({ kind: "saved", at: new Date() });
        if (mergedOther) setNotice("Outra pessoa também preencheu esta vistoria. O que ela gravou já aparece aqui.");
      } catch (error) {
        const reason = errorReason(error);
        if (reason !== "entry_draft_conflict" && reason !== "inspection_already_completed") {
          if (reason === "invalid_odometer") setFieldErrors((previous) => ({ ...previous, odometerKm: ODOMETER_MESSAGE }));
          setSave({ kind: "error", message: receptionErrorMessage(errorStatus(error), reason) });
          return false;
        }
        const fresh = await reread();
        if (!fresh) {
          setSave({ kind: "error", message: receptionErrorMessage(undefined, undefined) });
          return false;
        }
        if (fresh.inspection.completedAt) {
          adoptCompleted(fresh);
          setSave({ kind: "error", message: receptionErrorMessage(409, "inspection_already_completed") });
          return false;
        }
        const disputed = adoptServerDraft(fresh);
        if (Object.keys(disputed).length > 0) {
          setConflicts(disputed);
          setSave({ kind: "error", message: receptionErrorMessage(409, "entry_draft_conflict") });
          return false;
        }
        // Nenhum campo em disputa, inclusive quando a resposta anterior se perdeu depois de gravar: a pessoa não entra em
        // conflito consigo mesma. Segue com a revisão nova.
        mergedOther = Object.keys(draftPatch(savedRef.current, valuesRef.current, new Date(), canAssessReception(contextRef.current))).length > 0;
      }
    }
    setSave({ kind: "error", message: receptionErrorMessage(undefined, undefined) });
    return false;
  };

  /** Um salvamento por vez: cada um sai com a revisão devolvida pelo anterior. */
  const flush = (): Promise<boolean> => {
    const next = queueRef.current.then(persist, persist);
    queueRef.current = next;
    return next;
  };

  const editField = (key: ReceptionField, value: string) => {
    setValues({ ...valuesRef.current, [key]: value });
    setFieldErrors((previous) => (previous[key] ? { ...previous, [key]: undefined } : previous));
  };
  const leaveField = (key: ReceptionField) => {
    const touched = dirtyFields(savedRef.current, valuesRef.current).includes(key);
    const error = touched ? receptionFieldError(key, valuesRef.current[key]) : null;
    setFieldErrors((previous) => ({ ...previous, [key]: error ?? undefined }));
    void flush();
  };
  const applyQuickAnswer = (field: ReceptionFieldSpec) => {
    if (!field.quickAnswer) return;
    editField(field.key, field.quickAnswer);
    void flush();
  };
  const saveAgain = () => {
    setConflicts({});
    void flush();
  };
  const adoptStoredValue = (key: ReceptionField) => {
    const stored = conflictsRef.current[key];
    if (stored === undefined) return;
    const rest = { ...conflictsRef.current };
    delete rest[key];
    setValues({ ...valuesRef.current, [key]: stored });
    setConflicts(rest);
    if (Object.keys(rest).length === 0) void flush();
  };

  const sendPhoto = async (code: string, file: File, actionId: string) => {
    uploadsRef.current += 1;
    setPhoto(code, { file, actionId, sending: true, error: null });
    try {
      const photo = await uploadInspectionPhoto(contextRef.current, processId, "ENTRY", code, file, undefined, actionId);
      changedRef.current = true;
      setPhoto(code, null);
      if (photo && viewRef.current) {
        setView({ ...viewRef.current, photos: [...viewRef.current.photos.filter((item) => item.id !== photo.id), photo] });
      }
      // A resposta do envio já traz a foto. A vistoria só é relida quando a fila acaba e não falta foto obrigatória (a
      // situação completa é do servidor), ou quando a resposta não trouxe a foto. Conclusão feita por outra pessoa aparece
      // no próximo salvamento ou ao concluir, que o servidor recusa e a tela relê.
      const current = viewRef.current;
      const queued = Object.values(photosRef.current).some((item) => item.sending);
      if (photo && current && (queued || buildRequiredEntryProgress(current).missingLabels.length > 0)) return;
      const startedBefore = uploadsRef.current;
      const fresh = await reread();
      // Se outra foto saiu durante a releitura, a resposta pode não trazê-la: vale o que está na tela.
      if (!fresh || !viewRef.current || startedBefore !== uploadsRef.current) return;
      if (fresh.inspection.completedAt) adoptCompleted(fresh);
      // O rascunho não muda aqui: se outra pessoa salvou, o próximo salvamento é que confere a revisão.
      else setView({ ...fresh, inspection: viewRef.current.inspection });
    } catch (error) {
      setPhoto(code, { file, actionId, sending: false, error: receptionPhotoErrorMessage(errorStatus(error)) });
    }
  };
  const choosePhoto = (code: string, file: File | undefined) => {
    if (!file) return;
    const actionId = newPhotoActionId();
    if (isAcceptedReceptionPhoto(file)) void sendPhoto(code, file, actionId);
    else setPhoto(code, { file, actionId, sending: false, error: PHOTO_REFUSED_MESSAGE });
  };

  const gaps = view ? receptionGaps(view, values) : [];
  const focusGap = (gap: Pick<ReceptionGap, "kind" | "target">) => {
    document.querySelector<HTMLElement>(`[data-recepcao-alvo="${gap.kind}:${gap.target}"]`)?.focus();
  };

  // Ao abrir, o foco vai ao lugar pedido no resumo: o primeiro dado ou a primeira foto que falta.
  useEffect(() => {
    if (phase.kind !== "ready" || focusedRef.current || !view) return;
    focusedRef.current = true;
    const wanted = receptionGaps(view).find((gap) => initialTarget === "conclusao" || gap.kind === (initialTarget === "fotos" ? "photo" : "field"));
    if (wanted) focusGap(wanted);
  }, [initialTarget, phase.kind, view]);

  const conclude = async () => {
    if (busyRef.current) return;
    setBusy("concluir");
    setActionError(null);
    try {
      if (!(await flush())) return;
      const result = await completeInspection(contextRef.current, processId);
      changedRef.current = true;
      const fresh = await reread();
      const base = viewRef.current;
      if (fresh) adoptCompleted(fresh);
      else if (base) adoptCompleted({ ...base, inspection: result.inspection, complete: receptionGaps(base).length === 0 });
      setNotice(null);
    } catch (error) {
      const reason = errorReason(error);
      const fresh = reason === "reception_inspection_incomplete" ? await reread() : null;
      if (fresh && !fresh.inspection.completedAt) adoptServerDraft(fresh);
      const missing = fresh ? receptionGaps(fresh).map((gap) => gap.label) : [];
      const answered = (errorStatus(error) ?? 500) < 500;
      setActionError(answered ? receptionErrorMessage(errorStatus(error), reason, missing) : "Não foi possível concluir a vistoria. O que você preencheu está salvo. Tente de novo.");
    } finally {
      setBusy(null);
    }
  };

  const activate = async () => {
    if (busyRef.current) return;
    setBusy("ativar");
    setActionError(null);
    try {
      await transitionProcess(contextRef.current, processId, "ACTIVE_CUSTODY");
      onReceived?.();
      onChanged();
      onClose();
    } catch (error) {
      setActionError(error instanceof TransitionError ? error.message : "Não foi possível ativar a custódia. Confira a conexão e tente de novo.");
      const fresh = await reread();
      if (fresh) setView(fresh);
      setBusy(null);
    }
  };

  const readOnly = Boolean(view?.inspection.completedAt);
  const unsaved = phase.kind === "ready" && !readOnly && dirtyFields(savedRef.current, values).length > 0;
  const pendingPhoto = Object.values(photos).some((photo) => photo.sending || (photo.error !== null && photo.error !== PHOTO_REFUSED_MESSAGE));

  const leave = () => {
    if (changedRef.current) onChanged();
    onClose();
  };
  const requestClose = async () => {
    if (busyRef.current) return;
    if (!unsaved && !pendingPhoto) return leave();
    setBusy("fechar");
    const settled = readOnly || (await flush());
    setBusy(null);
    if (settled && !pendingPhoto) leave();
    else setAskClose(true);
  };

  useEffect(() => {
    if (!unsaved && !pendingPhoto) return undefined;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [pendingPhoto, unsaved]);

  // F2 — leitura à parte da vistoria: se falhar ou for recusada, a recepção segue igual. Vistoria concluída não copia nada.
  const wantsApp = phase.kind === "ready" && !readOnly;
  useEffect(() => {
    if (!wantsApp) return undefined;
    let active = true;
    setApp({ state: "reading" });
    getEntrySuggestion(contextRef.current, processId)
      .then((suggestion) => {
        if (active) setApp(suggestion ? { state: "ready", suggestion } : { state: "empty" });
      })
      .catch((error: unknown) => {
        if (active) setApp({ state: [401, 403].includes(errorStatus(error) ?? 0) ? "refused" : "failed" });
      });
    return () => {
      active = false;
    };
  }, [appAttempt, processId, wantsApp]);

  const suggestions = app.state === "ready" ? fieldSuggestions(app.suggestion, values) : {};

  /** Só daqui a resposta do app entra no formulário, e sempre por um clique. */
  const useAppAnswers = (keys: readonly ReceptionField[]) => {
    const next = { ...valuesRef.current };
    const latestSuggestions = app.state === "ready" ? fieldSuggestions(app.suggestion, next) : {};
    for (const key of keys) next[key] = latestSuggestions[key]?.value ?? next[key];
    setValues(next);
    setFieldErrors((previous) => ({ ...previous, ...Object.fromEntries(keys.map((key) => [key, undefined])) }));
    setConfirming(null);
    if (keys.length === 1) focusGap({ kind: "field", target: keys[0]! });
    void flush();
  };

  const canSendPhotos = canUploadInspectionPhotoStage("ENTRY", context.permissions ?? []);
  const rows = view ? buildInspectionPhotoRows(view, "ENTRY", []).rows.filter((row) => row.required) : [];
  const donePhotos = rows.filter((row) => row.photos.length > 0).length;
  const hasConflict = Object.keys(conflicts).length > 0;
  const saveLabel = readOnly ? "" : save.kind === "saving" ? "Salvando…" : unsaved || save.kind === "error" ? "Não salvo" : save.kind === "saved" ? `Salvo às ${clock(save.at)}` : "";

  let body: ReactNode;
  if (phase.kind === "loading") {
    body = <Skeleton lines={8} />;
  } else if (phase.kind === "error" || !view) {
    body = (
      <Alert title="A vistoria não foi aberta" tone="warning">
        {phase.kind === "error" ? phase.message : "Não foi possível abrir a vistoria."}{" "}
        <Button type="button" size="sm" variant="secondary" onClick={() => void load()}>
          Tentar de novo
        </Button>
      </Alert>
    );
  } else {
    body = (
      <div className="recepcao" data-recepcao={readOnly ? "concluida" : "aberta"}>
        <p className="recepcao__veiculo">
          <strong>{vehicleLabel}</strong>
          {vehicleDetail ? <span>{vehicleDetail}</span> : null}
        </p>
        {readOnly ? (
          <Alert title="Vistoria concluída">
            {`Concluída em ${formatDateTime(view.inspection.completedAt)}. `}
            {view.complete
              ? "O recebimento do veículo fica na ficha do processo."
              : "Uma foto obrigatória está faltando: envie outra no lugar dela para poder receber o veículo."}
          </Alert>
        ) : null}
        {notStored.length > 0 ? (
          <div role="alert">
            <Alert title="O que você digitou não foi gravado" tone="warning">
              {`Outra pessoa concluiu esta vistoria antes. Para gravar estes dados, use Corrigir vistoria: ${notStored.join("; ")}.`}
            </Alert>
          </div>
        ) : null}
        {save.kind === "error" ? (
          <div role="alert">
            <Alert title={hasConflict ? "Confira antes de salvar" : "Não salvo"} tone="warning">
              {save.message}
            </Alert>
          </div>
        ) : null}
        {actionError ? (
          <div role="alert">
            <Alert title="A ação não foi concluída" tone="danger">
              {actionError}
            </Alert>
          </div>
        ) : null}
        {notice ? (
          <p role="status" className="pat-banner">
            {notice}
          </p>
        ) : null}

        <div className="recepcao__colunas">
          <div className="recepcao__campos" role="group" aria-label="Dados do veículo">
            {readOnly ? null : (
              <AppAnswersStrip
                app={app}
                empty={emptyFieldsWithSuggestion(values, suggestions)}
                hasAnswers={Object.keys(suggestions).length > 0}
                disabled={busy === "concluir"}
                onUseAll={useAppAnswers}
                onRetry={() => setAppAttempt((count) => count + 1)}
              />
            )}
            {RECEPTION_FIELDS.filter((field) => !field.assessment || canAssessReception(context)).map((field) => (
              <ReceptionFieldRow
                key={field.key}
                field={field}
                value={values[field.key]}
                error={fieldErrors[field.key]}
                stored={conflicts[field.key]}
                disabled={readOnly || busy === "concluir"}
                onChange={(value) => editField(field.key, value)}
                onLeave={() => leaveField(field.key)}
                onQuickAnswer={() => applyQuickAnswer(field)}
                onUseStored={() => adoptStoredValue(field.key)}
                app={readOnly ? undefined : suggestions[field.key]}
                confirming={confirming === field.key}
                onUseApp={() => (values[field.key].trim() ? setConfirming(field.key) : useAppAnswers([field.key]))}
                onConfirmApp={() => useAppAnswers([field.key])}
                onKeep={() => {
                  setConfirming(null);
                  focusGap({ kind: "field", target: field.key });
                }}
              />
            ))}
          </div>
          <section className="recepcao__fotos" aria-label="Fotos obrigatórias">
            <header>
              <h3>Fotos obrigatórias</h3>
              {view.requiredSets.length > 0 ? (
                <Chip tone={donePhotos === view.requiredSets.length ? "success" : "danger"}>{`${donePhotos} de ${view.requiredSets.length}`}</Chip>
              ) : null}
            </header>
            {view.requiredSets.length === 0 ? <p>Nenhuma foto obrigatória</p> : (
              <ul>
                {rows.map((row) => (
                  <ReceptionPhotoRow
                    key={row.position.code}
                    position={row.position}
                    done={row.photos.length > 0}
                    state={photos[row.position.code]}
                    canSend={canSendPhotos}
                    onChoose={(file) => choosePhoto(row.position.code, file)}
                    onRetry={(state) => void sendPhoto(row.position.code, state.file, state.actionId)}
                  />
                ))}
              </ul>
            )}
          </section>
        </div>

        <footer className="recepcao__rodape">
          {askClose ? (
            <div className="recepcao__pergunta" role="alertdialog" aria-label="Fechar sem salvar?">
              <p>{pendingPhoto ? "Há foto que ainda não foi enviada. Fechar mesmo assim?" : "Há dados que não foram salvos. Fechar mesmo assim?"}</p>
              <Button type="button" variant="secondary" onClick={() => setAskClose(false)}>
                Continuar aqui
              </Button>
              <Button type="button" variant="danger" onClick={leave}>
                Fechar sem salvar
              </Button>
            </div>
          ) : (
            <>
              <PendingList gaps={gaps} onSelect={focusGap} />
              <span className={`recepcao__gravacao${saveLabel === "Não salvo" ? " is-erro" : ""}`} aria-live="polite">
                {saveLabel}
              </span>
              {!readOnly && save.kind === "error" ? (
                <Button type="button" variant="secondary" onClick={saveAgain}>
                  {hasConflict ? "Salvar de novo" : "Tentar de novo"}
                </Button>
              ) : null}
              {!readOnly ? (
                <Button type="button" onClick={() => void conclude()} aria-busy={busy === "concluir"} disabled={gaps.length > 0}>
                  <CheckCircle2 size={16} aria-hidden /> {busy === "concluir" ? "Concluindo…" : "Concluir vistoria"}
                </Button>
              ) : canTransition && status === "RECEPTION" ? (
                <Button type="button" onClick={() => void activate()} disabled={!view.complete || busy !== null}>
                  {busy === "ativar" ? "Ativando…" : "Ativar custódia"}
                </Button>
              ) : null}
            </>
          )}
        </footer>
      </div>
    );
  }

  return (
    <Modal title="Recepção do veículo" open size="lg" onClose={() => void requestClose()}>
      {body}
    </Modal>
  );
}

type AppAnswers = { readonly state: "reading" | "empty" | "failed" | "refused" } | { readonly state: "ready"; readonly suggestion: EntrySuggestion };

/** F2 — de onde vêm as respostas do app (quem e quando), ou por que não há nenhuma. Nunca bloqueia o formulário. */
function AppAnswersStrip({
  app,
  empty,
  hasAnswers,
  disabled,
  onUseAll,
  onRetry,
}: {
  readonly app: AppAnswers;
  readonly empty: readonly ReceptionField[];
  readonly hasAnswers: boolean;
  readonly disabled: boolean;
  readonly onUseAll: (keys: readonly ReceptionField[]) => void;
  readonly onRetry: () => void;
}) {
  if (app.state !== "ready") {
    return (
      <div className="recepcao__origem" role="status">
        <span>
          {app.state === "reading"
            ? "Procurando a vistoria feita no app…"
            : app.state === "empty"
              ? "Este veículo não tem vistoria concluída no app."
              : app.state === "refused"
                ? "Seu perfil não tem acesso à vistoria feita no app nesta tela."
                : "Não foi possível ler a vistoria feita no app. Você pode preencher normalmente."}
        </span>
        {app.state === "failed" ? (
          <button type="button" className="pat-link" onClick={onRetry}>
            Ler a vistoria do app de novo
          </button>
        ) : null}
      </div>
    );
  }
  const { completedAt, responsibleName } = app.suggestion.origin;
  return (
    <div className="recepcao__origem" role="group" aria-label="Respostas da vistoria do app">
      <span>
        <b>{`Vistoria do app, ${completedAt ? formatDateTime(completedAt) : "data não informada"}, por ${responsibleName ?? "autor não identificado"}.`}</b>{" "}
        {hasAnswers ? "Confira no veículo antes de copiar. Pintura e objetos internos não vêm do app." : "Ela não trouxe resposta para estes campos."}
      </span>
      {empty.length > 0 ? (
        <Button type="button" size="sm" variant="secondary" disabled={disabled} onClick={() => onUseAll(empty)}>
          Usar todas nos campos vazios
        </Button>
      ) : null}
    </div>
  );
}

function ReceptionFieldRow({
  field,
  value,
  error,
  stored,
  disabled,
  onChange,
  onLeave,
  onQuickAnswer,
  onUseStored,
  app,
  confirming,
  onUseApp,
  onConfirmApp,
  onKeep,
}: {
  readonly field: ReceptionFieldSpec;
  readonly value: string;
  readonly error: string | undefined;
  readonly stored: string | undefined;
  readonly disabled: boolean;
  readonly onChange: (value: string) => void;
  readonly onLeave: () => void;
  readonly onQuickAnswer: () => void;
  readonly onUseStored: () => void;
  readonly app: FieldSuggestion | undefined;
  readonly confirming: boolean;
  readonly onUseApp: () => void;
  readonly onConfirmApp: () => void;
  readonly onKeep: () => void;
}) {
  const id = `recepcao-${field.key}`;
  const shared = {
    id,
    className: "ui-input",
    value,
    disabled,
    "data-recepcao-alvo": `field:${field.key}`,
    "aria-invalid": error ? true : undefined,
    "aria-describedby": error ? `${id}-erro` : undefined,
    onBlur: onLeave,
  } as const;
  const options = field.options ?? (field.key === "signatureStatus" ? SIGNATURE_OPTIONS : undefined);
  const storedLabel =
    options
      ? options.find((option) => option.value === stored)?.label ?? stored
      : field.key === "inspectedAt" && stored
        ? formatDateTime(stored)
        : stored;
  return (
    <div className={`recepcao__campo${field.key === "observations" ? " recepcao__campo--largo" : ""}`}>
      <div className="recepcao__rotulo">
        <label htmlFor={id}>{`${field.label}${field.required ? " *" : ""}`}</label>
        {field.quickAnswer && !disabled && value.trim() !== field.quickAnswer ? (
          <button type="button" className="recepcao__pronta" onClick={onQuickAnswer} aria-label={`${field.label}: usar a resposta "${field.quickAnswer}"`}>
            {field.quickAnswer}
          </button>
        ) : null}
      </div>
      {options ? (
        <select {...shared} onChange={(event) => onChange(event.target.value)}>
          {field.assessment ? <option value="">Não informado</option> : null}
          {field.assessment && value && !options.some((option) => option.value === value)
            ? <option value={value}>{`Valor anterior: ${value}`}</option>
            : null}
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      ) : (
        <input
          {...shared}
          type={field.key === "inspectedAt" ? "datetime-local" : "text"}
          inputMode={field.key === "odometerKm" ? "decimal" : field.inputMode}
          placeholder={field.key === "odometerKm" ? "Ex.: 45210,5" : undefined}
          maxLength={field.maxLength}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
      {error ? (
        <p id={`${id}-erro`} className="recepcao__erro" role="alert">
          {error}
        </p>
      ) : null}
      {stored !== undefined ? (
        <div className="recepcao__conflito">
          <span>
            Gravado por outra pessoa: <b>{storedLabel || "(vazio)"}</b>
          </span>
          <button type="button" className="pat-link" onClick={onUseStored}>
            Usar este
          </button>
        </div>
      ) : null}
      {app ? (
        <div className="recepcao__app">
          {confirming && !disabled && value.trim() && !sameAsSuggestion(field.key, value, app.value) ? (
            <div className="recepcao__troca" role="group" aria-label={`Trocar ${field.label}?`}>
              <p>
                <span>No campo</span>
                <b>{value}</b>
              </p>
              <p>
                <span>No app</span>
                <b>{app.value}</b>
              </p>
              <div>
                <Button type="button" size="sm" variant="secondary" autoFocus onClick={onKeep}>
                  Manter o que está
                </Button>
                <Button type="button" size="sm" onClick={onConfirmApp}>
                  Trocar pela do app
                </Button>
              </div>
            </div>
          ) : (
            <>
              <span>
                No app: <b>{app.value}</b>
              </span>
              {app.blocked ? (
                <span>{app.blocked}</span>
              ) : sameAsSuggestion(field.key, value, app.value) ? (
                <span>Já está no campo</span>
              ) : disabled ? null : (
                <button type="button" className="recepcao__pronta" onClick={onUseApp} aria-label={`Usar resposta do app: ${field.label}`}>
                  Usar resposta do app
                </button>
              )}
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}

function ReceptionPhotoRow({
  position,
  done,
  state,
  canSend,
  onChoose,
  onRetry,
}: {
  readonly position: InspectionPhotoPositionDescriptor;
  readonly done: boolean;
  readonly state: PhotoState | undefined;
  readonly canSend: boolean;
  readonly onChoose: (file: File | undefined) => void;
  readonly onRetry: (state: PhotoState) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const sending = state?.sending ?? false;
  const retryable = Boolean(state?.error && state.error !== PHOTO_REFUSED_MESSAGE);
  const action = retryable ? "Tentar de novo" : done ? "Enviar outra" : "Escolher foto";
  return (
    <li className={`recepcao__foto ${done ? "is-done" : "is-missing"}`} tabIndex={-1} data-recepcao-alvo={`photo:${position.code}`}>
      <div>
        <strong>{position.label}</strong>
        <span className="recepcao__foto-estado">
          {done ? <CheckCircle2 size={13} aria-hidden /> : null}
          {sending ? "Enviando…" : done ? "Enviada" : "Obrigatória — falta"}
        </span>
      </div>
      {canSend ? (
        <>
          <input
            ref={inputRef}
            type="file"
            className="recepcao__arquivo"
            accept="image/jpeg,image/png,image/webp"
            capture="environment"
            tabIndex={-1}
            aria-label={`Arquivo da foto: ${position.label}`}
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = ""; // escolher o mesmo arquivo de novo também dispara
              onChoose(file);
            }}
          />
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={sending}
            aria-label={`${action}: ${position.label}`}
            onClick={() => (retryable && state ? onRetry(state) : inputRef.current?.click())}
          >
            {sending ? "Enviando…" : action}
          </Button>
        </>
      ) : null}
      {state?.error ? (
        <p className="recepcao__erro" role="alert">
          {state.error}
        </p>
      ) : null}
      {done ? null : <p>{receptionPhotoHint(position.code, position.howTo)}</p>}
    </li>
  );
}

function PendingList({ gaps, onSelect }: { readonly gaps: readonly ReceptionGap[]; readonly onSelect: (gap: ReceptionGap) => void }) {
  if (gaps.length === 0) return <div className="recepcao__pendencias">Nada falta nesta vistoria.</div>;
  const photos = gaps.filter((gap) => gap.kind === "photo");
  const photoNames = photos.map((gap) => gap.label).join(", ");
  return (
    <div className="recepcao__pendencias" role="group" aria-label="O que falta para concluir">
      <span>Falta:</span>
      {gaps
        .filter((gap) => gap.kind === "field")
        .map((gap) => (
          <button key={gap.target} type="button" className="recepcao__falta" onClick={() => onSelect(gap)}>
            {gap.label}
          </button>
        ))}
      {photos[0] ? (
        <button type="button" className="recepcao__falta" title={photoNames} onClick={() => onSelect(photos[0]!)}>
          {`${photos.length === 1 ? "Foto" : `${photos.length} fotos`}: ${photoNames}`}
        </button>
      ) : null}
    </div>
  );
}

export default RecepcaoPanel;
