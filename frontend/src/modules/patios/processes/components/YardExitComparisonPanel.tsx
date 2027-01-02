import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";

import { DenseTable } from "../../../../components/dense-list";
import type { DenseColumn } from "../../../../components/dense-list";
import { DetailProp } from "../../../../components/patterns";
import { KpiStatCard } from "../../../../components/patterns/KpiStatCard";
import { StaleDataBanner } from "../../../../components/patterns/StaleDataBanner";
import { StatePanel, StatePanelAction } from "../../../../components/patterns/StatePanel";
import { PhotoStrip, type PhotoStripItem } from "../../../../components/photo-strip";
import { Alert, Button, Card, Skeleton } from "../../../../components/ui";
import { downloadChecklistAttachment } from "../../../checklists/checklist-attachments.service";
import { getRunOverview, type OverviewPhoto } from "../../../checklists/checklist-overview";
import { useEvidenceSources } from "../../../checklists/components/ChecklistEvidencePhotos";
import type { ChecklistApiContext } from "../../../checklists/types";
import { formatDateTime, getChecklistRunStatusLabel, yardExitInspectionAction } from "../processes.adapter";
import { createYardExitChecklistRun } from "../processes.service";
import type { ChecklistRunSummaryItem, ProcessesApiContext } from "../processes.types";
import { useYardExitComparison } from "../useYardExitComparison";
import { COMPARISON_NOTES, PROOF_LABELS, type YardDifference, type YardExitComparison } from "../yard-exit-comparison";

// B-LEG-M02-04 04c — vistoria de saída × entrada: indicadores que filtram, lista de uma linha que abre o detalhe e as
// fotos das duas vistorias numa única faixa deslizante. Esta seção é somente leitura.
// Componente solto: quem monta passa o processo e o contexto. Só aparece para quem tem as duas permissões do servidor.
// Na Ficha, `exitRequired` diz se a liberação pede a vistoria de saída: sem o pedido e sem vistoria, o quadro não existe.

type Side = "entry" | "exit";
type Filter = "all" | "entry-photos" | "exit-photos" | "proof";
type RunPhoto = OverviewPhoto & { readonly runId: string; readonly side: Side };

const SIDE_LABEL: Record<Side, string> = { entry: "Entrada", exit: "Saída" };
const ACKNOWLEDGEMENT_LABEL: Record<YardExitComparison["acknowledgement"], string> = {
  not_required: "Sem diferença a confirmar",
  pending: "Falta confirmar as diferenças",
  acknowledged: "Diferenças confirmadas",
};

const toChecklistContext = (context: ProcessesApiContext): ChecklistApiContext => ({ ...context, tenantId: context.tenantId ?? "", role: context.role ?? "", permissions: context.permissions ?? [] });

const COLUMNS: readonly DenseColumn<YardDifference>[] = [
  { key: "label", header: "Item", render: (row) => row.label },
  { key: "entry", header: "Na entrada", render: (row) => row.entry },
  { key: "exit", header: "Na saída", render: (row) => row.exit },
];

type ComparisonPanelProps = {
  readonly processId: string;
  readonly context: ProcessesApiContext;
  readonly exitRequired?: boolean;
  /** A vistoria de recepção está concluída: sem comparação, o que falta é só a saída. */
  readonly entryCompleted?: boolean;
  readonly showAction?: boolean;
  /** A mesma lista da aba Vistorias: é dela que vêm a situação de cada lado e a substituição de versão. */
  readonly runs?: readonly ChecklistRunSummaryItem[];
};

export function YardExitComparisonPanel({ processId, context, exitRequired, entryCompleted = false, runs, showAction = true }: ComparisonPanelProps) {
  const allowed = ["impound:read", "checklist_runs:read"].every((permission) => context.permissions?.includes(permission));
  const { data, loaded, denied, failed, loadedAt, reload } = useYardExitComparison(context, processId, allowed);
  const action = runs ? yardExitInspectionAction(processId, runs, context.permissions ?? []) : null;
  const canExecute = showAction && allowed && context.permissions?.includes("impound:yard_exit_checklist_execute") === true;
  const canOpen = data?.exitRunId && (!action || (action.kind === "open" && action.runId === data.exitRunId));
  const canStart = data && !data.exitRunId && data.hasRelease && data.recipientPartyId && (!action || action.kind === "start");
  const nothingToCompare = !data || (!data.entryRunId && !data.exitRunId);
  // Quadro que ninguém pediu não pisca na tela: só entra depois de saber que há vistoria (ou se a leitura falhar).
  if (exitRequired === false && !canExecute && (!allowed || (!denied && !failed && (!loaded || nothingToCompare)))) return null;

  return (
    <Card
      title="Vistoria de saída comparada com a entrada"
      action={canExecute && !failed && !denied && data && (canOpen || canStart)
        ? <YardExitAction key={JSON.stringify([context.tenantId, context.branchId, processId])} context={context} processId={processId} runId={data.exitRunId} />
        : undefined}
    >
      {!allowed || denied ? (
        <StatePanel tone="forbidden" embedded title="Acesso não permitido" detail="Seu perfil não pode consultar as vistorias deste processo." />
      ) : !loaded ? (
        <div role="status" aria-label="Carregando a comparação das vistorias"><Skeleton lines={4} /></div>
      ) : failed && !data ? (
        <StatePanel tone="error" embedded title="Não foi possível carregar a comparação" detail="Nada foi alterado." actions={<StatePanelAction label="Tentar novamente" onClick={() => void reload()} />} />
      ) : !data || nothingToCompare ? (
        <StatePanel tone="empty" embedded title={entryCompleted ? "Falta a vistoria de saída" : "Ainda sem vistoria de entrada ou de saída"} detail="As diferenças aparecem quando há registros das duas etapas." />
      ) : (
        <>
          {failed ? <StaleDataBanner lastUpdatedAt={loadedAt} onRetry={() => void reload()} /> : null}
          <Comparison key={`${data.entryRunId}/${data.exitRunId}`} data={data} context={context} runs={runs} />
        </>
      )}
    </Card>
  );
}

function YardExitAction({ context, processId, runId }: {
  readonly context: ProcessesApiContext;
  readonly processId: string;
  readonly runId: string | null;
}) {
  const navigate = useNavigate();
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const opening = useRef(false);
  const active = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  async function open() {
    if (opening.current) return;
    opening.current = true;
    setSaving(true);
    setFailed(false);
    try {
      const id = runId ?? (await createYardExitChecklistRun(context, processId)).runId;
      if (active.current) navigate(`/patios/processos/${encodeURIComponent(processId)}/vistoria-saida/${encodeURIComponent(id)}`);
    } catch {
      if (active.current) setFailed(true);
    } finally {
      opening.current = false;
      if (active.current) setSaving(false);
    }
  }

  return (
    <div>
      <Button type="button" size="sm" onClick={() => void open()} disabled={saving}>
        {saving ? "Abrindo…" : failed ? "Tente novamente" : runId ? "Abrir vistoria de saída" : "Iniciar vistoria de saída"}
      </Button>
      {failed ? <p role="alert">Não foi possível abrir a vistoria de saída.</p> : null}
    </div>
  );
}

function Comparison({ data, context, runs }: { readonly data: YardExitComparison; readonly context: ProcessesApiContext; readonly runs?: readonly ChecklistRunSummaryItem[] }) {
  const entryRun = runs?.find((run) => run.id === data.entryRunId);
  const exitRun = runs?.find((run) => run.id === data.exitRunId);
  const [filter, setFilter] = useState<Filter>("all");
  const [expanded, setExpanded] = useState<string | null>(null);
  const { photos, loading, failed, retry } = useRunPhotos(context, data.entryRunId, data.exitRunId);
  const sources = useEvidenceSources(
    photos.filter((photo) => photo.status === "available"),
    (photo) => downloadChecklistAttachment(toChecklistContext(context), photo.runId, photo.id),
  );

  const toggle = (next: Filter) => setFilter((current) => (current === next ? "all" : next));
  const count = (side: Side) => (loading || failed ? "—" : photos.filter((photo) => photo.side === side && photo.status === "available").length);
  const side: Side | null = filter === "entry-photos" ? "entry" : filter === "exit-photos" ? "exit" : null;
  const shown = side ? photos.filter((photo) => photo.side === side) : photos;
  const items: PhotoStripItem[] = shown.map((photo) => ({
    id: `${photo.runId}/${photo.id}`,
    caption: `${SIDE_LABEL[photo.side]}: ${photo.label}`,
    group: SIDE_LABEL[photo.side],
    src: photo.status === "missing" ? null : sources[photo.id],
    emptyStatus: photo.status === "available" ? "Foto não disponível" : undefined,
  }));
  const comparable = data.state === "comparable";

  return (
    <div className="page-stack comparacao-saida">
      <div className="comparacao-saida__indicadores">
        <div className="pat-kpi-row pat-kpi-row--4 comparacao-saida__grade-indicadores">
          <KpiStatCard value={comparable ? data.differences.length : "—"} label="Itens diferentes" hint={comparable ? "Toque para ver a lista" : "Sem comparação"} onClick={() => { setFilter("all"); setExpanded(data.differences[0]?.key ?? null); }} />
          <KpiStatCard value={count("entry")} label="Fotos da entrada" hint={!entryRun ? (data.entryRunId ? "Vistoria registrada" : "Sem vistoria") : entryRun.supersededByRunId ? "Versão substituída" : getChecklistRunStatusLabel(entryRun.status)} pressed={filter === "entry-photos"} onClick={() => toggle("entry-photos")} />
          <KpiStatCard value={count("exit")} label="Fotos da saída" hint={!exitRun ? (data.exitRunId ? "Vistoria registrada" : "Sem vistoria") : exitRun.supersededByRunId ? "Versão substituída" : getChecklistRunStatusLabel(exitRun.status)} pressed={filter === "exit-photos"} onClick={() => toggle("exit-photos")} />
          <KpiStatCard value={data.proof === "satisfied" ? "Completa" : "Pendente"} label="Prova de retirada" hint={PROOF_LABELS[data.proof]} pressed={filter === "proof"} onClick={() => toggle("proof")} />
        </div>
      </div>

      {side || filter === "proof" ? (
        <div className="pat-filtro-chip-bar">
          <span className="pat-filtro-chip">
            {side ? `Só as fotos da ${SIDE_LABEL[side].toLowerCase()}` : "Prova de retirada aberta"}
            <button type="button" aria-label="Limpar filtro" onClick={() => setFilter("all")}>×</button>
          </span>
        </div>
      ) : null}

      {filter === "proof" ? (
        <div className="pat-ab-detail-content">
          <div className="pat-ab-detail-grid comparacao-saida__propriedades">
              <DetailProp label="Situação">{PROOF_LABELS[data.proof]}</DetailProp>
              <DetailProp label="Quem retira">{data.recipientName ?? (data.hasRelease ? "Ainda não informado" : "Sem liberação aberta")}</DetailProp>
              <DetailProp label="Diferenças">{ACKNOWLEDGEMENT_LABEL[data.acknowledgement]}</DetailProp>
              {data.lastAcknowledgement ? (
                <>
                  <DetailProp label="Última ciência registrada">{formatDateTime(data.lastAcknowledgement.acknowledgedAt)}</DetailProp>
                  {data.lastAcknowledgement.acknowledgedByName ? <DetailProp label="Registrada por">{data.lastAcknowledgement.acknowledgedByName}</DetailProp> : null}
                  {data.lastAcknowledgement.message ? <DetailProp label="Mensagem">{data.lastAcknowledgement.message}</DetailProp> : null}
                  {data.lastAcknowledgement.observation ? <DetailProp label="Observação">{data.lastAcknowledgement.observation}</DetailProp> : null}
                </>
            ) : null}
          </div>
        </div>
      ) : null}

      {!comparable ? (
        <p className="pat-ab-detail-note">{COMPARISON_NOTES[data.state]}</p>
      ) : data.differences.length === 0 ? (
        <p className="pat-ab-detail-note">Nenhum item mudou entre a entrada e a saída.</p>
      ) : (
        <div className="comparacao-saida__tabela">
          <DenseTable
            columns={COLUMNS}
            rows={data.differences}
            keyForRow={(row) => row.key}
            sort={null}
            onSort={() => {}}
            onRowClick={(row) => setExpanded((current) => (current === row.key ? null : row.key))}
            expandedKey={expanded}
            renderDetail={(row) => (
              <div className="pat-ab-detail-content">
                <div className="pat-ab-detail-grid comparacao-saida__propriedades">
                    <DetailProp label="Item">{row.label}</DetailProp>
                    <DetailProp label="Na entrada">{row.entry}</DetailProp>
                    <DetailProp label="Na saída">{row.exit}</DetailProp>
                </div>
              </div>
            )}
            cellTitle={(row, column) => (column === "label" ? row.label : column === "entry" ? row.entry : row.exit)}
          />
        </div>
      )}

      {loading ? (
        <div role="status" aria-label="Carregando as fotos das vistorias"><Skeleton lines={3} /></div>
      ) : failed ? (
        <Alert title="Não foi possível carregar as fotos das vistorias" tone="warning">
          <Button type="button" size="sm" variant="secondary" onClick={retry}>Tentar de novo</Button>
        </Alert>
      ) : items.length === 0 ? (
        <p className="pat-ab-detail-note">{side ? `A vistoria de ${SIDE_LABEL[side].toLowerCase()} não tem fotos.` : "Nenhuma foto nas vistorias."}</p>
      ) : (
        <>
          <PhotoStrip title="Fotos" items={items} label="Fotos da entrada e da saída" />
          {data.proof === "satisfied" && items.some(({ src }) => src === null) ? (
            <p className="pat-ab-detail-note">A prova de retirada está completa. Há imagens indisponíveis na galeria.</p>
          ) : null}
        </>
      )}
    </div>
  );
}

/** As fotos das duas vistorias, pelo mesmo detalhe da aba Vistorias (o servidor decide o alcance). */
function useRunPhotos(context: ProcessesApiContext, entryRunId: string | null, exitRunId: string | null) {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{ readonly photos: readonly RunPhoto[]; readonly loading: boolean; readonly failed: boolean }>({ photos: [], loading: true, failed: false });

  useEffect(() => {
    let active = true;
    const read = async (runId: string | null, side: Side): Promise<RunPhoto[]> =>
      runId ? (await getRunOverview(toChecklistContext(context), runId)).photos.map((photo) => ({ ...photo, runId, side })) : [];
    setState((before) => ({ ...before, loading: true, failed: false }));
    void Promise.all([read(entryRunId, "entry"), read(exitRunId, "exit")]).then(
      ([entry, exit]) => { if (active) setState({ photos: [...entry, ...exit], loading: false, failed: false }); },
      () => { if (active) setState({ photos: [], loading: false, failed: true }); },
    );
    return () => { active = false; };
    // O contexto muda de identidade a cada renderização de quem monta; a leitura vale por vistoria e organização.
  }, [entryRunId, exitRunId, context.tenantId, attempt]);

  return { ...state, retry: () => setAttempt((value) => value + 1) };
}
