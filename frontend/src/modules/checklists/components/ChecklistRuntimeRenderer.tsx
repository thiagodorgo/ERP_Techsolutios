import { Save } from "lucide-react";
import { useMemo } from "react";

import { StatePanel } from "../../../components/patterns";
import { Alert, Button } from "../../../components/ui";
import type {
  ChecklistApiContext,
  ChecklistAttachment,
  ChecklistMarker,
  ChecklistRenderSchema,
  ChecklistRun,
  ChecklistRunComparison,
  CreateChecklistMarkerInput,
} from "../types";
import type { ChecklistRuntimeAnswers, ChecklistRuntimeValidationError } from "../checklist-runtime.validation";
import { ChecklistRuntimeField } from "./ChecklistRuntimeField";

export type { ChecklistRuntimeAnswers } from "../checklist-runtime.validation";

export function ChecklistRuntimeRenderer({
  context,
  schema,
  run,
  answers,
  attachments,
  markers,
  comparison,
  comparisonLoading,
  validationErrors,
  recipientName,
  saving,
  completed,
  readOnly,
  viewOnly,
  onAnswerChange,
  onSave,
  onAttachmentUploaded,
  onAddMarker,
  onRemoveMarker,
  onReportDivergence,
  onAcknowledgeRun,
}: {
  readonly context: ChecklistApiContext;
  readonly schema: ChecklistRenderSchema;
  readonly run: ChecklistRun | null;
  readonly answers: ChecklistRuntimeAnswers;
  readonly attachments: readonly ChecklistAttachment[];
  readonly markers: readonly ChecklistMarker[];
  readonly comparison?: ChecklistRunComparison | null;
  readonly comparisonLoading?: boolean;
  readonly recipientName?: string | null;
  readonly validationErrors?: readonly ChecklistRuntimeValidationError[];
  readonly saving?: boolean;
  readonly completed?: boolean;
  /** Só consulta: sem botão de ação. */
  readonly readOnly?: boolean;
  readonly viewOnly?: boolean;
  readonly onAnswerChange: (componentId: string, value: unknown) => void;
  readonly onSave: () => Promise<unknown>;
  readonly onAttachmentUploaded: (attachment: ChecklistAttachment) => void;
  readonly onAddMarker: (input: CreateChecklistMarkerInput) => Promise<void>;
  readonly onRemoveMarker: (markerId: string) => void;
  readonly onReportDivergence: (componentId: string, observation: string, attachment: ChecklistAttachment) => Promise<void>;
  readonly onAcknowledgeRun: (message: string, observation?: string) => Promise<void>;
}) {
  const orderedComponents = useMemo(
    () => [...schema.components].sort((left, right) => left.orderIndex - right.orderIndex),
    [schema.components],
  );
  const validationErrorByComponent = useMemo(
    () =>
      new Map((validationErrors ?? []).map((validationError) => [validationError.componentId, validationError.message])),
    [validationErrors],
  );

  if (orderedComponents.length === 0) {
    return <StatePanel tone="empty" title="Checklist sem campos" detail="Publique o checklist com campos para poder preenchê-lo." />;
  }

  return (
    <section className="checklist-runtime-renderer">
      <Alert title="Execução do checklist" tone="info">
        {readOnly ? "Somente consulta: os campos abaixo não podem ser alterados." : "Preencha os campos abaixo. Os obrigatórios têm um asterisco (*)."}
      </Alert>
      {orderedComponents.map((component) => (
        <ChecklistRuntimeField
          key={component.id}
          context={context}
          runId={run?.id}
          component={component}
          value={answers[component.id]}
          attachments={attachments.filter((attachment) => attachment.componentId === component.id)}
          allAttachments={attachments}
          markers={markers.filter((marker) => marker.componentId === component.id)}
          runStatus={run?.status}
          recipientName={recipientName}
          comparison={comparison}
          comparisonLoading={comparisonLoading}
          validationError={validationErrorByComponent.get(component.id)}
          disabled={readOnly || completed || viewOnly}
          viewOnly={viewOnly}
          onChange={(value) => onAnswerChange(component.id, value)}
          onAttachmentUploaded={onAttachmentUploaded}
          onAddMarker={onAddMarker}
          onRemoveMarker={onRemoveMarker}
          onReportDivergence={onReportDivergence}
          onAcknowledgeRun={onAcknowledgeRun}
        />
      ))}
      {readOnly || (run?.role === "custody_exit" && run.relatedEntityType === "impound_process") ? null : (
        <div className="checklist-runtime-actions">
          <Button type="button" variant="secondary" onClick={onSave} disabled={saving || completed || !run}>
            <Save size={16} />
            {saving ? "Salvando..." : "Salvar rascunho"}
          </Button>
        </div>
      )}
    </section>
  );
}
