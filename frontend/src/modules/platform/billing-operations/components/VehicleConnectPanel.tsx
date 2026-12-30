import { useState, type FormEvent } from "react";

import { DenseTable } from "../../../../components/dense-list/DenseTable";
import type { DenseColumn } from "../../../../components/dense-list/types";
import { KpiStatCard, PageHeader } from "../../../../components/patterns";
import { percentText as percentage } from "../billing-ops.money";
import { DialogFrame } from "./dialog.shared";
import {
  approveVehicleRate, probeVehicleConfiguration, publishVehicleRate, saveVehicleRate,
  type VehicleConfiguration, type VehicleEnvironment, type VehicleRate,
} from "../vehicle-collection.service";

const methodLabel = { pix: "Pix", boleto: "Boleto", credit: "Crédito", debit: "Débito" };
const rateStatus = { DRAFT: "Rascunho", ACTIVE: "Vigente", ARCHIVED: "Encerrado" };
const dateTime = new Intl.DateTimeFormat("pt-BR", {
  dateStyle: "short", timeStyle: "short", timeZone: "America/Sao_Paulo",
});
const date = (value: string | null) => value ? dateTime.format(new Date(value)) : "—";
const rateColumns = (): DenseColumn<VehicleRate>[] => [
  { key: "version", header: "Versão", render: (row) => row.version, width: "16%" },
  { key: "percent", header: "Percentual", render: (row) => percentage(row.rate_percent), width: "24%" },
  { key: "status", header: "Situação", render: (row) => rateStatus[row.status] },
  { key: "effective", header: "Início", render: (row) => date(row.effective_from) },
];

type Change = { kind: "draft" } | { kind: "approve" | "publish"; rate: VehicleRate };

function RateDialog({ change, tenantId, onClose, onSave }: {
  change: Change;
  tenantId: string;
  onClose: () => void;
  onSave: () => void;
}) {
  const [percent, setPercent] = useState("");
  const [reason, setReason] = useState("");
  const [reference, setReference] = useState("");
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [actionId] = useState(() => crypto.randomUUID());
  const title = change.kind === "draft" ? "Novo percentual" : change.kind === "approve" ? "Aprovar contrato" : "Publicar percentual";
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setError(false);
    setBusy(true);
    try {
      if (change.kind === "draft") await saveVehicleRate(tenantId, { percent: percent.replace(",", "."), reason: reason.trim(), actionId });
      else if (change.kind === "approve") await approveVehicleRate(tenantId, change.rate.id, { reason: reason.trim(), reference: reference.trim(), actionId });
      else await publishVehicleRate(tenantId, change.rate.id, { reason: reason.trim(), actionId });
      onSave();
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <DialogFrame title={title} onClose={onClose} size="lg" busy={busy} footer={<>
      <button type="button" className="pat-btn" onClick={onClose} disabled={busy}>Cancelar</button>
      <button type="submit" className="pat-btn pat-btn--primary" form="vehicle-rate-edit" disabled={busy}>{busy ? "Salvando…" : title}</button>
    </>}>
      <form id="vehicle-rate-edit" onSubmit={(event) => void submit(event)}>
        <div className="vehicle-rate-fields">
          {change.kind === "draft" ? <label>Percentual (%)<input className="ui-input" required data-autofoco inputMode="decimal" pattern="[0-9]{1,3}([,.][0-9]{1,6})?"
            value={percent} onChange={(event) => setPercent(event.target.value)} /></label> :
            <div><span>Percentual</span><p>{percentage(change.rate.rate_percent)}</p></div>}
          {change.kind === "approve" ? <label>Referência do contrato<input className="ui-input" required maxLength={200} value={reference}
            onChange={(event) => setReference(event.target.value)} /></label> :
            <div><span>Início</span><p>{change.kind === "publish" ? "Na publicação" : "A definir na publicação"}</p></div>}
          <label>Motivo<input className="ui-input" required maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} /></label>
        </div>
        {error ? <p role="alert">A mudança não foi concluída. Confira os dados ou tente novamente.</p> : null}

      </form>
    </DialogFrame>
  );
}

export function VehicleConnectPanel({ configuration, tenantId, organization, onEnvironment, onReread, toolbar, actions }: {
  configuration: VehicleConfiguration;
  tenantId: string;
  organization: string;
  onEnvironment: (environment: VehicleEnvironment) => void;
  onReread: () => void;
  toolbar?: React.ReactNode;
  actions?: React.ReactNode;
}) {
  const [expanded, setExpanded] = useState<string | null>(null);
  const [change, setChange] = useState<Change | null>(null);
  const [probing, setProbing] = useState(false);
  const [probeResult, setProbeResult] = useState<"confirmed" | "refused" | null>(null);
  const { active_rate: activeRate, credential, binding } = configuration;

  async function probe() {
    setProbing(true);
    try {
      const result = await probeVehicleConfiguration(tenantId, configuration.environment);
      setProbeResult(result.ok ? "confirmed" : "refused");
      onReread();
    } catch {
      setProbeResult("refused");
    } finally {
      setProbing(false);
    }
  }

  return (
    <section className="cb-view vehicle-collection-page">
      <PageHeader kicker="COBRANÇA" title="Pagamento de veículos" subtitle={organization}
        actions={<>{actions}<button type="button" className="pat-btn pat-btn--primary" onClick={() => setChange({ kind: "draft" })}>Novo percentual</button></>} />
      <div className="pat-kpi-row pat-kpi-row--4">
        <KpiStatCard label="Percentual vigente" value={activeRate ? percentage(activeRate.rate_percent) : "—"} />
        <KpiStatCard label="Chave de acesso" value={credential?.mask ?? "Pendente"} hint={credential ? date(credential.installed_at) : undefined} />
        <KpiStatCard label="Conta da empresa" value={binding?.status === "confirmed" ? "Confirmada" : binding ? "Revogada" : "Pendente"} hint={binding?.account_mask} />
        <KpiStatCard label="Cobrança direta" value={configuration.methods.some(({ enabled }) => enabled) ? "Ligada" : "Desligada"} />
      </div>
      <div className="cb-panel">
        <div className="cb-panel__toolbar">
          <h2 className="cb-card__title">Meios de pagamento</h2>
          <label>Ambiente{" "}<select className="ui-input" value={configuration.environment} onChange={(event) => onEnvironment(event.target.value === "live" ? "live" : "test")}>
            <option value="test">Teste</option><option value="live">Produção</option>
          </select></label>
          {configuration.connection_test_available ? <button type="button" className="pat-btn" disabled={probing} onClick={() => void probe()}>
            {probing ? "Testando…" : "Testar conexão"}
          </button> : null}
        </div>
        <dl className="vehicle-collection-methods">
          {configuration.methods.map((method) => <div key={method.method}><dt>{methodLabel[method.method]}</dt>
            <dd>{method.enabled ? "Ligado" : method.capable ? "Apto · desligado" : "Desligado"}</dd></div>)}
        </dl>
        {probeResult ? <div role="status">{probeResult === "confirmed" ? "Conexão confirmada." : "A conexão não pôde ser confirmada."}</div> : null}
      </div>
      <div className="cb-panel">
        <div className="cb-panel__toolbar">
          <h2 className="cb-card__title">Histórico de percentuais</h2>
          {toolbar}
        </div>
        {configuration.rate_versions.length ? <DenseTable columns={rateColumns()} rows={configuration.rate_versions}
          keyForRow={(row) => row.id} sort={null} onSort={() => {}} expandedKey={expanded}
          onRowClick={(row) => setExpanded(row.id === expanded ? null : row.id)}
          renderDetail={(row) => <div>
            <dl className="pat-ab-detail-grid">
              <div><dt>Percentual</dt><dd>{percentage(row.rate_percent)}</dd></div>
              <div><dt>Início</dt><dd>{date(row.effective_from)}</dd></div>
              <div><dt>Contrato</dt><dd>{row.contract_approval_present ? "Aprovado" : "Sem aprovação"}</dd></div>
            </dl>
            {row.status === "DRAFT" ? <div className="pat-ab-detail-actions">
              {!row.contract_approval_present && Number(row.rate_percent) > 0 ?
                <button type="button" className="pat-btn" onClick={() => setChange({ kind: "approve", rate: row })}>Aprovar contrato</button> :
                <button type="button" className="pat-btn" onClick={() => setChange({ kind: "publish", rate: row })}>Publicar</button>}
            </div> : null}
          </div>} /> : <p className="cb-state__detail" role="status">Nenhum percentual cadastrado.</p>}
      </div>
      {change ? <RateDialog key={change.kind === "draft" ? "novo" : `${change.kind}:${change.rate.id}`} change={change} tenantId={tenantId} onClose={() => setChange(null)} onSave={() => { setChange(null); onReread(); }} /> : null}
    </section>
  );
}
