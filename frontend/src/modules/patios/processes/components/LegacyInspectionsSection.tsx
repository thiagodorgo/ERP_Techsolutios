import { StatePanel } from "../../../../components/patterns";
import { useState } from "react";

import { DenseTable, type DenseColumn } from "../../../../components/dense-list";
import { Alert, Button, Card, Chip, Skeleton } from "../../../../components/ui";
import { numberRepeatedLabels, shortPositionLabel } from "../inspection-photos.labels";
import type { LegacyInspection } from "../legacy-inspections.logic";
import { LEGACY_MEDIA_STAGE_LABELS, legacyMediaLabel, type LegacyMediaStage } from "../legacy-media.logic";
import type { ProcessesApiContext } from "../processes.types";
import { useLegacyInspections } from "../useLegacyInspections";
import { useLegacyMedia } from "../useLegacyMedia";
import { LegacyMediaGroups } from "./LegacyMediaSection";

// B-LEG-M02-15 15c-b — "Vistorias antigas" na ficha: uma linha por vistoria; o detalhe abre logo abaixo, com as
// respostas e as fotos da etapa. Só leitura. As fotos só são pedidas quando uma linha abre.

const ORIGIN = "Veio do sistema antigo";
const TITLE = "Vistorias antigas";

const COLUMNS: DenseColumn<LegacyInspection>[] = [
  { key: "date", header: "Data", tabular: true, render: (row) => <strong>{row.dateLabel}</strong> },
  { key: "stage", header: "Etapa", render: (row) => row.stageLabel },
  { key: "type", header: "Tipo", render: (row) => row.typeLabel },
  { key: "status", header: "Situação", render: (row) => row.statusLabel },
];

export function LegacyInspectionsSection({ processId, context }: { readonly processId: string; readonly context: ProcessesApiContext }) {
  const { state, retry } = useLegacyInspections(processId, context);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  if (state.status === "hidden" || (state.status === "ready" && state.inspections.length === 0)) return null;

  return (
    <Card title={TITLE} action={state.status === "ready" ? <Chip tone="info">{ORIGIN}</Chip> : undefined}>
      {state.status === "loading" ? (
        <div role="status" aria-label="Carregando vistorias antigas"><Skeleton lines={3} /></div>
      ) : state.status === "denied" ? (
        <StatePanel tone="forbidden" title="Sem acesso às vistorias antigas" detail="Seu perfil não tem permissão para consultar as vistorias antigas deste processo." />
      ) : state.status === "error" ? (
        <div className="inspection-photos">
          <Alert title="Não foi possível carregar as vistorias antigas" tone="danger">Confira a conexão e tente de novo.</Alert>
          <div className="inspection-photos__actions"><Button type="button" size="sm" variant="secondary" onClick={retry}>Tentar de novo</Button></div>
        </div>
      ) : (
        <div className="vistorias-antigas">
          {state.stale ? <Alert title="Dados desatualizados" tone="warning">A última atualização falhou. As vistorias já lidas continuam visíveis. <Button type="button" size="sm" variant="secondary" onClick={retry}>Tentar de novo</Button></Alert> : null}
          <DenseTable
            columns={COLUMNS}
            rows={state.inspections}
            keyForRow={(row) => row.id}
            sort={null}
            onSort={() => {}}
            onRowClick={(row) => setExpandedId((current) => (current === row.id ? null : row.id))}
            expandedKey={expandedId}
            renderDetail={(row) => <InspectionDetail inspection={row} processId={processId} context={context} />}
            cellTitle={(row, key) => (key === "status" ? row.statusLabel : key === "type" ? row.typeLabel : undefined)}
          />
        </div>
      )}
    </Card>
  );
}

function InspectionDetail({ inspection, processId, context }: { readonly inspection: LegacyInspection; readonly processId: string; readonly context: ProcessesApiContext }) {
  return (
    <div className="pat-ab-detail-content">
      {inspection.answers.length === 0 ? <p className="pat-ab-detail-note">Nenhuma resposta registrada nesta vistoria.</p> : (
        <div className="pat-ab-detail-grid">
          <AnswerField label="Tipo de veículo" value={inspection.typeLabel} />
          <AnswerField label="Situação" value={inspection.statusLabel} />
          {inspection.answers.map((answer, index) => (
            <AnswerField key={index} label={answer.label} value={answer.value} />
          ))}
        </div>
      )}
      {inspection.stage ? <InspectionFiles stage={inspection.stage} processId={processId} context={context} /> : null}
    </div>
  );
}

function AnswerField({ label, value }: { readonly label: string; readonly value: string }) {
  return (
    <div className="pat-ab-detail-field">
      <span className="pat-ab-detail-label">{label}</span>
      <span className="pat-ab-detail-val">{value}</span>
    </div>
  );
}

// Os arquivos do antigo são separados por etapa, não por vistoria: aqui entram os da etapa desta linha.
function InspectionFiles({ stage, processId, context }: { readonly stage: LegacyMediaStage; readonly processId: string; readonly context: ProcessesApiContext }) {
  const { state, retry } = useLegacyMedia(processId, context);
  if (state.status === "hidden") return null;
  if (state.status === "loading") return <div role="status" aria-label="Carregando fotos da vistoria antiga"><Skeleton lines={2} /></div>;
  if (state.status === "denied") return <p className="pat-ab-detail-note">Seu perfil não tem permissão para consultar as fotos desta vistoria.</p>;
  if (state.status === "error") {
    return (
      <div className="inspection-photos">
        <Alert title="Não foi possível carregar as fotos desta vistoria" tone="danger">Confira a conexão e tente de novo.</Alert>
        <div className="inspection-photos__actions"><Button type="button" size="sm" variant="secondary" onClick={retry}>Tentar de novo</Button></div>
      </div>
    );
  }
  const pieces = state.media.pieces.filter((piece) => piece.stage === stage);
  if (pieces.length === 0) return <p className="pat-ab-detail-note">Nenhum arquivo desta etapa no sistema antigo.</p>;
  const labels = new Map<string, string>();
  numberRepeatedLabels(pieces.map((piece) => shortPositionLabel(legacyMediaLabel(piece)))).forEach((label, index) => labels.set(pieces[index]!.id, label));
  return (
    <div className="inspection-photos">
      <p className="pat-ab-detail-note">Arquivos da etapa de {LEGACY_MEDIA_STAGE_LABELS[stage].toLowerCase()} deste veículo.</p>
      <LegacyMediaGroups groups={[{ stage, pieces }]} labels={labels} processId={processId} context={context} />
    </div>
  );
}
