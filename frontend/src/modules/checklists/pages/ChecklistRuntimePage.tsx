import { CheckCircle2, RotateCcw } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";

import { StickyActionBar } from "../../../components/erp";
import { PageHeader, StaleDataBanner, StatePanel, StatePanelAction } from "../../../components/patterns";
import { Alert, Button, Card, Skeleton } from "../../../components/ui";
import { useAuth } from "../../../providers/AuthProvider";
import { usePermissions } from "../../../providers/PermissionProvider";
import { getYardChecklistComparison } from "../../patios/processes/processes.service";
import type { YardChecklistComparison } from "../../patios/processes/processes.types";
import { useTenantContext } from "../../../providers/TenantProvider";
import {
  APP_ONLY_NOTICE,
  COLLECTION_EXCEPTION_PERMISSION,
  collectionErrorMessage,
  collectionReason,
  isCollectionTemplateType,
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
import { ChecklistRunSummary } from "../components/ChecklistRunSummary";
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

export function ChecklistRuntimePage() {
  const navigate = useNavigate();
  // `runId` = abrir uma vistoria que já existe; sem ele, inicia uma nova do checklist escolhido.
  const { checklistId, runId } = useParams();
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const { can } = usePermissions();
  const canException = can(COLLECTION_EXCEPTION_PERMISSION);
  const canCreate = can("checklist_runs:create");
  const canUpdate = can("checklist_runs:update");
  const canComplete = can("checklist_runs:complete");
  const canAcknowledge = can("checklist_runs:acknowledge");
  const context = useMemo(() => buildChecklistContext(session?.accessToken, activeContext), [activeContext, session?.accessToken]);
  const [schema, setSchema] = useState<ChecklistRenderSchema | null>(null);
  const [run, setRun] = useState<ChecklistRun | null>(null);
  const savedAnswers = useRef<ChecklistRuntimeAnswers>({});
  const [yardProof, setYardProof] = useState<YardChecklistComparison | null>(null);
  const [exitObservation, setExitObservation] = useState("");
  const [refusalReason, setRefusalReason] = useState("");
  const [firstWitness, setFirstWitness] = useState("");
  const [secondWitness, setSecondWitness] = useState("");
  const [acknowledging, setAcknowledging] = useState(false);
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
  const [justifyError, setJustifyError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // Organização, filial e modelo do que está na tela: trocar qualquer um recomeça, sem resíduo do anterior.
  const scope = `${activeContext?.tenantId ?? ""}|${activeContext?.branchId ?? ""}|${checklistId ?? ""}|${runId ?? ""}`;
  const shownScope = useRef(scope);

  useEffect(() => {
    if (shownScope.current === scope) return;
    shownScope.current = scope;
    clearScreen();
    setRefused(false);
  }, [scope]);

  function clearScreen() {
    setSchema(null);
    setRun(null);
    savedAnswers.current = {};
    setAnswers({});
    setYardProof(null);
    setExitObservation("");
    setRefusalReason("");
    setFirstWitness("");
    setSecondWitness("");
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
        if (runId) {
          const current = await getRunComparison(context, runId);
          const exception = current.run.isCollectionException === true;
          // Fora da coleta/entrega a porta continua a mesma: só quem pode iniciar execução abre.
          if (!exception && !canCreate) {
            if (active) refuse();
            return;
          }
          rendered = current.template?.components?.length ? current.template : await renderChecklist(context, current.run.templateId);
          createdRun = { ...current.run, attachments: current.attachments, markers: current.markers };
          if (exception) {
            recorded = current.run.collectionJustification ?? null;
            if (!canException) nextGate = "consult";
            else if (!recorded && !current.run.reopenedFromRunId && !describeChecklistRunLock(current.run.status)) nextGate = "justify";
          }
          saved = Object.fromEntries(current.answers.map((answer) => [answer.componentId, answer.value]));
          if (current.run.role === "custody_exit" && current.run.relatedEntityId) {
            const proof = await getYardChecklistComparison(context, current.run.relatedEntityId);
            if (active) setYardProof(proof.exitRunId === current.run.id ? proof : null);
          }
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
        setSchema(rendered);
        setRun(createdRun);
        savedAnswers.current = saved;
        setAnswers(saved);
        setAttachments(createdRun?.attachments ?? []);
        setMarkers(createdRun?.markers ?? []);
        setGate(nextGate);
        setJustification(recorded);
        setRefused(false);
        setStale(null);
        setLoadedAt(new Date().toISOString());

        if (createdRun && (hasComparisonComponent(rendered) || recorded)) {
          void refreshComparison(createdRun.id, active);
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
  }, [checklistId, runId, context, attempt, canException, canCreate]);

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
  const yardExit = run?.role === "custody_exit" && run.relatedEntityType === "impound_process";
  const pendingExitAcknowledgement = yardExit && run.status === "pending_acknowledgement";
  const recipientStamp = yardProof?.recipientPartyId && yardProof.recipientVersion !== null
    ? { recipientPartyId: yardProof.recipientPartyId, recipientVersion: yardProof.recipientVersion }
    : undefined;
  const hasRefused = schema?.components.some((component) => {
    const answer = answers[component.id];
    return component.config.signatureRole === "responsible" && answer && typeof answer === "object" &&
      "status" in answer && answer.status === "refused";
  }) === true;
  const observationRequired = yardProof?.state === "comparable" && yardProof.differences.length > 0;
  const changedExitAnswers = yardExit ? Object.entries(answers)
    .filter(([componentId, value]) => !Object.is(savedAnswers.current[componentId], value))
    .map(([componentId, value]) => ({ componentId, value: value ?? null, metadata: {} })) : [];
  const locked = lock !== null || gate !== null || (yardExit && (!canUpdate || !yardProof || pendingExitAcknowledgement));
  const progress = schema && !yardExit
    ? calculateChecklistRuntimeProgress(schema, answers, attachments, markers)
    : null;

  async function handleSave(): Promise<boolean> {
    if (!context || !run || (yardExit && locked)) return false;
    if (yardExit && changedExitAnswers.length === 0) return true;
    const submitted = yardExit ? changedExitAnswers.map((answer) => (
      schema?.components.find((component) => component.id === answer.componentId)?.config.signatureRole === "responsible"
        ? { ...answer, metadata: recipientStamp }
        : answer
    )) : toRunAnswers(answers);

    setSaving(true);
    setError(null);
    setMessage(null);

    try {
      const details = await updateChecklistRun(context, run.id, {
        answers: submitted,
      });
      if (yardExit && shownScope.current !== scope) return false;
      if (yardExit && run.relatedEntityId) {
        savedAnswers.current = { ...answers };
        try {
          const next = await getYardChecklistComparison(context, run.relatedEntityId);
          if (shownScope.current !== scope) return false;
          setYardProof(next.exitRunId === run.id && next.recipientVersion === yardProof?.recipientVersion &&
            next.recipientPartyId === yardProof?.recipientPartyId ? next : null);
        } catch {
          if (shownScope.current !== scope) return false;
          setYardProof(null);
        }
      }
      setRun(yardExit ? { ...run, ...details.run } : details.run);
      setAttachments(details.attachments);
      setMarkers(details.markers);
      if (schema && hasComparisonComponent(schema)) {
        void refreshComparison(details.run.id);
      }
      setMessage("Rascunho salvo com sucesso.");
      return true;
    } catch (cause) {
      handleWriteFailure(cause, "Não foi possível salvar o rascunho.");
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function handleComplete() {
    if (!context || !run || !schema || (yardExit && (!canComplete || !yardProof || pendingExitAcknowledgement))) return;
    if (yardExit && changedExitAnswers.length > 0) {
      setError("Salve as respostas antes de concluir a vistoria.");
      return;
    }

    const validation = validateChecklistRuntime(schema, answers, attachments, markers);
    setValidationErrors(validation);
    if (validation.length > 0) {
      setError(validation[0].message);
      return;
    }

    if (yardExit && observationRequired && !exitObservation.trim()) {
      setError("Explique o que mudou entre a entrada e a saída.");
      return;
    }
    setCompleting(true);
    setError(null);
    setMessage(null);

    try {
      if (!yardExit && !(await handleSave())) return;
      const details = await completeChecklistRun(context, run.id, yardExit ? { observation: exitObservation.trim() || undefined } : undefined);
      if (yardExit && shownScope.current !== scope) return;
      setRun(yardExit ? { ...run, ...details.run } : details.run);
      setAttachments(details.attachments);
      setMarkers(details.markers);
      if (hasComparisonComponent(schema)) {
        void refreshComparison(details.run.id);
      }
      setMessage(yardExit && details.run.status === "pending_acknowledgement"
        ? "Vistoria registrada. Falta a ciência de quem retira."
        : yardExit ? "Vistoria concluída com sucesso." : "Checklist concluído com sucesso.");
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

    if (yardExit && observationRequired && !observation?.trim()) {
      setError("Explique o que mudou entre a entrada e a saída.");
      return;
    }
    const witnesses = [firstWitness.trim(), secondWitness.trim()];
    if (yardExit && (!canAcknowledge || !pendingExitAcknowledgement || !recipientStamp ||
      (hasRefused && (!refusalReason.trim() || witnesses.some((name) => !name) || new Set(witnesses).size !== 2)))) {
      setError("Confira quem retira o veículo, o motivo e as duas testemunhas, quando houver recusa.");
      return;
    }
    const { run: details } = await acknowledgeRun(context, run.id, {
      message,
      observation,
      ...(yardExit ? { metadata: { ...recipientStamp, ...(hasRefused ? { refused: true, refusalReason: refusalReason.trim(), witnesses } : {}) } } : {}),
    }).catch((cause: unknown) => {
      if (yardExit && shownScope.current !== scope) throw cause;
      return rethrowWriteFailure(cause);
    });
    if (yardExit && shownScope.current !== scope) return;
    setRun(yardExit ? { ...run, ...details.run } : details.run);
    setAttachments(details.attachments);
    setMarkers(details.markers);
    await refreshComparison(details.run.id);
    setMessage("Ciência registrada com sucesso.");
  }

  /** A recusa do contrato vira frase; faltando a justificativa, o pedido dela abre; já gravada, a tela relê. */
  function handleWriteFailure(cause: unknown, fallback: string) {
    const reason = collectionReason(cause);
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
        setGate(null);
        setAttempt((current) => current + 1);
      } else {
        const created = await createChecklistRun(context, { checklistId: checklistId!, answers: [], collectionJustification: reason });
        // Passa para o endereço da vistoria criada: recarregar a página não cria outra.
        navigate(`/operations/checklists/vistoria/${encodeURIComponent(created.id)}`, { replace: true });
      }
    } catch (cause) {
      const conflict = collectionReason(cause);
      if (run && (conflict === "collection_justification_conflict" || conflict === "collection_justification_not_applicable")) {
        setGate(null);
        handleWriteFailure(cause, "Não foi possível registrar a justificativa.");
      } else setJustifyError(collectionErrorMessage(cause, "Não foi possível registrar a justificativa. Verifique a conexão e tente de novo."));
    } finally {
      setJustifying(false);
    }
  }

  async function refreshComparison(runId: string, active = true) {
    if (!context) return;

    setComparisonLoading(true);
    try {
      const nextComparison = await getRunComparison(context, runId);
      if (active) {
        setComparison(nextComparison);
        if (nextComparison.run.collectionJustification) setJustification(nextComparison.run.collectionJustification);
        setStale(null);
        setLoadedAt(new Date().toISOString());
      }
    } catch (cause) {
      if (!active) return;
      if (isChecklistRefusal(cause)) refuse();
      // Queda de rede ou erro 5xx: a comparação já lida fica, com o aviso de desatualizada.
      else setStale("comparison");
    } finally {
      if (active) setComparisonLoading(false);
    }
  }

  function handleAnswerChange(componentId: string, value: unknown) {
    setAnswers((current) => ({ ...current, [componentId]: value }));
    setValidationErrors((current) => current.filter((item) => item.componentId !== componentId));
  }

  const header = (
    <PageHeader
      kicker="Operação"
      title={yardExit ? "Vistoria de saída" : schema?.name ?? "Executar checklist"}
      subtitle={yardExit ? "Confira o veículo e registre as condições da retirada." : "Execução web de checklists publicados da organização."}
      actions={
        <Button type="button" variant="secondary" onClick={() => navigate(yardExit && run.relatedEntityId
          ? `/patios/processos/${encodeURIComponent(run.relatedEntityId)}#vistoria-fotos`
          : "/operations/checklists")}>
          <RotateCcw size={16} />
          Voltar
        </Button>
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
          {APP_ONLY_NOTICE}
        </Alert>
      ) : null}
      {justification ? <WebCollectionSeal justification={justification} /> : null}
      {lock ? (
        <Alert title={lock.title} tone="info">
          {lock.notice}
          {run?.reopenReason ? ` Motivo da última reabertura: ${run.reopenReason}` : ""}
        </Alert>
      ) : null}

      {schema && progress ? (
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
            completed={locked}
            readOnly={consulting || (yardExit && locked)}
            hideInlineSave={yardExit}
            onAnswerChange={(componentId, value) => {
              if (!yardExit || shownScope.current === scope) handleAnswerChange(componentId, value);
            }}
            onSave={handleSave}
            onAttachmentUploaded={(attachment) => {
              if (yardExit && shownScope.current !== scope) return;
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

      {yardExit && !yardProof ? (
        <StatePanel tone="error" title="Confirme a vistoria e quem retira o veículo" detail="Atualize a vistoria para consultar a versão vigente."
          actions={<StatePanelAction label="Atualizar vistoria" onClick={() => setAttempt((current) => current + 1)} />} />
      ) : null}
      {yardExit && yardProof && !lock && (pendingExitAcknowledgement ? canAcknowledge : canComplete) ? (
        <Card title={pendingExitAcknowledgement ? "Ciência de quem retira" : "Conclusão da vistoria de saída"}>
          <div className="page-stack">
            {yardProof.recipientName ? <p>Quem retira: {yardProof.recipientName}</p> : null}
            {yardProof.state === "comparable" ? (
              <p>Itens diferentes entre entrada e saída: {yardProof.differences.length}.</p>
            ) : null}
            <label className="ui-field">
              <span>Observação sobre as diferenças</span>
              <textarea className="ui-input" required={observationRequired} value={exitObservation} onChange={(event) => setExitObservation(event.target.value)} />
            </label>
            {pendingExitAcknowledgement && hasRefused ? (
              <>
                <label className="ui-field"><span>Motivo da recusa</span><input className="ui-input" value={refusalReason} onChange={(event) => setRefusalReason(event.target.value)} /></label>
                <label className="ui-field"><span>Primeira testemunha</span><input className="ui-input" value={firstWitness} onChange={(event) => setFirstWitness(event.target.value)} /></label>
                <label className="ui-field"><span>Segunda testemunha</span><input className="ui-input" value={secondWitness} onChange={(event) => setSecondWitness(event.target.value)} /></label>
              </>
            ) : null}
            {pendingExitAcknowledgement && recipientStamp ? (
              <Button type="button" disabled={acknowledging} onClick={async () => {
                setAcknowledging(true);
                setError(null);
                try {
                  await handleAcknowledgeRun("Ciência da vistoria de saída registrada.", exitObservation.trim() || undefined);
                } catch {
                  // A falha de escrita já foi apresentada pelo tratamento do formulário.
                } finally {
                  setAcknowledging(false);
                }
              }}>Registrar ciência</Button>
            ) : null}
          </div>
        </Card>
      ) : null}
      </div>
      {schema && run && !consulting && !pendingExitAcknowledgement ? (
        <StickyActionBar>
          {!yardExit || canUpdate ? <Button type="button" variant="secondary" onClick={handleSave} disabled={saving || locked}>
            {saving ? "Salvando..." : "Salvar rascunho"}
          </Button> : null}
          {!yardExit || canComplete ? <Button type="button" onClick={handleComplete} disabled={completing || Boolean(lock) || (yardExit ? !yardProof : locked)}>
            <CheckCircle2 size={16} />
            {completing ? "Concluindo..." : yardExit ? "Concluir vistoria de saída" : "Concluir checklist"}
          </Button> : null}
        </StickyActionBar>
      ) : null}

      <CollectionJustificationDialog
        open={gate === "justify"}
        saving={justifying}
        error={justifyError}
        onCancel={() => navigate("/operations/checklists")}
        onSubmit={(reason) => void handleJustify(reason)}
      />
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
