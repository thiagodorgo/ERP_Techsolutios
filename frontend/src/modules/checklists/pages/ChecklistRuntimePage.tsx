import { CheckCircle2, RotateCcw } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";

import { StickyActionBar } from "../../../components/erp";
import { PageHeader, StaleDataBanner, StatePanel, StatePanelAction } from "../../../components/patterns";
import { Alert, Button, Checkbox, Select, Skeleton } from "../../../components/ui";
import { useAuth } from "../../../providers/AuthProvider";
import { usePermissions } from "../../../providers/PermissionProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { ApiError, type ApiErrorChecklistAnswer } from "../../../services/api/client";
import { YardExitComparisonPanel } from "../../patios/processes/components/YardExitComparisonPanel";
import { getYardExitComparison, type YardExitComparison } from "../../patios/processes/yard-exit-comparison";
import {
  APP_ONLY_NOTICE,
  allowsCollectionWeb,
  clearCollectionStartAction,
  collectionErrorMessage,
  collectionReason,
  isCollectionTemplateType,
  takeCollectionStartAction,
  type CollectionJustification,
} from "../checklist-collection";
import { describeChecklistRunLock } from "../checklist-run-lock";
import {
  acknowledgeRun,
  addMarker,
  completeChecklistRun,
  createChecklistRun,
  getRunComparison,
  recordCollectionJustification,
  renderChecklist,
  reportDivergence,
  updateChecklistRun,
} from "../checklist-runtime.service";
import {
  calculateChecklistRuntimeProgress,
  toRunAnswers,
  validateChecklistRuntime,
  type ChecklistRuntimeAnswers,
  type ChecklistRuntimeValidationError,
} from "../checklist-runtime.validation";
import { ChecklistAttachmentUploader } from "../components/ChecklistAttachmentUploader";
import { ChecklistRunPrintAction } from "../components/ChecklistRunPrintAction";
import { ChecklistRunSummary } from "../components/ChecklistRunSummary";
import { ChecklistAnswerConflictDialog } from "../components/ChecklistAnswerConflictDialog";
import { CollectionJustificationDialog } from "../components/CollectionJustificationDialog";
import { ChecklistRuntimeRenderer } from "../components/ChecklistRuntimeRenderer";
import { WebCollectionSeal } from "../components/WebCollectionSeal";
import type {
  ChecklistAttachment,
  ChecklistMarker,
  ChecklistRenderSchema,
  ChecklistRun,
  ChecklistRunComparison,
  CreateChecklistMarkerInput,
} from "../types";
import { buildChecklistContext, isChecklistRefusal } from "./ChecklistRunsPage";

const EXIT_PHOTO_LABELS = [
  "Frente", "Traseira", "Lateral esquerda", "Lateral direita", "Teto", "Painel",
  "Compartimento do motor", "Identificação do chassi", "Hodômetro", "Interior", "Avarias",
] as const;

export function ChecklistRuntimePage() {
  const { checklistId, runId, processId } = useParams();
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const key = JSON.stringify([session?.user.id, activeContext?.tenantId, activeContext?.branchId, checklistId, runId, processId]);
  return <ChecklistRuntimeContent key={key} />;
}

function ChecklistRuntimeContent() {
  const navigate = useNavigate();
  // `runId` = abrir uma vistoria que já existe; sem ele, inicia uma nova do checklist escolhido.
  const { checklistId, runId, processId } = useParams();
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const { can, permissions } = usePermissions();
  const canException = allowsCollectionWeb(session?.user.backendRoles, permissions);
  const canCreate = can("checklist_runs:create");
  const canRead = permissions.includes("checklist_runs:read");
  const canUpdate = permissions.includes("checklist_runs:update");
  const canCompleteRun = permissions.includes("checklist_runs:complete");
  const canExecuteYardExit = ["impound:read", "checklist_runs:read", "impound:yard_exit_checklist_execute"]
    .every((permission) => permissions.includes(permission));
  const context = useMemo(() => buildChecklistContext(session?.accessToken, activeContext), [activeContext, session?.accessToken]);
  const [exit, setExit] = useState<YardExitComparison | null>(null);
  const [observation, setObservation] = useState("");
  const [photoComponent, setPhotoComponent] = useState("");
  const [photoPosition, setPhotoPosition] = useState("");
  const [acceptedExit, setAcceptedExit] = useState(false);
  const [refusalReason, setRefusalReason] = useState("");
  const [firstWitness, setFirstWitness] = useState("");
  const [secondWitness, setSecondWitness] = useState("");
  const [acknowledgingExit, setAcknowledgingExit] = useState(false);
  const [schema, setSchema] = useState<ChecklistRenderSchema | null>(null);
  const [run, setRun] = useState<ChecklistRun | null>(null);
  const [answers, setAnswers] = useState<ChecklistRuntimeAnswers>({});
  const [attachments, setAttachments] = useState<ChecklistAttachment[]>([]);
  const [markers, setMarkers] = useState<ChecklistMarker[]>([]);
  const [comparison, setComparison] = useState<ChecklistRunComparison | null>(null);
  const [comparisonLoading, setComparisonLoading] = useState(false);
  const [validationErrors, setValidationErrors] = useState<ChecklistRuntimeValidationError[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [completing, setCompleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [refused, setRefused] = useState(false);
  const [stale, setStale] = useState<"load" | "comparison" | null>(null);
  const [loadedAt, setLoadedAt] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  // Coleta/entrega pela web: "justify" = falta o motivo (nada se escreve antes); "consult" = este perfil só consulta.
  const [gate, setGate] = useState<"justify" | "consult" | null>(null);
  const [justification, setJustification] = useState<CollectionJustification | null>(null);
  const [justifying, setJustifying] = useState(false);
  const collectionStartAction = useRef<string | null>(null);
  const [justifyError, setJustifyError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [answerConflict, setAnswerConflict] = useState<ApiErrorChecklistAnswer | null>(null);
  const mounted = useRef(false);
  const persistedAnswers = useRef<ChecklistRuntimeAnswers>({});
  const answerVersions = useRef<Record<string, string | null>>({});
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  function clearScreen() {
    setExit(null);
    setSchema(null);
    setRun(null);
    persistedAnswers.current = {};
    answerVersions.current = {};
    setAnswerConflict(null);
    setAnswers({});
    setAttachments([]);
    setMarkers([]);
    setComparison(null);
    setValidationErrors([]);
    setStale(null);
    setMessage(null);
    setGate(null);
    setJustification(null);
    setJustifyError(null);
    setNotice(null);
  }

  /** O servidor recusou a leitura: nada do que estava na tela fica. */
  function refuse() {
    clearScreen();
    setError(null);
    setRefused(true);
  }

  useEffect(() => {
    let active = true;

    async function load() {
      if (!context || (!checklistId && !runId)) return;

      setLoading(true);
      setError(null);

      try {
        let rendered: ChecklistRenderSchema;
        let createdRun: ChecklistRun | null = null;
        let nextGate: "justify" | "consult" | null = null;
        let recorded: CollectionJustification | null = null;
        let saved: ChecklistRuntimeAnswers = {};
        let initialComparison: ChecklistRunComparison | null = null;
        let yardExit: YardExitComparison | null = null;
        if (runId) {
          if (!canRead) {
            if (active) refuse();
            return;
          }
          if (processId && !canExecuteYardExit) {
            if (active) refuse();
            return;
          }
          const current = await getRunComparison(context, runId);
          initialComparison = current;
          if (current.run.role === "custody_exit" && !processId) {
            if (active) refuse();
            return;
          }
          const exception = current.run.isCollectionException === true;
          if (processId) {
            if (current.run.role !== "custody_exit" ||
                current.run.relatedEntityType !== "impound_process" || current.run.relatedEntityId !== processId) {
              if (active) refuse();
              return;
            }
            yardExit = await getYardExitComparison(context, processId);
            if (yardExit?.exitRunId !== runId) {
              if (active) refuse();
              return;
            }
          }
          if (!exception && !yardExit && !canCreate) nextGate = "consult";
          if (yardExit && !current.template) {
            if (active) {
              clearScreen();
              setError("O modelo usado nesta vistoria não está disponível.");
            }
            return;
          }
          rendered = current.template?.components?.length ? current.template : await renderChecklist(context, current.run.templateId);
          if (yardExit) rendered = { ...rendered, components: rendered.components.filter(({ type }) => type !== "comparison") };
          createdRun = { ...current.run, attachments: current.attachments, markers: current.markers };
          if (exception) {
            recorded = current.run.collectionJustification ?? null;
            if (!canException) nextGate = "consult";
            else if (!recorded && !current.run.reopenedFromRunId && !describeChecklistRunLock(current.run.status)) nextGate = "justify";
          }
          saved = Object.fromEntries(current.answers.map((answer) => [answer.componentId, answer.value]));
        } else {
          rendered = await renderChecklist(context, checklistId!);
          // Coleta/entrega: nada é criado antes da justificativa, e quem não pode só consulta.
          if (isCollectionTemplateType(rendered.type)) nextGate = canException ? "justify" : "consult";
          else if (!canCreate) {
            if (active) refuse();
            return;
          } else createdRun = await createChecklistRun(context, { checklistId: checklistId!, answers: [] });
        }

        if (!active) return;
        setExit(yardExit);
        setSchema(rendered);
        setComparison(initialComparison);
        setRun(createdRun);
        persistedAnswers.current = saved;
        answerVersions.current = Object.fromEntries((initialComparison?.answers ?? []).map((answer) => [answer.componentId, answer.updatedAt ?? null]));
        setAnswers(saved);
        setAttachments(createdRun?.attachments ?? []);
        setMarkers(createdRun?.markers ?? []);
        setGate(nextGate);
        setJustification(recorded);
        setRefused(false);
        setStale(null);
        setLoadedAt(new Date().toISOString());

        if (createdRun && !runId && hasComparisonComponent(rendered)) {
          void refreshComparison(createdRun.id, () => active);
        }
      } catch (cause) {
        if (!active) return;
        if (isChecklistRefusal(cause) && !collectionReason(cause)) refuse();
        else {
          setError(collectionErrorMessage(cause, runId ? "Não foi possível abrir a vistoria." : "Não foi possível iniciar a execução do checklist."));
          setStale("load");
        }
      } finally {
        if (active) setLoading(false);
      }
    }

    void load();

    return () => {
      active = false;
    };
  }, [checklistId, runId, processId, context, attempt, canException, canCreate, canRead, canExecuteYardExit]);

  if (!context) {
    return <StatePanel tone="error" title="Contexto operacional indisponível" detail="Selecione uma organização antes de executar checklists." />;
  }

  if (!checklistId && !runId) {
    return <StatePanel tone="empty" title="Checklist inválido" detail="Informe um checklist publicado para iniciar execução." />;
  }

  // CHECKLIST P1 PR-03 (D-CHK-P1-RUN-LIFECYCLE) — vistoria concluída/cancelada é somente leitura. A tela
  // precisa dizer o PORQUÊ, não só desabilitar o botão: o backend responde 409 e o técnico ficaria olhando
  // para um formulário mudo. A cópia vive em `checklist-run-lock` (a tela de execuções do PR-05 usa a mesma).
  const lock = describeChecklistRunLock(run?.status);
  const consulting = gate === "consult";
  const specialExecution = Boolean(exit) || (run?.isCollectionException === true && canException);
  const maySave = !consulting && (specialExecution || (canCreate && canUpdate));
  const mayComplete = !consulting && (specialExecution || (canCreate && canCompleteRun));
  const confirmExit = Boolean(exit && run?.status === "pending_acknowledgement");
  const recipientStamp = exit?.recipientPartyId && exit.recipientVersion !== null
    ? { recipientPartyId: exit.recipientPartyId, recipientVersion: exit.recipientVersion }
    : undefined;
  const locked = lock !== null || gate !== null || (Boolean(exit) && !recipientStamp);
  const exitRefused = Object.values(answers).some((value) =>
    typeof value === "object" && value !== null && "role" in value && "status" in value &&
    value.role === "responsible" && value.status === "refused");
  const photoComponents = schema?.components.filter(({ type }) => type === "single_choice" || type === "observation") ?? [];
  const progress = schema && !exit ? calculateChecklistRuntimeProgress(schema, answers, attachments, markers) : null;

  async function handleSave(): Promise<boolean> {
    if (!context || !run || !maySave || saving || answerConflict) return false;

    setSaving(true);
    setError(null);
    setMessage(null);

    try {
      const changed = toRunAnswers(answers)
        .filter(({ componentId, value }) => JSON.stringify(persistedAnswers.current[componentId]) !== JSON.stringify(value))
        .map((answer) => recipientStamp && schema?.components.some(({ id, type, config }) =>
          id === answer.componentId && type === "signature" && config.signatureRole === "responsible")
          ? { ...answer, metadata: recipientStamp }
          : answer);
      if (changed.length === 0) return true;
      const details = await updateChecklistRun(context, run.id, {
        answers: changed.map((answer) => ({ ...answer, expectedVersion: answerVersions.current[answer.componentId] ?? null })),
      });
      if (!mounted.current) return false;
      persistedAnswers.current = {
        ...persistedAnswers.current,
        ...Object.fromEntries(changed.map(({ componentId, value }) => [componentId, value])),
      };
      const savedIds = new Set(changed.map(({ componentId }) => componentId));
      for (const answer of details.answers) {
        if (savedIds.has(answer.componentId)) answerVersions.current[answer.componentId] = answer.updatedAt ?? null;
      }
      setRun((current) => ({ ...current, ...details.run }));
      setAttachments(details.attachments);
      setMarkers(details.markers);
      await refreshComparison(details.run.id);
      setMessage("Rascunho salvo com sucesso.");
      return true;
    } catch (cause) {
      if (mounted.current && cause instanceof ApiError && cause.checklistAnswer) setAnswerConflict(cause.checklistAnswer);
      else handleWriteFailure(cause, "Não foi possível salvar o rascunho.");
      return false;
    } finally {
      setSaving(false);
    }
  }

  function resolveAnswerConflict(keepDraft: boolean) {
    if (!answerConflict) return;
    const { componentId, current } = answerConflict;
    answerVersions.current[componentId] = current?.version ?? null;
    persistedAnswers.current[componentId] = current?.value;
    if (!keepDraft) setAnswers((draft) => ({ ...draft, [componentId]: current?.value }));
    else setMessage("Sua resposta continua no rascunho. Salve para registrar a alteração.");
    setAnswerConflict(null);
  }

  async function handleComplete() {
    if (!context || !run || !schema || !mayComplete) return;

    const validation = validateChecklistRuntime(schema, answers, attachments, markers);
    setValidationErrors(validation);
    if (validation.length > 0) {
      setError(validation[0].message);
      return;
    }

    setCompleting(true);
    setError(null);
    setMessage(null);

    try {
      if (maySave && !(await handleSave())) return;
      if (!mounted.current) return;
      if (processId && exit) {
        const current = await getYardExitComparison(context, processId);
        if (!mounted.current) return;
        if (current?.exitRunId !== run.id) {
          refuse();
          return;
        }
        setExit(current);
        if (current.state === "comparable" && current.differences.length > 0 && !observation.trim()) {
          setError("Explique o que mudou entre a entrada e a saída.");
          return;
        }
      }
      const details = await completeChecklistRun(context, run.id, exit ? { observation: observation.trim() } : undefined);
      if (!mounted.current) return;
      setRun((current) => ({ ...current, ...details.run }));
      setAttachments(details.attachments);
      setMarkers(details.markers);
      await refreshComparison(details.run.id);
      setMessage(exit && details.run.status === "pending_acknowledgement"
        ? "Preenchimento concluído. Registre a ciência de quem retira."
        : "Vistoria concluída com sucesso.");
    } catch (cause) {
      handleWriteFailure(cause, "Não foi possível concluir o checklist.");
    } finally {
      setCompleting(false);
    }
  }

  async function handleAddMarker(input: CreateChecklistMarkerInput) {
    if (!context || !run) return;

    const marker = await addMarker(context, run.id, input).catch((cause: unknown) => rethrowWriteFailure(cause));
    setMarkers((current) => [...current, marker]);
    setValidationErrors((current) => current.filter((item) => item.componentId !== input.componentId));
  }

  function handleRemoveMarker(markerId: string) {
    setMarkers((current) => current.filter((marker) => marker.id !== markerId));
  }

  async function handleReportDivergence(componentId: string, observation: string, attachment: ChecklistAttachment) {
    if (!context || !run) return;

    const details = await reportDivergence(context, run.id, {
      componentId,
      fileUrl: attachment.fileUrl,
      fileName: attachment.fileName,
      mimeType: attachment.mimeType,
      observation,
      metadata: {
        sourceAttachmentId: attachment.id,
      },
    }).catch((cause: unknown) => rethrowWriteFailure(cause));
    setRun(details.run);
    setAttachments(details.attachments);
    setMarkers(details.markers);
    await refreshComparison(details.run.id);
    setMessage("Divergência registrada. A execução ficou pendente de ciência quando exigido pelo backend.");
  }

  async function handleAcknowledgeRun(message: string, observation?: string) {
    if (!context || !run) return;

    const { run: details } = await acknowledgeRun(context, run.id, {
      message,
      observation,
      ...(recipientStamp ? { metadata: {
        ...recipientStamp,
        refused: exitRefused,
        ...(exitRefused ? { refusalReason: refusalReason.trim(), witnesses: [firstWitness.trim(), secondWitness.trim()] } : {}),
      } } : {}),
    }).catch((cause: unknown) => rethrowWriteFailure(cause));
    if (!mounted.current) return;
    setRun((current) => ({ ...current, ...details.run }));
    setAttachments(details.attachments);
    setMarkers(details.markers);
    await refreshComparison(details.run.id);
    setMessage("Ciência registrada com sucesso.");
  }

  /** A recusa do contrato vira frase; faltando a justificativa, o pedido dela abre; já gravada, a tela relê. */
  function handleWriteFailure(cause: unknown, fallback: string) {
    const reason = collectionReason(cause);
    if (!mounted.current) return;
    if (reason === "collection_justification_required" && canException) setGate("justify");
    if (reason === "collection_justification_conflict" || reason === "collection_justification_not_applicable") {
      setNotice(collectionErrorMessage(cause, fallback));
      setAttempt((current) => current + 1);
      return;
    }
    setError(collectionErrorMessage(cause, fallback));
  }

  function rethrowWriteFailure(cause: unknown): never {
    if (collectionReason(cause)) handleWriteFailure(cause, "Não foi possível gravar.");
    throw cause;
  }

  async function handleJustify(reason: string) {
    if (!context) return;

    setJustifying(true);
    setJustifyError(null);

    try {
      if (run) {
        await recordCollectionJustification(context, run.id, reason);
        if (!mounted.current) return;
        setAttempt((current) => current + 1);
      } else {
        if (!checklistId || !session?.user.id || !context.tenantId) return;
        const actionKey = `erp.checklists.collection-start:${JSON.stringify([context.tenantId, context.branchId, session.user.id, checklistId])}`;
        const clientActionId = collectionStartAction.current ??= takeCollectionStartAction(actionKey);
        const created = await createChecklistRun(context, {
          checklistId, answers: [], collectionJustification: reason, clientActionId,
        });
        // Se houve saída antes da resposta, a próxima abertura ainda precisa do mesmo recibo.
        if (!mounted.current) return;
        navigate(`/operations/checklists/vistoria/${encodeURIComponent(created.id)}`, { replace: true });
        clearCollectionStartAction(actionKey);
      }
    } catch (cause) {
      if (!mounted.current) return;
      const conflict = collectionReason(cause);
      if (run && (conflict === "collection_justification_conflict" || conflict === "collection_justification_not_applicable")) {
        handleWriteFailure(cause, "Não foi possível registrar a justificativa.");
      } else setJustifyError(collectionErrorMessage(cause, "Não foi possível registrar a justificativa. Verifique a conexão e tente de novo."));
    } finally {
      setJustifying(false);
    }
  }

  async function refreshComparison(runId: string, isCurrent = () => mounted.current) {
    if (!context || !isCurrent()) return;

    setComparisonLoading(true);
    try {
      const nextComparison = await getRunComparison(context, runId);
      if (isCurrent()) {
        setComparison(nextComparison);
        if (nextComparison.run.collectionJustification) setJustification(nextComparison.run.collectionJustification);
        setStale(null);
        setLoadedAt(new Date().toISOString());
      }
    } catch (cause) {
      if (!isCurrent()) return;
      if (isChecklistRefusal(cause)) refuse();
      // Queda de rede ou erro 5xx: a comparação já lida fica, com o aviso de desatualizada.
      else setStale("comparison");
    } finally {
      if (isCurrent()) setComparisonLoading(false);
    }
  }

  function handleAnswerChange(componentId: string, value: unknown) {
    setAnswers((current) => ({ ...current, [componentId]: value }));
    setValidationErrors((current) => current.filter((item) => item.componentId !== componentId));
  }

  async function submitExitAcknowledgement() {
    setAcknowledgingExit(true);
    setError(null);
    try {
      await handleAcknowledgeRun(exitRefused ? "Recusa de ciência registrada." : "Declaro ciência da vistoria de saída.", observation.trim());
    } catch {
      // A mensagem da recusa vem de handleWriteFailure.
    } finally {
      if (mounted.current) setAcknowledgingExit(false);
    }
  }

  const backPath = processId ? `/patios/processos/${encodeURIComponent(processId)}` : "/operations/checklists";
  const header = (
    <PageHeader
      kicker={processId ? "Pátios" : "Operação"}
      title={exit ? "Vistoria de saída" : schema?.name ?? "Executar checklist"}
      subtitle={exit ? (exit.recipientName ? `Quem retira: ${exit.recipientName}` : "A liberação precisa identificar quem retira.") : "Execução web de checklists publicados da organização."}
      actions={
        <>
          {run && canRead && !processId && run.relatedEntityType !== "impound_process" ? <ChecklistRunPrintAction key={run.id} context={context} runId={run.id} /> : null}
          <Button type="button" variant="secondary" onClick={() => navigate(backPath)}>
            <RotateCcw size={16} />
            Voltar
          </Button>
        </>
      }
    />
  );

  if (refused) {
    return (
      <div className="page-stack">
        {header}
        <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não tem acesso a esta execução de checklist. Peça ao administrador da organização." />
      </div>
    );
  }

  return (
    <div className="ckl-run">
      <div className="ckl-run__body scrl page-stack">
      {header}
      {schema && stale ? (
        <StaleDataBanner
          lastUpdatedAt={loadedAt}
          onRetry={() => (stale === "comparison" && run ? void refreshComparison(run.id) : setAttempt((current) => current + 1))}
        />
      ) : null}

      {loading && !schema ? <Skeleton lines={5} /> : null}
      {error && (schema || !stale) ? (
        <Alert title="Atenção operacional" tone="danger">
          {error}
        </Alert>
      ) : null}
      {message ? (
        <Alert title="Sucesso" tone="info">
          {message}
        </Alert>
      ) : null}
      {notice ? (
        <Alert title="Atenção operacional" tone="warning">
          {notice}
        </Alert>
      ) : null}
      {consulting && schema && run ? (
        <Alert title="Somente consulta" tone="warning">
          {run.isCollectionException ? APP_ONLY_NOTICE : "Você pode consultar as respostas registradas nesta vistoria."}
        </Alert>
      ) : null}
      {run?.phaseUnidentified ? <p className="ckl-muted">Fase não identificada</p> : null}
      {justification ? <WebCollectionSeal justification={justification} /> : null}
      {run?.reopenReason && run.reopenedFromRunId ? (
        <Alert title="Vistoria reaberta para correção" tone="info">
          <span>Motivo da correção: {run.reopenReason}</span>
          <br />
          <Link to={`/operations/checklists/vistoria/${encodeURIComponent(run.reopenedFromRunId)}`}>
            Ver vistoria anterior
          </Link>
        </Alert>
      ) : null}
      {lock ? (
        <Alert title={lock.title} tone="info">
          {lock.notice}
        </Alert>
      ) : null}

      {schema && progress?.requiredTotal === 0 ? (
        <p className="ckl-muted">Esta vistoria não tem campos obrigatórios. {typeHelpText(schema.type)}</p>
      ) : null}
      {schema && progress && progress.requiredTotal > 0 ? (
        <section className="checklist-runtime-progress" aria-label="Progresso de preenchimento">
          <div>
            <strong>{progress.percent}% preenchido</strong>
            <span>
              {progress.requiredCompleted} de {progress.requiredTotal} obrigatórios completos · {typeHelpText(schema.type)}
            </span>
          </div>
          <progress max={100} value={progress.percent} />
          {progress.missingLabels.length > 0 ? (
            <small>Pendentes: {progress.missingLabels.join(", ")}</small>
          ) : (
            <small>Itens obrigatórios básicos prontos para validação final.</small>
          )}
        </section>
      ) : null}

      {!loading && !schema && stale ? (
        <StatePanel
          tone="error"
          title="Não foi possível abrir o checklist"
          detail="Verifique a conexão e tente de novo."
          actions={<StatePanelAction label="Tentar de novo" onClick={() => setAttempt((current) => current + 1)} />}
        />
      ) : null}
      {consulting && schema && !run ? (
        <StatePanel tone="forbidden" title="Somente consulta" detail={APP_ONLY_NOTICE} />
      ) : null}
      {!loading && !schema && !stale ? (
        <StatePanel tone="empty" title="Checklist indisponível" detail="O checklist publicado não retornou itens para execução." />
      ) : null}

      {processId && exit ? (
        <YardExitComparisonPanel key={run?.status} processId={processId} context={context} showAction={false} />
      ) : null}

      {exit && schema && run && !locked && !confirmExit && photoComponents.length > 0 ? (
        <section aria-label="Fotos da vistoria" className="page-stack">
          <Select label="Item da vistoria para anexar foto" value={photoComponent} onChange={(event) => setPhotoComponent(event.target.value)}>
            <option value="">Selecione</option>
            {photoComponents.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
          </Select>
          <Select label="Posição da foto" value={photoPosition} onChange={(event) => setPhotoPosition(event.target.value)}>
            <option value="">Selecione</option>
            {EXIT_PHOTO_LABELS.map((label, index) => (
              <option key={label} value={`PHOTO_${String(index + 1).padStart(2, "0")}`}>{label}</option>
            ))}
          </Select>
          {photoComponent && photoPosition ? <ChecklistAttachmentUploader
            key={`${photoComponent}:${photoPosition}`} context={context} runId={run.id} componentId={photoComponent}
            metadata={{ position: photoPosition }} allowedMimeTypes={["image/jpeg", "image/png", "image/webp"]}
            onUploaded={(attachment) => setAttachments((current) => [...current, attachment])}
          /> : null}
        </section>
      ) : null}

      {exit && run && !locked && (run.status === "in_progress" || confirmExit) ? (
        <section aria-label={confirmExit ? "Ciência de quem retira" : "Observações da saída"} className="page-stack">
          <label className="ui-field">
            <span>Observação sobre a vistoria</span>
            <textarea className="ui-input" value={observation} onChange={(event) => setObservation(event.target.value)} />
          </label>
          {confirmExit ? (
            <>
              {exitRefused ? (
                <>
                  <label className="ui-field"><span>Motivo da recusa</span><input className="ui-input" value={refusalReason} onChange={(event) => setRefusalReason(event.target.value)} /></label>
                  <label className="ui-field"><span>Primeira testemunha</span><input className="ui-input" value={firstWitness} onChange={(event) => setFirstWitness(event.target.value)} /></label>
                  <label className="ui-field"><span>Segunda testemunha</span><input className="ui-input" value={secondWitness} onChange={(event) => setSecondWitness(event.target.value)} /></label>
                </>
              ) : <Checkbox label="Quem retira confirmou a ciência da vistoria" checked={acceptedExit} onChange={(event) => setAcceptedExit(event.currentTarget.checked)} />}
              <Button type="button" onClick={() => void submitExitAcknowledgement()} disabled={acknowledgingExit || (exitRefused
                ? !refusalReason.trim() || !firstWitness.trim() || !secondWitness.trim() || firstWitness.trim() === secondWitness.trim()
                : !acceptedExit)}>
                {acknowledgingExit ? "Registrando…" : "Registrar ciência"}
              </Button>
            </>
          ) : null}
        </section>
      ) : null}

      {schema && run ? (
        <div className="checklist-runtime-layout">
          <ChecklistRuntimeRenderer
            key={`${schema.id}:${schema.version}:${run?.id ?? ""}`}
            context={context}
            schema={schema}
            run={run}
            answers={answers}
            attachments={attachments}
            markers={markers}
            comparison={comparison}
            comparisonLoading={comparisonLoading}
            validationErrors={validationErrors}
            saving={saving}
            recipientName={exit?.recipientName}
            completed={locked || confirmExit}
            readOnly={!maySave || confirmExit}
            viewOnly={!maySave}
            onAnswerChange={handleAnswerChange}
            onSave={handleSave}
            onAttachmentUploaded={(attachment) => {
              setAttachments((current) => [...current, attachment]);
              setValidationErrors((current) => current.filter((item) => item.componentId !== attachment.componentId));
            }}
            onAddMarker={handleAddMarker}
            onRemoveMarker={handleRemoveMarker}
            onReportDivergence={handleReportDivergence}
            onAcknowledgeRun={handleAcknowledgeRun}
          />
          <ChecklistRunSummary
            schema={schema}
            run={run}
            answers={toRunAnswers(answers)}
            attachments={attachments}
            markers={markers}
            comparison={comparison}
            progress={progress}
          />
        </div>
      ) : null}

      </div>

      {schema && run && (maySave || mayComplete) && !confirmExit && (!exit || !locked) ? (
        <StickyActionBar>
          {maySave ? (
            <Button type="button" variant="secondary" onClick={handleSave} disabled={saving || locked}>
              {saving ? "Salvando..." : "Salvar rascunho"}
            </Button>
          ) : null}
          {mayComplete ? (
            <Button type="button" onClick={handleComplete} disabled={completing || locked}>
              <CheckCircle2 size={16} />
              {completing ? "Concluindo..." : exit ? "Concluir vistoria de saída" : "Concluir checklist"}
            </Button>
          ) : null}
        </StickyActionBar>
      ) : null}

      <CollectionJustificationDialog
        open={gate === "justify"}
        saving={justifying}
        error={justifyError}
        onCancel={() => navigate("/operations/checklists")}
        onSubmit={(reason) => void handleJustify(reason)}
      />
      {answerConflict ? (
        <ChecklistAnswerConflictDialog
          componentLabel={schema?.components.find(({ id }) => id === answerConflict.componentId)?.label ?? "Resposta"}
          currentValue={answerConflict.current?.value}
          draftValue={answers[answerConflict.componentId]}
          onClose={() => setAnswerConflict(null)}
          onResolve={resolveAnswerConflict}
        />
      ) : null}
    </div>
  );
}

function hasComparisonComponent(schema: ChecklistRenderSchema): boolean {
  return schema.components.some((component) => component.type === "comparison");
}

function typeHelpText(type: ChecklistRenderSchema["type"]): string {
  if (type === "towing_collection") return "Coleta/reboque: veículo, avarias e fotos.";
  if (type === "towing_delivery") return "Entrega/reboque: comparação, divergência e ciência quando aplicável.";
  if (type === "technical_evidence") return "Evidência técnica: antes/depois, fotos e observações.";
  return "Checklist personalizado, na versão publicada.";
}
