import { CheckCircle2, CircleDashed, FileCheck2, Plus, TriangleAlert } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useSearchParams } from "react-router-dom";

import { DenseTable, type DenseColumn } from "../../../../components/dense-list";
import { DetailProp, FilterChip, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction } from "../../../../components/patterns";
import { Button, Card, Chip, Select, Skeleton } from "../../../../components/ui";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { ChargeLinkDetail } from "../components/ChargeLinkDetail";
import { FiscalRecordModal } from "../components/FiscalRecordModal";
import { MunicipalEvidenceModal } from "../components/MunicipalEvidenceModal";
import { PublishClassificationModal } from "../components/PublishClassificationModal";
import { businessDay, chargeKind, chargeName, cityLabel, documentLabel, LINK_STATUS, linkReason, period, serviceName, STATUS_LABEL } from "../fiscal-configuration.labels";
import type { ChargeServiceEntry, FiscalRecordKind, IssuerSetting, LinkStatus, ServiceClassification, TaxRule } from "../fiscal-configuration.types";
import { useFiscalConfiguration, useYardChargeLinks } from "../useFiscalConfiguration";

// F19 — Configurações → Financeiro: qual serviço fiscal cada pátio usa em cada cobrança, a fonte oficial do município e a
// publicação da classificação. Tela própria (`fiscal_config:manage`), fora dos parâmetros gerais. Tela-modelo:
// `modules/registry/financial-classifications/pages/FinancialClassificationsPage.tsx`.

type Tab = "links" | "classifications" | "rules" | "issuers";
const TABS: readonly { readonly key: Tab; readonly label: string }[] = [
  { key: "links", label: "Serviço por cobrança" },
  { key: "classifications", label: "Classificações de serviço" },
  { key: "rules", label: "Regras de imposto" },
  { key: "issuers", label: "Emissor" },
];
const CREATE: Partial<Record<Tab, { readonly kind: FiscalRecordKind; readonly label: string }>> = {
  classifications: { kind: "classification", label: "Nova classificação" },
  rules: { kind: "rule", label: "Nova regra" },
  issuers: { kind: "issuer", label: "Novo emissor" },
};
const LEVEL_LABEL = { MUNICIPAL: "Municipal", STATE: "Estadual", FEDERAL: "Federal" } as const;
const entryKey = (entry: ChargeServiceEntry) => `${entry.kind}:${entry.serviceCatalogId ?? ""}`;

function Header({ actions }: { readonly actions?: ReactNode }) {
  return <PageHeader kicker="CONFIGURAÇÕES · FINANCEIRO" title="Configuração fiscal" subtitle="Qual serviço fiscal cada pátio usa para emitir a nota de cada cobrança." actions={actions} />;
}

export function FiscalConfigurationPage() {
  const { can } = usePermissions();
  if (!can("fiscal_config:manage")) {
    return (
      <section className="page-stack work-orders-page" data-screen="fiscal-configuration">
        <Header />
        <StatePanel tone="forbidden" title="Acesso não permitido" detail="O seu perfil não configura as notas de serviço desta organização." />
      </section>
    );
  }
  return <Screen />;
}

function Screen() {
  const model = useFiscalConfiguration();
  // Trocou a organização, a tela inteira recomeça: aba, pátio, filtro, linha aberta e janela eram da anterior.
  return <Content key={model.organization} model={model} />;
}

function Content({ model }: { readonly model: ReturnType<typeof useFiscalConfiguration> }) {
  const { context, configuration, branches, cities } = model;
  const { data, failure } = configuration;
  const [tab, setTab] = useState<Tab>("links");
  // O atalho do aviso de emissão chega com o pátio da cobrança; pátio fora do alcance cai no primeiro da lista.
  const [search] = useSearchParams();
  const [chosenYard, setChosenYard] = useState<string | null>(() => search.get("patio"));
  const [linkFilter, setLinkFilter] = useState<LinkStatus | null>(null);
  const [onlyPublishable, setOnlyPublishable] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [creating, setCreating] = useState<FiscalRecordKind | null>(null);
  const [evidenceId, setEvidenceId] = useState<string | null>(null);
  const [publishingId, setPublishingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const yards = data?.yards ?? [];
  const yard = yards.find((item) => item.id === chosenYard) ?? yards.find((item) => item.active) ?? yards[0] ?? null;
  const links = useYardChargeLinks(yard?.id ?? null);

  function openTab(next: Tab, publishable = false) {
    setTab(next);
    setExpanded(null);
    setLinkFilter(null);
    setOnlyPublishable(publishable);
    setNotice(null);
  }
  const toggle = (key: string) => setExpanded((open) => (open === key ? null : key));
  async function saved(message: string) {
    setCreating(null);
    setEvidenceId(null);
    setPublishingId(null);
    setNotice(message);
    await Promise.all([configuration.refresh(), links.refresh()]);
  }

  if (failure === "forbidden") {
    return <Shell><StatePanel tone="forbidden" title="Acesso não permitido" detail="O seu acesso não inclui a configuração fiscal desta organização." /></Shell>;
  }
  if (!data) {
    return (
      <Shell>
        {failure ? (
          <StatePanel tone="error" title="Não foi possível carregar a configuração fiscal" detail="Nada foi alterado. Tente de novo em instantes." actions={<StatePanelAction label="Tentar novamente" onClick={() => void configuration.refresh()} />} />
        ) : (
          <Card><Skeleton lines={8} /></Card>
        )}
      </Shell>
    );
  }

  const branchName = (item: ServiceClassification) => (item.allBranches || !item.branchId ? "Toda a organização" : (branches.find((branch) => branch.id === item.branchId)?.name ?? "Uma filial"));
  const yardName = (id: string | null) => yards.find((item) => item.id === id)?.name ?? "Outro pátio";
  const classificationOf = (entry: ChargeServiceEntry) =>
    entry.classificationId ? (entry.options.find((option) => option.id === entry.classificationId) ?? data.classifications.find((item) => item.id === entry.classificationId) ?? null) : null;
  // A organização não tem lista de grupos: o grupo só é oferecido quando a configuração já traz um único.
  const groups = [...new Set([...data.taxRules, ...data.issuerSettings].map((item) => item.economicGroupId).filter((id): id is string => Boolean(id)))];
  const entries = links.data?.entries ?? [];
  const count = (status: LinkStatus) => (links.data ? entries.filter((entry) => entry.status === status).length : "—");
  const publishable = data.classifications.filter((item) => item.canActivate);
  const pickFilter = (status: LinkStatus) => {
    const active = tab === "links" && linkFilter === status;
    openTab("links");
    setLinkFilter(active ? null : status);
  };
  const evidence = data.classifications.find((item) => item.id === evidenceId) ?? null;
  const publishing = data.classifications.find((item) => item.id === publishingId) ?? null;
  const create = CREATE[tab];

  function linksTab() {
    if (yards.length === 0) return <Card><StatePanel tone="empty" embedded title="Nenhum pátio para configurar" detail="O seu acesso não inclui um pátio desta organização, ou ainda não há pátio cadastrado." /></Card>;
    const rows = linkFilter ? entries.filter((entry) => entry.status === linkFilter) : entries;
    const columns: readonly DenseColumn<ChargeServiceEntry>[] = [
      { key: "charge", header: "Cobrança", width: "20%", render: (entry) => <strong>{chargeName(entry)}</strong> },
      { key: "kind", header: "Tipo", width: "15%", render: chargeKind },
      { key: "service", header: "Serviço fiscal", width: "21%", render: (entry) => { const current = classificationOf(entry); return current ? serviceName(current) : "Nenhum"; } },
      { key: "city", header: "Município", width: "15%", render: (entry) => { const current = classificationOf(entry); return current ? cityLabel(current.serviceMunicipalityCode, cities) : "—"; } },
      { key: "code", header: "Código municipal", width: "13%", render: (entry) => classificationOf(entry)?.municipalServiceCode ?? "—" },
      { key: "status", header: "Situação", width: "16%", render: (entry) => <Chip tone={LINK_STATUS[entry.status].tone}>{LINK_STATUS[entry.status].label}</Chip> },
    ];
    return (
      <Card title="Serviço fiscal de cada cobrança">
        <div className="fiscal-config-yard">
          <Select label="Pátio" value={yard?.id ?? ""} onChange={(event) => { setChosenYard(event.target.value); setExpanded(null); setLinkFilter(null); setNotice(null); }}>
            {yards.map((item) => <option key={item.id} value={item.id}>{item.active ? item.name : `${item.name} (inativo)`}</option>)}
          </Select>
          <span className="fiscal-config-note">Município do pátio: <strong>{cityLabel(yard?.cityIbgeCode ?? null, cities)}</strong></span>
        </div>
        <FilterChip label={linkFilter ? LINK_STATUS[linkFilter].label : null} onClear={() => setLinkFilter(null)} />
        {links.data ? (
          rows.length > 0 ? (
            <div className="fiscal-config-scroll">
              <DenseTable
                rows={rows} keyForRow={entryKey} columns={columns} sort={null} onSort={() => undefined}
                expandedKey={expanded} onRowClick={(entry) => toggle(entryKey(entry))}
                cellTitle={(entry, column) => { const current = classificationOf(entry); return column === "charge" ? chargeName(entry) : column === "service" && current ? serviceName(current) : column === "kind" ? chargeKind(entry) : column === "city" && current ? cityLabel(current.serviceMunicipalityCode, cities) : column === "status" ? (linkReason(entry.reason) ?? undefined) : undefined; }}
                renderDetail={(entry) => (
                  <ChargeLinkDetail
                    key={`${yard!.id}:${entryKey(entry)}:${entry.classificationId ?? ""}`}
                    context={context} yard={yard!} entry={entry} current={classificationOf(entry)} cities={cities}
                    onSaved={saved} onOpenClassifications={() => openTab("classifications")}
                  />
                )}
              />
            </div>
          ) : (
            <StatePanel tone="empty" embedded title={linkFilter ? "Nenhuma cobrança nesta situação" : "Nenhuma cobrança para configurar"} detail={linkFilter ? "Tire o filtro para ver as outras cobranças deste pátio." : "Este pátio ainda não tem tipos de cobrança."} />
          )
        ) : links.failure ? (
          <StatePanel tone={links.failure} embedded title={links.failure === "forbidden" ? "Acesso não permitido" : "Não foi possível carregar as cobranças deste pátio"} detail={links.failure === "forbidden" ? "O seu acesso não inclui este pátio." : "Nada foi alterado. Tente de novo em instantes."} actions={links.failure === "error" ? <StatePanelAction label="Tentar novamente" onClick={() => void links.refresh()} /> : undefined} />
        ) : (
          <Skeleton lines={5} />
        )}
      </Card>
    );
  }

  function situation(item: { readonly status: ServiceClassification["status"]; readonly needsCompletion: boolean; readonly ambiguous?: boolean }) {
    const pending = [item.needsCompletion ? "incompleta" : null, item.ambiguous ? "repetida" : null].filter(Boolean).join(", ");
    return <Chip tone={pending ? "danger" : STATUS_LABEL[item.status].tone}>{STATUS_LABEL[item.status].label}{pending ? ` · ${pending}` : ""}</Chip>;
  }

  function list<T extends { readonly id: string }>(title: string, rows: readonly T[], columns: readonly DenseColumn<T>[], cellTitle: (row: T) => string, detail: (row: T) => ReactNode, empty: string, extra?: ReactNode) {
    return (
      <Card title={title} action={<span>{rows.length === 1 ? "1 registro" : `${rows.length} registros`}</span>}>
        {extra}
        {rows.length > 0 ? (
          <div className="fiscal-config-scroll">
            <DenseTable rows={rows} keyForRow={(row) => row.id} columns={columns} sort={null} onSort={() => undefined} expandedKey={expanded} onRowClick={(row) => toggle(row.id)} cellTitle={(row, column) => (column === "name" ? cellTitle(row) : undefined)} renderDetail={detail} />
          </div>
        ) : (
          <StatePanel tone="empty" embedded title={empty} detail={create ? `Use “${create.label}” para cadastrar.` : ""} />
        )}
      </Card>
    );
  }

  function classificationsTab() {
    const rows = onlyPublishable ? publishable : data!.classifications;
    return list<ServiceClassification>(
      "Classificações de serviço",
      rows,
      [
        { key: "name", header: "Serviço", width: "30%", render: (item) => <strong>{serviceName(item)}</strong> },
        { key: "city", header: "Município", width: "18%", render: (item) => cityLabel(item.serviceMunicipalityCode, cities) },
        { key: "code", header: "Código municipal", width: "15%", render: (item) => item.municipalServiceCode ?? "—" },
        { key: "source", header: "Fonte oficial", width: "14%", render: (item) => (item.municipalSourceRef ? "Registrada" : "Falta registrar") },
        { key: "status", header: "Situação", width: "23%", render: situation },
      ],
      serviceName,
      (item) => (
        <div className="pat-ab-detail-content">
          <div className="pat-ab-detail-grid pat-ab-detail-grid--2 fiscal-config-detail">
            <div className="pat-ab-detail-col">
              <DetailProp label="Vale para">{branchName(item)}</DetailProp>
              <DetailProp label="Vigência">{period(item)}</DetailProp>
              <DetailProp label="Tipo">{item.isCte ? "Serviço de transporte" : "Nota de serviço"}</DetailProp>
            </div>
            <div className="pat-ab-detail-col">
              <DetailProp label="Município">{cityLabel(item.serviceMunicipalityCode, cities)}</DetailProp>
              <DetailProp label="Fonte oficial">{item.municipalSourceRef?.startsWith("https://") ? <a href={item.municipalSourceRef} target="_blank" rel="noopener noreferrer">{item.municipalSourceRef}</a> : "Falta registrar"}</DetailProp>
              <DetailProp label="Publicada em">{item.approvedAt ? businessDay(item.approvedAt) : "—"}</DetailProp>
            </div>
          </div>
          {item.canRecordMunicipalEvidence || item.canActivate ? (
            <div className="pat-ab-detail-actions">
              {item.canActivate ? <Button type="button" size="sm" onClick={() => setPublishingId(item.id)}>Publicar</Button> : null}
              {item.canRecordMunicipalEvidence ? <Button type="button" size="sm" variant="secondary" onClick={() => setEvidenceId(item.id)}>{item.municipalSourceRef ? "Alterar fonte oficial" : "Registrar fonte oficial"}</Button> : null}
            </div>
          ) : null}
        </div>
      ),
      onlyPublishable ? "Nenhuma classificação pronta para publicar" : "Nenhuma classificação cadastrada",
      <FilterChip label={onlyPublishable ? "Prontas para publicar" : null} onClear={() => setOnlyPublishable(false)} />,
    );
  }

  const draftNote = <p className="fiscal-config-note">O cadastro novo entra como rascunho. A nota só usa o que está ativo, e a ativação ainda não é feita por esta tela.</p>;

  function rulesTab() {
    const rate = (item: TaxRule) => (item.ratePercent ? `${item.ratePercent.replace(".", ",")}%` : "—");
    const scope = (item: TaxRule) => (item.scopeType === "GROUP" ? "Grupo econômico" : yardName(item.yardId));
    return list<TaxRule>(
      "Regras de imposto",
      data!.taxRules,
      [
        { key: "name", header: "Imposto", width: "22%", render: (item) => <strong>{item.taxCode ?? "Sem código"}</strong> },
        { key: "level", header: "Esfera", width: "16%", render: (item) => LEVEL_LABEL[item.taxLevel] },
        { key: "rate", header: "Alíquota", width: "14%", align: "right", tabular: true, render: rate },
        { key: "scope", header: "Vale para", width: "26%", render: scope },
        { key: "status", header: "Situação", width: "22%", render: situation },
      ],
      (item) => item.taxCode ?? "Sem código",
      (item) => (
        <div className="pat-ab-detail-grid pat-ab-detail-grid--2 fiscal-config-detail">
          <div className="pat-ab-detail-col">
            <DetailProp label="Vale para">{scope(item)}</DetailProp>
            <DetailProp label="Vigência">{period(item)}</DetailProp>
            <DetailProp label="Regime">{item.regime ?? "—"}</DetailProp>
          </div>
          <div className="pat-ab-detail-col">
            <DetailProp label="Alíquota">{rate(item)}</DetailProp>
            <DetailProp label="Município de incidência">{cityLabel(item.incidenceMunicipalityCode, cities)}</DetailProp>
            <DetailProp label="Fonte da regra">{item.source ?? "—"}</DetailProp>
          </div>
        </div>
      ),
      "Nenhuma regra cadastrada",
      draftNote,
    );
  }

  function issuersTab() {
    const scope = (item: IssuerSetting) => (item.scopeType === "GROUP" ? "Grupo econômico" : "Toda a organização");
    return list<IssuerSetting>(
      "Emissor das notas",
      data!.issuerSettings,
      [
        { key: "name", header: "CNPJ", width: "28%", render: (item) => <strong>{documentLabel(item.issuerDocument)}</strong> },
        { key: "city", header: "Município", width: "24%", render: (item) => cityLabel(item.issuerMunicipalityCode, cities) },
        { key: "scope", header: "Vale para", width: "26%", render: scope },
        { key: "status", header: "Situação", width: "22%", render: (item) => situation(item) },
      ],
      (item) => documentLabel(item.issuerDocument),
      (item) => (
        <div className="pat-ab-detail-grid pat-ab-detail-grid--2 fiscal-config-detail">
          <div className="pat-ab-detail-col"><DetailProp label="Vale para">{scope(item)}</DetailProp><DetailProp label="Vigência">{period(item)}</DetailProp></div>
          <div className="pat-ab-detail-col"><DetailProp label="Município">{cityLabel(item.issuerMunicipalityCode, cities)}</DetailProp><DetailProp label="Certificado">{item.needsCompletion ? "Cadastro incompleto" : "Informado"}</DetailProp></div>
        </div>
      ),
      "Nenhum emissor cadastrado",
      draftNote,
    );
  }

  return (
    <Shell actions={create ? <Button type="button" onClick={() => setCreating(create.kind)}><Plus size={16} aria-hidden /> {create.label}</Button> : null}>
      {failure || (links.data && links.failure) ? <StaleDataBanner lastUpdatedAt={configuration.lastUpdatedAt} onRetry={() => void Promise.all([configuration.refresh(), links.refresh()])} /> : null}
      {notice ? <div role="status" className="pat-banner fiscal-config-saved"><CheckCircle2 size={14} aria-hidden /> <span>{notice}</span></div> : null}

      <div className="pat-kpi-row pat-kpi-row--patios">
        <KpiStatCard icon={CheckCircle2} iconColor="var(--color-status-success)" iconBg="color-mix(in srgb, var(--color-status-success) 12%, var(--surface-panel))" value={count("linked")} label="Cobranças prontas" hint={yard?.name} pressed={tab === "links" && linkFilter === "linked"} onClick={() => pickFilter("linked")} />
        <KpiStatCard icon={CircleDashed} iconColor="var(--color-status-warning)" iconBg="color-mix(in srgb, var(--color-status-warning) 12%, var(--surface-panel))" value={count("unlinked")} label="Falta escolher o serviço" hint={yard?.name} pressed={tab === "links" && linkFilter === "unlinked"} onClick={() => pickFilter("unlinked")} />
        <KpiStatCard icon={TriangleAlert} iconColor="var(--color-status-danger)" iconBg="color-mix(in srgb, var(--color-status-danger) 12%, var(--surface-panel))" value={count("invalidated")} label="Precisam de correção" hint={yard?.name} pressed={tab === "links" && linkFilter === "invalidated"} onClick={() => pickFilter("invalidated")} />
        <KpiStatCard icon={FileCheck2} iconColor="var(--color-status-info)" iconBg="color-mix(in srgb, var(--color-status-info) 12%, var(--surface-panel))" value={publishable.length} label="Classificações para publicar" hint="Toda a organização" pressed={tab === "classifications" && onlyPublishable} onClick={() => openTab("classifications", !(tab === "classifications" && onlyPublishable))} />
      </div>

      <div role="tablist" aria-label="Partes da configuração fiscal" className="fiscal-config-tabs">
        {TABS.map(({ key, label }) => (
          <Button key={key} type="button" role="tab" variant={tab === key ? "primary" : "ghost"} aria-selected={tab === key} onClick={() => openTab(key)}>{label}</Button>
        ))}
      </div>

      {tab === "links" ? linksTab() : null}
      {tab === "classifications" ? classificationsTab() : null}
      {tab === "rules" ? rulesTab() : null}
      {tab === "issuers" ? issuersTab() : null}

      {creating ? <FiscalRecordModal key={creating} kind={creating} context={context} yards={yards} branches={branches} groupId={groups.length === 1 ? groups[0]! : null} onClose={() => setCreating(null)} onSaved={() => void saved("Cadastro salvo como rascunho.")} /> : null}
      {evidence ? <MunicipalEvidenceModal key={evidenceId} item={evidence} context={context} yards={yards} cities={cities} onClose={() => setEvidenceId(null)} onSaved={() => void saved("Fonte oficial registrada.")} /> : null}
      {publishing ? <PublishClassificationModal key={publishingId} item={publishing} scope={branchName(publishing)} context={context} cities={cities} onClose={() => setPublishingId(null)} onSaved={() => void saved("Classificação publicada. Agora ela pode ser escolhida nas cobranças.")} /> : null}
    </Shell>
  );
}

function Shell({ actions, children }: { readonly actions?: ReactNode; readonly children: ReactNode }) {
  return (
    <section className="page-stack work-orders-page" data-screen="fiscal-configuration">
      <Header actions={actions} />
      {children}
    </section>
  );
}

export default FiscalConfigurationPage;
