import { AlertTriangle, CheckCircle2, MapPin, Plus, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";

import { Alert, Button, Checkbox, Select } from "../../../components/ui";
import { downloadChecklistAttachment } from "../checklist-attachments.service";
import { checklistComponentTypeLabel } from "../checklist.constants";
import {
  readAcknowledgementValue,
  readConfiguredMessage,
  requiresAcknowledgementObservation,
} from "../checklist-runtime.validation";
import type {
  ChecklistApiContext,
  ChecklistAttachment,
  ChecklistMarker,
  ChecklistRunComparison,
  ChecklistRunStatus,
  ChecklistRuntimeComponent,
  CreateChecklistMarkerInput,
} from "../types";
import { ChecklistAttachmentList } from "./ChecklistAttachmentList";
import { ChecklistEvidencePhotos } from "./ChecklistEvidencePhotos";
import { ChecklistAttachmentUploader } from "./ChecklistAttachmentUploader";

export function ChecklistRuntimeField({
  context,
  runId,
  component,
  value,
  attachments,
  allAttachments,
  markers,
  runStatus,
  comparison,
  comparisonLoading,
  validationError,
  recipientName,
  disabled,
  viewOnly,
  onChange,
  onAttachmentUploaded,
  onAddMarker,
  onRemoveMarker,
  onReportDivergence,
  onAcknowledgeRun,
}: {
  readonly context: ChecklistApiContext;
  readonly runId?: string;
  readonly component: ChecklistRuntimeComponent;
  readonly value: unknown;
  readonly attachments: readonly ChecklistAttachment[];
  readonly allAttachments: readonly ChecklistAttachment[];
  readonly markers: readonly ChecklistMarker[];
  readonly runStatus?: ChecklistRunStatus;
  readonly comparison?: ChecklistRunComparison | null;
  readonly comparisonLoading?: boolean;
  readonly validationError?: string;
  readonly recipientName?: string | null;
  readonly disabled?: boolean;
  readonly viewOnly?: boolean;
  readonly onChange: (value: unknown) => void;
  readonly onAttachmentUploaded: (attachment: ChecklistAttachment) => void;
  readonly onAddMarker: (input: CreateChecklistMarkerInput) => Promise<void>;
  readonly onRemoveMarker: (markerId: string) => void;
  readonly onReportDivergence: (componentId: string, observation: string, attachment: ChecklistAttachment) => Promise<void>;
  readonly onAcknowledgeRun: (message: string, observation?: string) => Promise<void>;
}) {
  const title = `${component.label}${component.required ? " *" : ""}`;

  return (
    <section className="checklist-runtime-field">
      <header>
        <div>
          <strong>{title}</strong>
          <span>{checklistComponentTypeLabel[component.type] ?? "Campo"}</span>
        </div>
      </header>
      {validationError ? <p className="checklist-runtime-field-error">{validationError}</p> : null}
      {renderField()}
    </section>
  );

  function renderField() {
    if (component.type === "observation") {
      if (viewOnly) return <p style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{readString(value) ?? "Sem resposta"}</p>;

      return (
        <label className="ui-field">
          <span>Observação operacional</span>
          <textarea
            className="ui-input checklist-runtime-textarea"
            value={typeof value === "string" ? value : ""}
            disabled={disabled}
            onChange={(event) => onChange(event.target.value)}
          />
        </label>
      );
    }

    if (viewOnly && (component.type === "single_choice" || component.type === "multi_choice")) {
      const labels = isRecord(component.config.labels) ? component.config.labels : {};
      const values = Array.isArray(value) ? value : [value];
      const selected = values.filter((option): option is string => typeof option === "string" && option.length > 0);
      return <p>{selected.map((option) => readString(labels[option]) ?? option).join(", ") || "Sem resposta"}</p>;
    }

    if (component.type === "single_choice") {
      const options = Array.isArray(component.config.options) ? component.config.options.filter((option): option is string => typeof option === "string") : [];
      const labels = isRecord(component.config.labels) ? component.config.labels : {};
      return (
        <Select label={component.label} value={typeof value === "string" ? value : ""} disabled={disabled} onChange={(event) => onChange(event.target.value)}>
          <option value="">Selecione</option>
          {options.map((option) => <option key={option} value={option}>{typeof labels[option] === "string" ? String(labels[option]) : option}</option>)}
        </Select>
      );
    }

    if (component.type === "signature" && viewOnly) {
      const signature = isRecord(value) ? value : {};
      const status = signature.status === "signed" ? "Assinatura anexada" : signature.status === "refused" ? "Recusa registrada" : null;
      const answer = [status, readString(signature.name) ?? readString(value)].filter(Boolean).join(" · ");
      return (
        <>
          {answer || attachments.length === 0 ? <p>{answer || "Sem resposta"}</p> : null}
          {attachments.length > 0 && runId ? (
            <ChecklistEvidencePhotos
              title={component.label}
              attachments={attachments}
              onDownload={(attachment) => downloadChecklistAttachment(context, runId, attachment.id)}
            />
          ) : null}
        </>
      );
    }

    if (component.type === "signature" && typeof component.config.signatureRole === "string") {
      return <SignatureField
        context={context} runId={runId} componentId={component.id}
        role={component.config.signatureRole} value={value} disabled={disabled}
        fixedName={component.config.signatureRole === "responsible" ? recipientName : null}
        onChange={onChange} onAttachmentUploaded={onAttachmentUploaded}
      />;
    }

    if (component.type === "vehicle_selector") {
      const options = readVehicleOptions(component.config);
      if (viewOnly) return <p>{options.find((option) => option.value === value)?.label ?? readString(value) ?? "Sem resposta"}</p>;

      return (
        <Select label="Tipo de veículo" value={typeof value === "string" ? value : ""} disabled={disabled} onChange={(event) => onChange(event.target.value)}>
          <option value="">Selecione</option>
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </Select>
      );
    }

    if (component.type === "acknowledgement") {
      const acknowledgement = readAcknowledgementValue(value);
      const requireObservation = requiresAcknowledgementObservation(component);
      const message = readConfiguredMessage(component, "Declaro ciência das informações registradas nesta execução.");
      if (viewOnly) return (
        <>
          <p>{acknowledgement.accepted ? message : "Ciência não registrada"}</p>
          {acknowledgement.observation ? <p>{acknowledgement.observation}</p> : null}
        </>
      );

      return (
        <div className="checklist-runtime-acknowledgement">
          <Checkbox
            label={message}
            checked={acknowledgement.accepted}
            disabled={disabled}
            onChange={(event) => onChange({ ...acknowledgement, accepted: event.currentTarget.checked })}
          />
          {requireObservation ? (
            <label className="ui-field">
              <span>Observação da ciência</span>
              <textarea
                className="ui-input checklist-runtime-textarea"
                value={acknowledgement.observation}
                disabled={disabled}
                onChange={(event) => onChange({ ...acknowledgement, observation: event.target.value })}
              />
            </label>
          ) : null}
          {runStatus === "pending_acknowledgement" && !disabled ? (
            <AcknowledgeRunAction
              message={message}
              observation={acknowledgement.observation}
              accepted={acknowledgement.accepted}
              requireObservation={requireObservation}
              onAcknowledgeRun={onAcknowledgeRun}
            />
          ) : null}
        </div>
      );
    }

    if (component.type === "photo_upload") {
      return (
        <EvidenceBlock
          minimumPhotos={typeof component.config.minPhotos === "number" ? component.config.minPhotos : 0}
          context={context}
          runId={runId}
          componentId={component.id}
          attachments={attachments}
          disabled={disabled}
          onAttachmentUploaded={onAttachmentUploaded}
        />
      );
    }

    if (component.type === "before_after") {
      return (
        <div className="checklist-runtime-evidence-grid">
          <EvidenceBlock
            title="Antes"
            context={context}
            runId={runId}
            componentId={component.id}
            attachments={attachments.filter((attachment) => attachment.metadata?.stage === "before")}
            disabled={disabled}
            metadata={{ stage: "before" }}
            onAttachmentUploaded={onAttachmentUploaded}
          />
          <EvidenceBlock
            title="Depois"
            context={context}
            runId={runId}
            componentId={component.id}
            attachments={attachments.filter((attachment) => attachment.metadata?.stage === "after")}
            disabled={disabled}
            metadata={{ stage: "after" }}
            onAttachmentUploaded={onAttachmentUploaded}
          />
        </div>
      );
    }

    if (component.type === "damage_map") {
      return (
        <DamageMapField
          componentId={component.id}
          markers={markers}
          disabled={disabled}
          onAddMarker={onAddMarker}
          onRemoveMarker={onRemoveMarker}
        />
      );
    }

    if (component.type === "comparison") {
      return (
        <ComparisonField
          componentId={component.id}
          comparison={comparison}
          loading={comparisonLoading}
          allAttachments={allAttachments}
          disabled={disabled}
          onReportDivergence={onReportDivergence}
        />
      );
    }

    return (
      <Alert title="Componente configurado" tone="info">
        Execução avançada pendente para este componente. O checklist foi renderizado sem bloqueio.
      </Alert>
    );
  }
}

function EvidenceBlock({
  title = "Evidências",
  context,
  runId,
  componentId,
  attachments,
  disabled,
  metadata,
  onAttachmentUploaded,
  minimumPhotos = 0,
}: {
  readonly minimumPhotos?: number;
  readonly title?: string;
  readonly context: ChecklistApiContext;
  readonly runId?: string;
  readonly componentId: string;
  readonly attachments: readonly ChecklistAttachment[];
  readonly disabled?: boolean;
  readonly metadata?: Record<string, unknown>;
  readonly onAttachmentUploaded: (attachment: ChecklistAttachment) => void;
}) {
  return (
    <div className="checklist-runtime-evidence-block">
      <strong>{title}</strong>
      {!runId ? (
        <Alert title="Execução em preparação" tone="info">
          A evidência poderá ser enviada assim que a execução for iniciada.
        </Alert>
      ) : disabled ? null : (
        <ChecklistAttachmentUploader
          context={context}
          runId={runId}
          componentId={componentId}
          metadata={metadata}
          onUploaded={onAttachmentUploaded}
        />
      )}
      {runId ? (
        <ChecklistEvidencePhotos
          title={title}
          attachments={attachments}
          minimum={minimumPhotos}
          onDownload={(attachment) => downloadChecklistAttachment(context, runId, attachment.id)}
        />
      ) : null}
      {runId ? (
        <ChecklistAttachmentList
          attachments={attachments}
          onDownload={(attachment) => downloadChecklistAttachment(context, runId, attachment.id)}
        />
      ) : null}
    </div>
  );
}

function DamageMapField({
  componentId,
  markers,
  disabled,
  onAddMarker,
  onRemoveMarker,
}: {
  readonly componentId: string;
  readonly markers: readonly ChecklistMarker[];
  readonly disabled?: boolean;
  readonly onAddMarker: (input: CreateChecklistMarkerInput) => Promise<void>;
  readonly onRemoveMarker: (markerId: string) => void;
}) {
  const [description, setDescription] = useState("");
  const [markerType, setMarkerType] = useState("damage");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const markerCount = useMemo(() => markers.length, [markers.length]);

  async function handleAddMarker() {
    if (!description.trim()) {
      setError("Informe uma descrição para o marcador.");
      return;
    }

    setSaving(true);
    setError(null);

    try {
      await onAddMarker({
        componentId,
        x: 0.5,
        y: 0.5,
        markerType,
        description: description.trim() || undefined,
      });
      setDescription("");
    } catch {
      setError("Não foi possível registrar o marcador.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="checklist-runtime-damage">
      <div className="checklist-runtime-damage__surface">
        <MapPin size={22} />
        <strong>{markerCount}</strong>
        <span>marcadores registrados</span>
      </div>
      {disabled ? null : (
        <div className="checklist-runtime-marker-form">
          <Select label="Tipo" value={markerType} onChange={(event) => setMarkerType(event.target.value)}>
            <option value="damage">Avaria</option>
            <option value="scratch">Risco</option>
            <option value="dent">Amassado</option>
            <option value="attention">Atenção</option>
          </Select>
          <label className="ui-field">
            <span>Descrição</span>
            <input className="ui-input" value={description} onChange={(event) => setDescription(event.target.value)} />
          </label>
          <Button type="button" variant="secondary" onClick={handleAddMarker} disabled={saving}>
            <Plus size={16} />
            {saving ? "Registrando..." : "Adicionar marcador"}
          </Button>
        </div>
      )}
      {error ? <p className="checklist-attachment-message checklist-attachment-message--error">{error}</p> : null}
      {markers.length > 0 ? (
        <ul className="checklist-runtime-marker-list">
          {markers.map((marker) => (
            <li key={marker.id}>
              <div>
                <strong>{marker.markerType}</strong>
                <span>{marker.description ?? "Sem descrição"}</span>
              </div>
              {!disabled ? (
                <Button type="button" size="sm" variant="ghost" onClick={() => onRemoveMarker(marker.id)}>
                  <Trash2 size={14} />
                  Remover
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function ComparisonField({
  componentId,
  comparison,
  loading,
  allAttachments,
  disabled,
  onReportDivergence,
}: {
  readonly componentId: string;
  readonly comparison?: ChecklistRunComparison | null;
  readonly loading?: boolean;
  readonly allAttachments: readonly ChecklistAttachment[];
  readonly disabled?: boolean;
  readonly onReportDivergence: (componentId: string, observation: string, attachment: ChecklistAttachment) => Promise<void>;
}) {
  const [observation, setObservation] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const evidence = allAttachments[0];

  async function handleReportDivergence() {
    if (!observation.trim()) {
      setError("Informe uma observação para registrar divergência.");
      return;
    }

    if (!evidence) {
      setError("Anexe ao menos uma foto ou evidência antes de registrar divergência.");
      return;
    }

    setSubmitting(true);
    setError(null);

    try {
      await onReportDivergence(componentId, observation.trim(), evidence);
      setObservation("");
    } catch {
      setError("Não foi possível registrar a divergência.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="checklist-runtime-comparison">
      <Alert title="Comparação operacional" tone="info">
        {loading
          ? "Carregando comparação da execução."
          : "O resumo abaixo vem do endpoint de comparação quando houver dados para esta execução."}
      </Alert>

      {comparison ? (
        <div className="checklist-runtime-comparison-grid">
          <article>
            <strong>Status comparado</strong>
            <span>{comparison.comparison.status}</span>
          </article>
          <article>
            <strong>Divergência</strong>
            <span>{comparison.comparison.divergence ? "Sim" : "Não registrada"}</span>
          </article>
          <article>
            <strong>Dados avaliados</strong>
            <span>
              {comparison.answers.length} respostas · {comparison.attachments.length} evidências · {comparison.markers.length} marcadores
            </span>
          </article>
        </div>
      ) : (
        <Alert title="Comparação ainda indisponível" tone="warning">
          O runtime permanece ativo, mas a API/mock não retornou dados comparativos para esta execução.
        </Alert>
      )}

      {!disabled ? (
        <div className="checklist-runtime-divergence">
          <label className="ui-field">
            <span>Observação da divergência</span>
            <textarea
              className="ui-input checklist-runtime-textarea"
              value={observation}
              onChange={(event) => setObservation(event.target.value)}
            />
            <small>Use evidência já anexada ao run; o backend registra a divergência e exige ciência quando aplicável.</small>
          </label>
          {error ? <p className="checklist-attachment-message checklist-attachment-message--error">{error}</p> : null}
          <Button type="button" variant="secondary" onClick={handleReportDivergence} disabled={submitting}>
            <AlertTriangle size={16} />
            {submitting ? "Registrando..." : "Registrar divergência"}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function SignatureField({ context, runId, componentId, role, value, fixedName, disabled, onChange, onAttachmentUploaded }: {
  readonly context: ChecklistApiContext;
  readonly runId?: string;
  readonly componentId: string;
  readonly role: string;
  readonly value: unknown;
  readonly fixedName?: string | null;
  readonly disabled?: boolean;
  readonly onChange: (value: unknown) => void;
  readonly onAttachmentUploaded: (attachment: ChecklistAttachment) => void;
}) {
  const signature = isRecord(value) ? value : {};
  const [typedName, setName] = useState(typeof signature.name === "string" ? signature.name : "");
  const name = fixedName ?? typedName;

  return (
    <div className="page-stack">
      {signature.status === "signed" || signature.status === "refused" ? (
        <p>{signature.status === "signed" ? "Assinatura anexada" : "Recusa registrada"} · {String(signature.name ?? "")}</p>
      ) : null}
      {!disabled ? (
        <>
          <label className="ui-field">
            <span>Nome de quem assina</span>
            <input className="ui-input" value={name} readOnly={Boolean(fixedName)} onChange={(event) => setName(event.target.value)} />
          </label>
          {name.trim() ? (
            <>
              <ChecklistAttachmentUploader
                context={context} runId={runId} componentId={componentId}
                allowedMimeTypes={["image/jpeg", "image/png", "image/webp"]}
                metadata={{ signatureStatus: "signed", signatureRole: role, signerName: name.trim() }}
                onUploaded={(attachment) => {
                  onAttachmentUploaded(attachment);
                  onChange({ status: "signed", role, name: name.trim(), attachmentId: attachment.id });
                }}
              />
              {role === "responsible" ? <Button type="button" variant="secondary" onClick={() => onChange({ status: "refused", role, name: name.trim() })}>Registrar recusa de assinatura</Button> : null}
            </>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

function AcknowledgeRunAction({
  message,
  observation,
  accepted,
  requireObservation,
  onAcknowledgeRun,
}: {
  readonly message: string;
  readonly observation: string;
  readonly accepted: boolean;
  readonly requireObservation: boolean;
  readonly onAcknowledgeRun: (message: string, observation?: string) => Promise<void>;
}) {
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleAcknowledge() {
    if (!accepted) {
      setError("Confirme a ciência antes de registrar.");
      return;
    }
    if (requireObservation && !observation.trim()) {
      setError("Informe a observação obrigatória da ciência.");
      return;
    }

    setSubmitting(true);
    setError(null);

    try {
      await onAcknowledgeRun(message, observation.trim() || undefined);
    } catch {
      setError("Não foi possível registrar a ciência.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="checklist-runtime-acknowledgement-action">
      {error ? <p className="checklist-attachment-message checklist-attachment-message--error">{error}</p> : null}
      <Button type="button" variant="secondary" onClick={handleAcknowledge} disabled={submitting}>
        <CheckCircle2 size={16} />
        {submitting ? "Registrando..." : "Registrar ciência"}
      </Button>
    </div>
  );
}

function readVehicleOptions(config: Record<string, unknown>): Array<{ value: string; label: string }> {
  const source = Array.isArray(config.options) ? config.options : Array.isArray(config.vehicleTypes) ? config.vehicleTypes : [];
  const options = source
    .map((item) => {
      if (typeof item === "string") return { value: item, label: labelFromValue(item) };
      if (isRecord(item)) {
        const value = readString(item.value) ?? readString(item.id) ?? readString(item.type);
        const label = readString(item.label) ?? readString(item.name) ?? value;
        return value ? { value, label: label ?? value } : null;
      }
      return null;
    })
    .filter((item): item is { value: string; label: string } => item !== null);

  return options.length > 0
    ? options
    : [
        { value: "car", label: "Carro" },
        { value: "motorcycle", label: "Moto" },
        { value: "truck", label: "Caminhão" },
        { value: "van", label: "Utilitário" },
      ];
}

function labelFromValue(value: string): string {
  return value.replace(/_/g, " ").replace(/\b\w/g, (char) => char.toUpperCase());
}

function readString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
