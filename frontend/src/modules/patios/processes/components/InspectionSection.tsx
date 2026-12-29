import { CheckCircle2, Circle, PenLine } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";
import { useEffect, useState } from "react";

import { StaleDataBanner } from "../../../../components/patterns/StaleDataBanner";
import { StatePanel, StatePanelAction } from "../../../../components/patterns/StatePanel";
import { Alert, Button, Card, Chip, EmptyState, Modal } from "../../../../components/ui";
import { formatDateTime } from "../processes.adapter";
import type {
  InspectionCorrectionField,
  InspectionCorrectionInput,
  InspectionData,
  InspectionLaudo,
  InspectionPhotoItem,
  InspectionVersionItem,
  InspectionVersionsData,
  InspectionView,
  ProcessesApiContext,
} from "../processes.types";
import { formatOdometer, photoPositionLabel, signatureSentence } from "../recepcao.logic";
import { useInspectionPhoto } from "../useInspectionPhoto";
import { InspectionAbsence } from "./RecepcaoPanel";

// Vistoria de recepção (LEITURA — art. 14 §1º). Dados do laudo + galeria de fotos AGRUPADA por conjunto (set) +
// selo de completude (requiredSets/complete). §2.8: fileUrl é o único link de mídia (console autenticado). Sem
// vistoria → EmptyState honesto. Edição (PUT) é o PR-08c (não acionável aqui).
const gridStyle: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 12 };
const fieldStyle: CSSProperties = { display: "flex", flexDirection: "column", gap: 2 };
const labelStyle: CSSProperties = { fontSize: 11, color: "var(--tela-texto-3)", fontWeight: 700, textTransform: "uppercase", letterSpacing: ".03em" };
const valueStyle: CSSProperties = { fontSize: 14, color: "var(--text-strong)" };
const setTitle: CSSProperties = { fontSize: 13, fontWeight: 800, color: "var(--text-strong)", margin: "14px 0 8px" };
const galleryStyle: CSSProperties = { display: "flex", gap: 10, flexWrap: "wrap" };
const thumbStyle: CSSProperties = { width: 120, height: 90, objectFit: "cover", borderRadius: 8, border: "1px solid var(--tela-fio)", background: "var(--tela-neutro-fundo)" };
const completeRow: CSSProperties = { display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 12 };
const requiredSetRow: CSSProperties = { display: "flex", alignItems: "center", gap: 6, fontSize: 13, color: "var(--tela-texto)" };

const defaultContext: ProcessesApiContext = {};

export function InspectionSection({ view, context = defaultContext }: { readonly view: InspectionView; readonly context?: ProcessesApiContext }) {
  if (!view) {
    return (
      <InspectionAbsence>
        <EmptyState
          title="Vistoria de recepção ainda não registrada"
          detail="Quando a vistoria de entrada for lançada (estado do veículo, objetos, equipamentos e conjuntos fotográficos), ela aparece aqui."
        />
      </InspectionAbsence>
    );
  }

  const { inspection, complete } = view;

  return (
    <div>
      <div style={completeRow}>
        <Chip tone={complete ? "success" : "warning"}>
          {complete ? <CheckCircle2 size={13} aria-hidden /> : <Circle size={13} aria-hidden />}{" "}
          {complete ? "Vistoria completa" : "Vistoria incompleta"}
        </Chip>
        <Chip tone={inspection.signatureStatus === "SIGNED" ? "success" : inspection.signatureStatus === "REFUSED" ? "warning" : "default"}>
          {signatureSentence(inspection.signatureStatus)}
        </Chip>
        <span style={{ fontSize: 12, color: "var(--tela-texto-3)" }}>Registrada em {formatDateTime(inspection.inspectedAt)}</span>
      </div>

      <div style={gridStyle}>
        <Field label="Agente da vistoria" value={inspection.agentName} />
        <Field label="Lataria" value={inspection.bodyworkState} />
        <Field label="Pintura" value={inspection.paintState} />
        <Field label="Pneus" value={inspection.tiresState} />
        <Field label="Hodômetro (km)" value={formatOdometer(inspection.odometerKm)} />
        <Field label="Objetos internos" value={inspection.internalObjects} />
        <Field label="Equipamentos ausentes" value={inspection.missingEquipment} />
        <Field label="Quem assinou" value={inspection.signerName} />
      </div>

      {inspection.observations ? (
        <div style={{ ...fieldStyle, marginTop: 12 }}>
          <span style={labelStyle}>Observações</span>
          <span style={valueStyle}>{inspection.observations}</span>
        </div>
      ) : null}

      <InspectionPhotoSets view={view} context={context} />
    </div>
  );
}

/** Conjuntos fotográficos exigidos + galeria por conjunto (a mesma marcação de antes, agora reaproveitada pela aba com versões). */
export function InspectionPhotoSets({ view, context = defaultContext }: { readonly view: NonNullable<InspectionView>; readonly context?: ProcessesApiContext }) {
  const { photos, positions, requiredSets } = view;
  // Agrupa pelo NOME da posição na etapa da foto: o mesmo código existe em mais de uma etapa.
  const groups = new Map<string, InspectionPhotoItem[]>();
  for (const photo of photos) {
    const label = photoPositionLabel(positions, photo.position ?? photo.set, photo.stage);
    groups.set(label, [...(groups.get(label) ?? []), photo]);
  }
  const setsWithPhotos = new Set(photos.filter((photo) => photo.stage === null || photo.stage === "ENTRY").map((photo) => photo.position ?? photo.set));
  return (
    <>
      {requiredSets.length > 0 ? (
        <div style={{ marginTop: 14 }}>
          <span style={labelStyle}>Conjuntos fotográficos exigidos</span>
          <div style={{ display: "flex", flexDirection: "column", gap: 4, marginTop: 6 }}>
            {requiredSets.map((set) => (
              <div key={set} style={requiredSetRow}>
                {setsWithPhotos.has(set) ? <CheckCircle2 size={14} color="var(--tela-ok-marca)" aria-hidden /> : <Circle size={14} color="var(--tela-aviso-marca)" aria-hidden />}
                <span>{photoPositionLabel(positions, set)}</span>
                <span style={{ color: "var(--tela-texto-4)" }}>{setsWithPhotos.has(set) ? "registrado" : "pendente"}</span>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {groups.size === 0 ? (
        <p style={{ ...valueStyle, color: "var(--tela-texto-3)", marginTop: 12 }}>Nenhuma foto de vistoria anexada.</p>
      ) : (
        [...groups].map(([label, items]) => (
          <div key={label}>
            <div style={setTitle}>{`${label} · ${items.length} ${items.length === 1 ? "foto" : "fotos"}`}</div>
            <div style={galleryStyle}>
              {items.map((photo) => (
                <InspectionPhoto key={photo.id} photo={photo} label={label} context={context} />
              ))}
            </div>
          </div>
        ))
      )}
    </>
  );
}

function InspectionPhoto({ photo, label, context }: { readonly photo: InspectionPhotoItem; readonly label: string; readonly context: ProcessesApiContext }) {
  const { state, retry } = useInspectionPhoto(photo.fileUrl, context);
  if (state.status === "loading") return <span role="status">Carregando foto…</span>;
  if (state.status === "error") return <div role="alert">{state.message} <Button variant="secondary" onClick={retry}>Tentar novamente</Button></div>;
  return (
    <a href={state.url} target="_blank" rel="noreferrer" aria-label={`Abrir foto: ${label}`}>
      <img src={state.url} alt={`Foto da vistoria: ${label}`} style={thumbStyle} loading="lazy" />
    </a>
  );
}

function Field({ label, value }: { readonly label: string; readonly value: string | null }) {
  return (
    <div style={fieldStyle}>
      <span style={labelStyle}>{label}</span>
      <span style={valueStyle}>{value?.trim() ? value : "—"}</span>
    </div>
  );
}

export default InspectionSection;

// ─────────────── B-LEG-M02-10 fatia 10d — vistoria de recepção com versões (a gestão corrige pela web) ───────────────
// Referência aprovada: `screen-refs/vistoria-correcao-3opcoes.reference.html` (opção A: a aba de hoje ganha a ação no
// cabeçalho do cartão, o laudo marca o que foi corrigido e a lista "Versões desta vistoria" mantém a anterior consultável).
// Contrato §3.6.4 (10b): a correção grava uma versão NOVA com motivo; a anterior nunca é apagada nem editada. O botão
// aparece só com `impound:inspect` — os perfis que vistoriam, igual ao sistema velho (D-DONO-1112-CORRIGE-VISTORIA-IGUAL-AO-VELHO); a
// reabertura do checklist do guincho segue da gestão (Q5=A/Q6=A). O servidor confere de novo. Allowlist: o autor da versão
// não é exibido (o servidor só entrega o id cru, sem rótulo), nem placa, lacre ou ids.

export const CORRECTION_REASON_MIN = 5;
export const CORRECTION_REASON_MAX = 500;

/** Os campos do laudo, na ordem e com o rótulo que a aba já usa. */
export const INSPECTION_LAUDO_FIELDS: readonly { readonly key: keyof InspectionLaudo; readonly label: string }[] = [
  { key: "inspectedAt", label: "Vistoriado em" },
  { key: "agentName", label: "Agente da vistoria" },
  { key: "odometerKm", label: "Hodômetro (km)" },
  { key: "bodyworkState", label: "Lataria" },
  { key: "paintState", label: "Pintura" },
  { key: "tiresState", label: "Pneus" },
  { key: "internalObjects", label: "Objetos internos" },
  { key: "missingEquipment", label: "Equipamentos ausentes" },
  { key: "signerName", label: "Quem assinou" },
  { key: "observations", label: "Observações" },
];

/** Os campos que a gestão corrige pela web (placa, lacre e assinatura não se corrigem aqui). */
export const INSPECTION_CORRECTION_FIELDS: readonly { readonly key: InspectionCorrectionField; readonly label: string; readonly wide?: boolean }[] = [
  { key: "agentName", label: "Agente da vistoria" },
  { key: "odometerKm", label: "Hodômetro (km)" },
  { key: "tiresState", label: "Pneus" },
  { key: "paintState", label: "Pintura" },
  { key: "bodyworkState", label: "Lataria", wide: true },
  { key: "internalObjects", label: "Objetos internos" },
  { key: "missingEquipment", label: "Equipamentos ausentes" },
  { key: "observations", label: "Observações", wide: true },
];

export function laudoText(laudo: InspectionLaudo, key: keyof InspectionLaudo): string {
  if (key === "inspectedAt" || key === "signedAt" || key === "completedAt") {
    const value = laudo[key];
    return value ? formatDateTime(value) : "—";
  }
  const value = key === "odometerKm" ? formatOdometer(laudo.odometerKm) : laudo[key];
  return typeof value === "string" && value.trim() ? value.trim() : "—";
}

export function laudoFromInspection(inspection: InspectionData): InspectionLaudo {
  return {
    inspectedAt: inspection.inspectedAt,
    agentName: inspection.agentName,
    bodyworkState: inspection.bodyworkState,
    paintState: inspection.paintState,
    tiresState: inspection.tiresState,
    internalObjects: inspection.internalObjects,
    missingEquipment: inspection.missingEquipment,
    odometerKm: inspection.odometerKm,
    observations: inspection.observations,
    signerName: inspection.signerName,
    signatureStatus: inspection.signatureStatus,
    signedAt: inspection.signedAt,
    completedAt: inspection.completedAt,
  };
}

/**
 * A cadeia de versões da vistoria, em ordem crescente. Sem correção o servidor devolve `items: []` (a versão 1 só é
 * gravada na primeira correção): aí a versão 1 é o laudo concluído que a aba já mostra. Vistoria não concluída não tem
 * versão (a correção vale só para a concluída).
 */
export function buildInspectionVersionChain(view: InspectionView, data: InspectionVersionsData | null): readonly InspectionVersionItem[] {
  if (data && data.items.length > 0) return data.items;
  if (!view || !view.inspection.completedAt) return [];
  return [
    {
      id: "versao-1",
      version: 1,
      state: "ORIGINAL",
      stateLabel: "Original",
      reason: null,
      previousVersionId: null,
      createdAt: view.inspection.completedAt,
      laudo: laudoFromInspection(view.inspection),
    },
  ];
}

/** As versões que a tela lista: TODAS — a anterior e o motivo dela nunca se escondem (inspection_correction_reason). */
export function visibleInspectionVersions(chain: readonly InspectionVersionItem[]): readonly InspectionVersionItem[] {
  return chain.filter((item) => item.version >= 1);
}

/** Os campos que mudaram da versão anterior para esta (o "antes" que a tela mostra). */
export function changedLaudoFields(version: InspectionVersionItem, previous: InspectionVersionItem | null): readonly (keyof InspectionLaudo)[] {
  if (!previous) return [];
  return INSPECTION_LAUDO_FIELDS.filter((field) => laudoText(version.laudo, field.key) !== laudoText(previous.laudo, field.key)).map((field) => field.key);
}

export function previousInspectionVersion(chain: readonly InspectionVersionItem[], version: InspectionVersionItem): InspectionVersionItem | null {
  return chain.find((item) => item.version === version.version - 1) ?? null;
}

export function inspectionVersionAct(version: InspectionVersionItem): string {
  return version.version > 1 ? "Corrigida" : "Concluída na recepção";
}

/** O resultado de um envio de correção (vistoria ou checklist): o diálogo decide o que mostrar sem perder o preenchimento. */
export type CorrectionSubmitResult = { readonly ok: true } | { readonly ok: false; readonly stale: boolean; readonly message: string };

const corrigidoTag: CSSProperties = { marginLeft: 6, fontSize: 10, fontWeight: 800, color: "var(--color-status-warning)", background: "color-mix(in srgb, var(--color-status-warning) 18%, var(--surface-panel))", borderRadius: 99, padding: "1px 6px", textTransform: "none", letterSpacing: 0 };
const antesStyle: CSSProperties = { fontSize: 12, color: "var(--color-status-draft)" };
const changedField: CSSProperties = { ...fieldStyle, background: "color-mix(in srgb, var(--color-status-warning) 10%, var(--surface-panel))", borderRadius: 8, padding: "6px 8px", margin: "-6px -8px" };
const headActions: CSSProperties = { display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" };
const versionsList: CSSProperties = { listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column" };
const versionRow: CSSProperties = { display: "grid", gridTemplateColumns: "auto auto auto minmax(0, 1fr) auto", alignItems: "center", gap: 12, padding: "10px 0", borderTop: "1px solid var(--color-neutral-50)", fontSize: 13, color: "var(--text-primary)" };
const legendStyle: CSSProperties = { fontSize: 12, color: "var(--color-status-draft)" };
const ellipsis: CSSProperties = { whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", minWidth: 0 };

/**
 * O `Card` da biblioteca com ação no cabeçalho, para DENTRO do dossiê: o `Card` monta o cabeçalho num `<header>`, e dentro
 * do modal a regra `.ui-modal header button` transforma todo botão de `<header>` no botão de fechar (36×36). Mesmas classes
 * (`ui-card`, `ui-card__header`), cabeçalho num `<div>`.
 */
export function ActionCard({ title, action, children }: { readonly title: string; readonly action?: ReactNode; readonly children: ReactNode }) {
  return (
    <section className="ui-card">
      <div className="ui-card__header">
        <h2>{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

/** O laudo de uma versão; com a anterior, marca o campo corrigido e mostra o "antes". */
export function InspectionLaudoGrid({ version, previous }: { readonly version: InspectionVersionItem; readonly previous: InspectionVersionItem | null }) {
  const changed = new Set(changedLaudoFields(version, previous));
  return (
    <div style={gridStyle} data-laudo-versao={version.version}>
      {INSPECTION_LAUDO_FIELDS.map((field) => {
        const isChanged = changed.has(field.key);
        const value = laudoText(version.laudo, field.key);
        return (
          <div key={field.key} style={isChanged ? changedField : fieldStyle}>
            <span style={labelStyle}>
              {field.label}
              {isChanged ? <em style={corrigidoTag}>corrigido</em> : null}
            </span>
            <span style={valueStyle} title={value}>
              {value}
            </span>
            {isChanged && previous ? (
              <small style={antesStyle} title={laudoText(previous.laudo, field.key)}>
                antes: <s>{laudoText(previous.laudo, field.key)}</s>
              </small>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

export type InspectionVersionsTabProps = {
  readonly view: InspectionView;
  readonly versions: InspectionVersionsData | null;
  readonly loading: boolean;
  readonly error: string | null;
  readonly loadedAt: string | null;
  readonly canCorrect: boolean;
  /** Dados desatualizados: a correção trava até atualizar. */
  readonly locked: boolean;
  readonly context?: ProcessesApiContext;
  readonly onCorrect: () => void;
  readonly onRetry: () => void;
};

/** Opção A, aba "Vistoria de Recepção": cartão com a ação, laudo com o que mudou e a lista das versões. */
export function InspectionVersionsTab({ view, versions, loading, error, loadedAt, canCorrect, locked, context = defaultContext, onCorrect, onRetry }: InspectionVersionsTabProps) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const chain = buildInspectionVersionChain(view, versions);
  const listed = visibleInspectionVersions(chain);
  const current = chain.at(-1) ?? null;
  const selected = (selectedId ? chain.find((item) => item.id === selectedId) : null) ?? current;

  if (!view) return <InspectionSection view={view} context={context} />;
  if (!view.inspection.completedAt || !current || !selected) {
    return (
      <Card title="Vistoria de recepção">
        <InspectionSection view={view} context={context} />
        <p style={{ ...legendStyle, marginTop: 12 }}>A correção com motivo vale para a vistoria concluída. Enquanto ela está aberta, os dados se completam na própria vistoria.</p>
      </Card>
    );
  }
  if (loading && !versions) return <Skeletonish />;
  if (error && !versions) {
    return (
      <StatePanel
        tone="error"
        title="Não foi possível carregar as versões da vistoria"
        detail="A conexão falhou ao buscar as versões. O restante do dossiê continua disponível."
        actions={<StatePanelAction label="Tentar novamente" onClick={onRetry} />}
      />
    );
  }

  const viewingOld = selected.id !== current.id;
  const previous = previousInspectionVersion(chain, selected);
  const changedCount = changedLaudoFields(selected, previous).length;
  const lockTitle = locked ? "Atualize o dossiê antes de corrigir: a tela está com dados desatualizados." : undefined;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      {error && versions ? <StaleDataBanner lastUpdatedAt={loadedAt} onRetry={onRetry} /> : null}
      {!canCorrect ? (
        <Alert title="Só consulta">Você pode consultar a vistoria e as versões anteriores. Corrigir a vistoria de recepção concluída é de quem faz a vistoria no pátio.</Alert>
      ) : null}
      {viewingOld ? (
        <Alert title={`Você está vendo a versão ${selected.version} (${selected.stateLabel.toLowerCase()}), de ${formatDateTime(selected.createdAt)}.`}>
          Ela foi substituída e fica só para consulta.{" "}
          <button type="button" className="pat-link" onClick={() => setSelectedId(null)}>
            Voltar à versão vigente
          </button>
        </Alert>
      ) : null}
      <ActionCard
        title="Vistoria de recepção"
        action={
          <div style={headActions}>
            <Chip tone={viewingOld ? "default" : "info"}>{`Versão ${selected.version} · ${selected.stateLabel}`}</Chip>
            {canCorrect && !viewingOld ? (
              <Button type="button" size="sm" onClick={onCorrect} disabled={locked} title={lockTitle}>
                <PenLine size={14} aria-hidden /> Corrigir vistoria
              </Button>
            ) : null}
          </div>
        }
      >
        {selected.reason ? (
          <div style={{ marginBottom: 12 }}>
            <Alert title={`Corrigida em ${formatDateTime(selected.createdAt)}. ${changedCount} ${changedCount === 1 ? "campo mudou" : "campos mudaram"}.`}>
              {`Motivo: “${selected.reason}”`}
            </Alert>
          </div>
        ) : null}
        <InspectionLaudoGrid version={selected} previous={previous} />
        {!viewingOld ? <InspectionPhotoSets view={view} context={context} /> : null}
      </ActionCard>
      <ActionCard title="Versões desta vistoria" action={<span style={legendStyle}>A anterior nunca é apagada nem editada.</span>}>
        <ul style={versionsList} aria-label="Versões desta vistoria">
          {[...listed].reverse().map((item) => {
            const isCurrent = item.id === current.id;
            const isOpen = item.id === selected.id;
            return (
              <li key={item.id} style={versionRow} data-versao={item.version}>
                <Chip tone={isCurrent ? "info" : "default"}>{`Versão ${item.version}`}</Chip>
                <strong>{item.stateLabel}</strong>
                <span style={{ whiteSpace: "nowrap", color: "var(--color-status-draft)" }}>{formatDateTime(item.createdAt)}</span>
                <span style={ellipsis} title={item.reason ?? undefined}>
                  {item.reason ? `“${item.reason}”` : "Laudo como foi concluído na recepção"}
                </span>
                {isOpen ? (
                  <span style={legendStyle}>aberta</span>
                ) : (
                  <button type="button" className="pat-link" onClick={() => setSelectedId(isCurrent ? null : item.id)}>
                    {isCurrent ? "Ver vigente" : "Abrir"}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      </ActionCard>
    </div>
  );
}

function Skeletonish() {
  return (
    <div className="ui-skeleton" aria-busy="true">
      <span />
      <span />
      <span />
      <span />
    </div>
  );
}

/** Campo do motivo (5 a 500), com a contagem — o mesmo nos dois diálogos de correção. */
export function CorrectionReasonField({
  value,
  onChange,
  placeholder,
  id,
  label = "Motivo da correção *",
  hint = "Fica no histórico da vistoria e aparece no dossiê para quem pode consultá-lo.",
  autoFocus = false,
}: {
  readonly value: string;
  readonly onChange: (next: string) => void;
  readonly placeholder: string;
  readonly id: string;
  readonly label?: string;
  readonly hint?: string;
  readonly autoFocus?: boolean;
}) {
  const length = value.trim().length;
  return (
    <label className="ui-field" htmlFor={id}>
      <span>{label}</span>
      <textarea
        id={id}
        className="ui-input"
        style={{ minHeight: 76, resize: "vertical", paddingTop: 8 }}
        maxLength={CORRECTION_REASON_MAX}
        autoFocus={autoFocus}
        value={value}
        placeholder={placeholder}
        onChange={(event) => onChange(event.target.value)}
        aria-describedby={`${id}-ajuda`}
      />
      <small id={`${id}-ajuda`} style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
        <span>{length < CORRECTION_REASON_MIN ? "Mínimo de 5 caracteres." : hint}</span>
        <span>{`${value.length} de ${CORRECTION_REASON_MAX}`}</span>
      </small>
    </label>
  );
}

export function correctionReasonError(reason: string): string | null {
  const length = reason.trim().length;
  if (length < CORRECTION_REASON_MIN) return "Escreva o motivo da correção, com pelo menos 5 caracteres.";
  if (length > CORRECTION_REASON_MAX) return "O motivo pode ter no máximo 500 caracteres.";
  return null;
}

type CorrectionValues = Record<InspectionCorrectionField, string>;

function valuesOf(laudo: InspectionLaudo): CorrectionValues {
  const out = {} as CorrectionValues;
  for (const field of INSPECTION_CORRECTION_FIELDS) out[field.key] = laudo[field.key] ?? "";
  return out;
}

/** Só os campos que mudaram em relação à versão vigente (vazio = limpar o campo). */
export function correctionChanges(values: CorrectionValues, laudo: InspectionLaudo): InspectionCorrectionInput["changes"] {
  const changes: Partial<Record<InspectionCorrectionField, string | null>> = {};
  for (const field of INSPECTION_CORRECTION_FIELDS) {
    const before = (laudo[field.key] ?? "").trim();
    const after = values[field.key].trim();
    if (after !== before) changes[field.key] = after === "" ? null : after;
  }
  return changes;
}

const formGrid: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 12, margin: "12px 0" };
const dialogText: CSSProperties = { fontSize: 13, color: "var(--text-primary)", margin: "0 0 10px", lineHeight: 1.5 };
const dialogFooter: CSSProperties = { display: "flex", alignItems: "center", justifyContent: "flex-end", gap: 8, marginTop: 14, flexWrap: "wrap" };

/**
 * Diálogo "Corrigir a vistoria de recepção": o laudo vigente já preenchido, o motivo obrigatório e o envio com a versão
 * que a tela viu. Conflito (outra pessoa corrigiu antes, 409 `inspection_version_stale`) NÃO apaga o que foi digitado:
 * o aviso pede para recarregar, e a correção é refeita sobre a versão nova com o mesmo preenchimento.
 */
export function InspectionCorrectionDialog({
  current,
  onClose,
  onSubmit,
  onReload,
}: {
  readonly current: InspectionVersionItem;
  readonly onClose: () => void;
  readonly onSubmit: (input: InspectionCorrectionInput) => Promise<CorrectionSubmitResult>;
  readonly onReload: () => void;
}) {
  const [values, setValues] = useState<CorrectionValues>(() => valuesOf(current.laudo));
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const [busy, setBusy] = useState(false);
  const [baseVersion, setBaseVersion] = useState(current.version);

  // A vistoria recarregada traz a versão nova: o conflito se desfaz e o preenchimento continua o mesmo.
  useEffect(() => {
    if (current.version !== baseVersion) {
      setBaseVersion(current.version);
      setStale(false);
      setError(null);
    }
  }, [current.version, baseVersion]);

  const changes = correctionChanges(values, current.laudo);
  const changedCount = Object.keys(changes).length;

  const submit = async () => {
    const reasonError = correctionReasonError(reason);
    if (reasonError) {
      setError(reasonError);
      return;
    }
    if (changedCount === 0) {
      setError("Nenhum campo foi alterado. Mude ao menos um campo do laudo para salvar a correção.");
      return;
    }
    setBusy(true);
    setError(null);
    const result = await onSubmit({ reason: reason.trim(), expectedVersion: current.version, changes });
    setBusy(false);
    if (result.ok) return;
    setStale(result.stale);
    setError(result.stale ? null : result.message);
  };

  return (
    <Modal title="Corrigir a vistoria de recepção" open size="lg" onClose={onClose}>
      {stale ? (
        <div role="alert" className="ui-alert ui-alert--warning" style={{ marginBottom: 12 }}>
          <div>
            <strong>Esta vistoria foi corrigida por outra pessoa enquanto você editava.</strong>
            <p>
              Nada foi gravado e o seu preenchimento continua aqui.{" "}
              <button type="button" className="pat-link" onClick={onReload}>
                Recarregar a vistoria
              </button>{" "}
              e refaça a correção sobre a versão nova.
            </p>
          </div>
        </div>
      ) : null}
      <p style={dialogText}>
        Você está corrigindo a <b>{`versão ${current.version}`}</b> (vigente). Ela continua consultável depois da correção, e a nova versão leva o seu motivo. Placa, lacre e
        assinatura não se corrigem aqui.
      </p>
      <div style={formGrid}>
        {INSPECTION_CORRECTION_FIELDS.map((field) => (
          <label key={field.key} className="ui-field" style={field.wide ? { gridColumn: "1 / -1" } : undefined}>
            <span>{field.label}</span>
            <input
              className="ui-input"
              value={values[field.key]}
              data-campo={field.key}
              onChange={(event) => setValues((prev) => ({ ...prev, [field.key]: event.target.value }))}
            />
          </label>
        ))}
      </div>
      <CorrectionReasonField id="motivo-correcao-vistoria" value={reason} onChange={setReason} placeholder="Ex.: hodômetro digitado errado" />
      {error ? (
        <div role="alert" style={{ marginTop: 10 }}>
          <Alert title="Não foi possível salvar" tone="danger">
            {error}
          </Alert>
        </div>
      ) : null}
      <div style={dialogFooter}>
        <span style={{ ...legendStyle, marginRight: "auto" }}>
          {changedCount === 0 ? "Nenhum campo alterado ainda." : `${changedCount} ${changedCount === 1 ? "campo alterado" : "campos alterados"}.`}
        </span>
        <Button type="button" variant="secondary" onClick={onClose}>
          Voltar
        </Button>
        <Button type="button" onClick={() => void submit()} disabled={busy || stale}>
          {busy ? "Salvando…" : `Salvar como versão ${current.version + 1}`}
        </Button>
      </div>
    </Modal>
  );
}
