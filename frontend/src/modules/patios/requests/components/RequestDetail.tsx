import { isRemovalTextBlank } from "../../../../../../src/modules/authority/authority-removal-text";
import { Check, Combine, Info, Save } from "lucide-react";
import type { ReactNode } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";

import { StatePanel } from "../../../../components/patterns";
import { CepField, useCepFill } from "../../../../components/patterns/CepField";
import { Alert, Button, Input, Select, Skeleton } from "../../../../components/ui";
import { ApiError } from "../../../../services/api/client";
import { formatDateTime } from "../../processes/processes.adapter";
import { actionMessage, contentEntries, formOf, missingIn, PENDING_LABELS, reasonOf, triagePatch } from "../requests.adapter";
import { acceptRemoval, getRemoval, getRemovalOptions, saveTriage } from "../requests.service";
import type { RemovalDetail, RemovalItem, RemovalOptions, RequestsApiContext, TriageForm } from "../requests.types";
import { MergeRequestModal } from "./MergeRequestModal";
import { RemovalPhotos } from "./RemovalPhotos";

export type TriageEdits = Partial<TriageForm> & {
  readonly baseVersion?: string;
};

type Load = { readonly detail: RemovalDetail; readonly options: RemovalOptions | null; readonly optionsFailed: boolean };
type Message = { readonly tone: "info" | "warning" | "danger"; readonly title: string; readonly text: string };

const columnsStyle = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: "var(--space-12)", alignItems: "start" } as const;

/** O detalhe que abre embaixo da linha: o que chegou, o que foi juntado e a triagem. O que a pessoa digita fica com a lista. */
export function RequestDetail({
  item,
  context,
  canReceive,
  canOpenWorkOrder,
  edits,
  onEdits,
  onChanged,
  onConflict,
}: {
  readonly item: RemovalItem;
  readonly context: RequestsApiContext;
  readonly canReceive: boolean;
  readonly canOpenWorkOrder: boolean;
  readonly edits: TriageEdits;
  readonly onEdits: (update: (current: TriageEdits) => TriageEdits) => void;
  /** A fila mudou; `notice` aparece acima da lista (a linha pode sair do filtro). */
  readonly onChanged: (notice?: string) => void;
  /** O servidor respondeu 409: quem mostra a lista repete a explicação fora da linha, que pode sair da fila. */
  readonly onConflict?: (explanation: string) => void;
}) {
  const cepFill = useCepFill();
  const [load, setLoad] = useState<Load | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [message, setMessage] = useState<Message | null>(null);
  const [busy, setBusy] = useState<"save" | "accept" | null>(null);
  const [merging, setMerging] = useState(false);
  const alive = useRef(true);
  const opened = useRef(false);
  const changed = useRef(onChanged);
  changed.current = onChanged;

  const reload = useCallback(async () => {
    try {
      const detail = await getRemoval(context, item.id);
      let options: RemovalOptions | null = null;
      let optionsFailed = false;
      if (canReceive && detail.status === "OPEN") {
        options = await getRemovalOptions(context, item.id).catch(() => {
          optionsFailed = true;
          return null;
        });
      }
      if (!alive.current) return;
      setLoad({ detail, options, optionsFailed });
      setFailed(null);
      // Abrir o pedido tira a marca de informação nova no servidor: a fila precisa ser relida.
      if (!opened.current && item.hasNewInfo && canReceive) changed.current();
      opened.current = true;
    } catch (error) {
      if (!alive.current) return;
      if (error instanceof ApiError && [401, 403, 404].includes(error.status)) {
        setLoad(null);
      }
      setFailed(actionMessage(error));
    }
  }, [context, item.id, item.hasNewInfo, canReceive]);

  useEffect(() => {
    alive.current = true;
    void reload();
    return () => {
      alive.current = false;
    };
    // Só na abertura: recarregar sozinho trocaria a versão que protege contra gravar por cima de outra pessoa.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item.id]);

  if (failed) {
    return (
      <StatePanel tone="error" embedded title="Não foi possível abrir o pedido" detail={failed} actions={<Button type="button" size="sm" variant="secondary" onClick={() => void reload()}>Tentar novamente</Button>} />
    );
  }
  if (!load) return <Skeleton lines={4} />;

  const { detail, options, optionsFailed } = load;
  const open = detail.status === "OPEN" && !detail.mergedIntoId;
  const editable = canReceive && open && detail.workOrderId === null;
  const base = formOf(detail, options);
  const { baseVersion, ...changedFields } = edits;
  const draftChanged = baseVersion !== undefined && baseVersion !== detail.updatedAt;
  const versionReady = Number.isFinite(Date.parse(detail.updatedAt));
  const form: TriageForm = { ...base, ...changedFields };
  const patch = editable && versionReady && !draftChanged ? triagePatch(base, form, baseVersion ?? detail.updatedAt) : null;
  const blocked = busy !== null || !versionReady || draftChanged;
  // Pedido que já nasceu com OS é aceito como está.
  const missing = editable ? missingIn(form) : [];
  const set = (key: keyof TriageForm) => (value: string) => {
    // Atualização funcional: o CEP grava endereço, cidade e UF em seguida, e nenhuma gravação pode apagar a outra.
    onEdits((current) => ({
      ...current,
      baseVersion: current.baseVersion ?? detail.updatedAt,
      [key]: value,
    }));
    setMessage(null);
  };

  async function run(kind: "save" | "accept") {
    if (blocked) return;
    setBusy(kind);
    setMessage(null);
    let saved = false;
    try {
      let current = detail;
      if (patch) {
        current = await saveTriage(context, detail.id, patch);
        if (!alive.current) return;
        saved = true;
        onEdits(() => ({}));
        setLoad({ detail: current, options, optionsFailed });
      }
      if (kind === "accept") {
        const accepted = await acceptRemoval(context, detail.id, current.updatedAt);
        if (!alive.current) return;
        setLoad({ detail: accepted, options: null, optionsFailed: false });
        onChanged(`Pedido aceito${accepted.plate ? ` (placa ${accepted.plate})` : ""}. A ordem de serviço foi criada.`);
      } else {
        setMessage({ tone: "info", title: "Alterações salvas", text: "Os dados do pedido foram gravados." });
        onChanged();
      }
    } catch (error) {
      if (!alive.current) return;
      const reason = reasonOf(error);
      const text = actionMessage(error);
      setMessage({
        tone: reason === "request_changed" ? "warning" : "danger",
        title: saved ? "Dados salvos, mas o pedido não foi aceito" : kind === "save" ? "Não foi possível salvar" : "Não foi possível aceitar",
        text,
      });
      const conflict = error instanceof ApiError && error.status === 409;
      if (conflict) onConflict?.(text);
      // Versão velha ou estado que mudou: relê sem apagar o que foi digitado.
      if (conflict || reason === "request_changed" || reason === "call_already_received" || reason === "call_has_work_order" || reason === "triage_incomplete") {
        await reload();
        if (alive.current) onChanged();
      }
    } finally {
      if (alive.current) setBusy(null);
    }
  }

  const fieldProps = (key: keyof TriageForm, label: string, pending?: keyof typeof PENDING_LABELS) => {
    const lacking = pending !== undefined && missing.includes(pending);
    return {
      label: lacking ? `${label} · falta` : label,
      "aria-invalid": lacking || undefined,
      style: lacking ? { borderColor: "var(--color-status-warning)", background: "color-mix(in srgb, var(--color-status-warning) 8%, var(--surface-panel))" } : undefined,
      value: form[key],
      disabled: blocked,
    };
  };

  return (
    <div className="pat-ab-detail-content" onClick={(event) => event.stopPropagation()}>
      <div style={columnsStyle}>
        <Block title="O que o órgão informou">
          <Field label="Órgão" value={[detail.authorityName, detail.authorityUnitName].filter(Boolean).join(" · ")} />
          <Field label="Agente" value={[detail.requester.agentName, detail.requester.registrationNumber].filter(Boolean).join(" · ")} />
          {detail.original ? contentEntries(detail.original).map((entry) => <Field key={entry.label} label={entry.label} value={entry.truncated ? `${entry.value}… (texto cortado)` : entry.value} />) : null}
          {!detail.original ? <Field label="Fundamento legal" value={detail.legalBasis} /> : null}
        </Block>
        <Block title="Pedido">
          <Field label="Recebido em" value={formatDateTime(detail.requestedAt)} />
          <Field label="Local" value={[detail.address ?? detail.locationNote, detail.city, detail.state].filter(Boolean).join(", ")} />
          {detail.receivedAt ? <Field label="Aceito em" value={formatDateTime(detail.receivedAt)} /> : null}
          {!open || !canReceive || !editable ? (
            <>
              <Field label="Pátio" value={detail.yardName} />
              <Field label="Serviço" value={detail.serviceName} />
              <Field label="Proprietário" value={detail.ownerName} />
              <Field label="Veículo" value={[detail.plate, detail.vehicleModel, detail.vehicleColor].filter(Boolean).join(" · ")} />
            </>
          ) : null}
          {detail.workOrderId && canOpenWorkOrder ? (
            <Link className="pat-link" to={`/work-orders/${detail.workOrderId}`}>Abrir a ordem de serviço</Link>
          ) : null}
        </Block>
        {detail.joined.length > 0 || detail.joinedHiddenCount > 0 ? (
          <Block title="Informações juntadas">
            {detail.joined.map((entry) => (
              <div key={entry.id} style={{ borderLeft: "3px solid var(--border-subtle)", paddingLeft: 8 }}>
                <p style={{ margin: 0, fontSize: "var(--text-xs)", color: "var(--text-secondary)", fontWeight: 700 }}>
                  {[entry.authorityName, entry.receivedAt ? formatDateTime(entry.receivedAt) : null].filter(Boolean).join(" · ") || "Informação juntada"}
                </p>
                {contentEntries(entry).map((field) => <Field key={field.label} label={field.label} value={field.value} />)}
              </div>
            ))}
            {detail.joinedHiddenCount > 0 ? (
              <p role="note" style={{ margin: 0, display: "flex", gap: 6, alignItems: "flex-start", fontSize: "var(--text-sm)" }}>
                <Info size={14} aria-hidden="true" />
                <span>
                  Há informação de outro pátio ({detail.joinedHiddenCount}). Ela não aparece para o seu acesso.
                </span>
              </p>
            ) : null}
          </Block>
        ) : null}
      </div>

      {canReceive ? <RemovalPhotos key={detail.id} context={context} requestId={detail.id} /> : null}

      {message ? (
        <div role={message.tone === "info" ? "status" : "alert"}>
          <Alert tone={message.tone} title={message.title}>{message.text}</Alert>
        </div>
      ) : null}
      {draftChanged ? (
        <div role="alert">
          <Alert tone="warning" title="O pedido mudou enquanto você editava">
            O rascunho foi mantido para conferência. Descarte-o para ver os dados atuais e fazer a correção novamente.
          </Alert>
          <Button type="button" variant="secondary" size="sm" onClick={() => {
            onEdits(() => ({}));
            setMessage(null);
          }}>Descartar rascunho</Button>
        </div>
      ) : null}
      {open && canReceive && !versionReady ? (
        <Alert tone="warning" title="Não foi possível conferir a atualização do pedido">
          Reabra o pedido antes de alterar os dados ou aceitar.
        </Alert>
      ) : null}
      {optionsFailed ? <Alert tone="warning" title="Pátios e serviços não carregaram">Feche e abra o pedido para tentar de novo.</Alert> : null}

      {editable ? (
        <section aria-label="Triagem do pedido">
          <h3 style={{ margin: "0 0 8px", fontSize: "var(--text-sm)" }}>Triagem</h3>
          {missing.length > 0 ? (
            <p data-testid="faltando" style={{ margin: "0 0 8px", fontSize: "var(--text-sm)", color: "var(--color-status-warning)", fontWeight: 700 }}>
              Falta para aceitar: {missing.map((field) => PENDING_LABELS[field]).join(", ")}.
            </p>
          ) : null}
          <div style={{ ...columnsStyle, gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))" }}>
            <Select {...fieldProps("yardId", "Pátio", "yard")} onChange={(event) => set("yardId")(event.target.value)}>
              <option value="">Escolha o pátio</option>
              {(options?.yards ?? []).map((yard) => <option key={yard.id} value={yard.id}>{yard.name}</option>)}
            </Select>
            <Select {...fieldProps("serviceCatalogId", "Serviço", "service")} onChange={(event) => set("serviceCatalogId")(event.target.value)}>
              <option value="">Escolha o serviço</option>
              {(options?.services ?? []).map((service) => <option key={service.id} value={service.id}>{service.name}</option>)}
            </Select>
            <Input {...fieldProps("plate", "Placa", "plate")} maxLength={10} onChange={(event) => set("plate")(event.target.value.toUpperCase())} />
            <Input {...fieldProps("ownerName", "Proprietário", "owner_name")} maxLength={160} onChange={(event) => set("ownerName")(event.target.value)} />
            <Input {...fieldProps("vehicleModel", "Modelo", "vehicle_model")} maxLength={60} onChange={(event) => set("vehicleModel")(event.target.value)} />
            <Input {...fieldProps("vehicleColor", "Cor", "vehicle_color")} maxLength={30} onChange={(event) => set("vehicleColor")(event.target.value)} />
            <CepField
              label="CEP (preenche o endereço)"
              context={context}
              disabled={blocked}
              line={{ value: form.address, onChange: set("address") }}
              onFound={(found) => {
                set("city")(cepFill("city", form.city, found.cidade));
                set("state")(cepFill("state", form.state, found.uf));
              }}
            />
            <Input {...fieldProps("address", "Endereço da remoção")} maxLength={500} onChange={(event) => set("address")(event.target.value)} />
            <Input {...fieldProps("city", "Cidade")} maxLength={80} onChange={(event) => set("city")(event.target.value)} />
            <Input {...fieldProps("state", "UF")} maxLength={2} onChange={(event) => set("state")(event.target.value.toUpperCase())} />
          </div>
          {isRemovalTextBlank(form.address) && isRemovalTextBlank(detail.locationNote) && (detail.latitude === null || detail.longitude === null) ? (
            <p style={{ margin: "8px 0 0", fontSize: "var(--text-xs)", color: "var(--text-secondary)" }}>Sem local informado. Não impede o aceite.</p>
          ) : null}
        </section>
      ) : null}

      {canReceive && open ? (
        <div className="pat-ab-detail-actions">
          {editable ? (
            <Button type="button" variant="secondary" size="sm" disabled={!patch || blocked} onClick={() => void run("save")}>
              <Save size={14} aria-hidden /> {busy === "save" ? "Salvando…" : "Salvar"}
            </Button>
          ) : null}
          <Button type="button" size="sm" disabled={missing.length > 0 || blocked} title={missing.length > 0 ? "Complete os campos destacados para aceitar." : undefined} onClick={() => void run("accept")}>
            <Check size={14} aria-hidden /> {busy === "accept" ? "Aceitando…" : "Aceitar pedido"}
          </Button>
          {editable ? (
            <Button type="button" variant="secondary" size="sm" disabled={blocked} onClick={() => setMerging(true)}>
              <Combine size={14} aria-hidden /> Juntar com outro pedido
            </Button>
          ) : null}
        </div>
      ) : null}
      {merging ? (
        <MergeRequestModal
          origin={detail}
          context={context}
          onClose={() => setMerging(false)}
          onDone={(target) => {
            setMerging(false);
            onEdits(() => ({}));
            onChanged(`Pedido juntado ao outro pedido${target.plate ? ` da placa ${target.plate}` : ""}.`);
          }}
          onStale={() => {
            void reload();
            onChanged();
          }}
        />
      ) : null}
    </div>
  );
}

function Block({ title, children }: { readonly title: string; readonly children: ReactNode }) {
  return (
    <div className="pat-ab-detail-col" style={{ background: "var(--surface-panel)", border: "1px solid var(--border-subtle)", borderRadius: "var(--radius-8)", padding: "12px 14px" }}>
      <h3 style={{ margin: 0, fontSize: "var(--text-sm)" }}>{title}</h3>
      {children}
    </div>
  );
}

function Field({ label, value }: { readonly label: string; readonly value: string | null | undefined }) {
  return (
    <div className="pat-ab-detail-field">
      <span className="pat-ab-detail-label">{label}</span>
      <span className="pat-ab-detail-val">{value || "Não informado"}</span>
    </div>
  );
}
