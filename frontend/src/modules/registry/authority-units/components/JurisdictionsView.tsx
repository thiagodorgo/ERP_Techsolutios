import { CheckCircle2, CircleOff, Globe2, MapPin, Plus } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import { CategoryDonut } from "../../../../components/charts/CategoryDonut";
import { ProportionBars } from "../../../../components/charts/ProportionBars";
import type { DenseColumn } from "../../../../components/dense-list";
import { DetailProp } from "../../../../components/patterns";
import { StatePanel, StatePanelAction } from "../../../../components/patterns";
import { Button, Card, Skeleton } from "../../../../components/ui";
import { useAutoRefresh } from "../../../../hooks/useAutoRefresh";
import { DailyServiceNotices } from "../../../patios/profiles/components/DailyServiceNotices";
import { ASK_REGISTRY_KEEPER, DAILY_FILTER_LABELS, describeCoverageGaps, matchesDailyFilter, type DailyFilter } from "../../../patios/profiles/daily-service";
import { useDailyRegistryLinks } from "../../../patios/profiles/useDailyRegistryLinks";
import { getDailyModelLabel, getScopeLabel, getYardApplicationLabel } from "../../../patios/profiles/profiles.adapter";
import type { ProfileDetail, ProfileItem } from "../../../patios/profiles/profiles.types";
import { formatDay } from "../authority-units.adapter";
import { describeRegistryError } from "../authority-units.errors";
import { listJurisdictions, readJurisdiction, setJurisdictionActive } from "../authority-units.service";
import type { RegistryApiContext } from "../authority-units.types";
import { DEADLINES } from "../jurisdiction-form";
import { useRegistryList } from "../useRegistryList";
import { ConfirmStatusModal } from "./ConfirmStatusModal";
import { JurisdictionFormModal } from "./JurisdictionFormModal";
import { RegistryListView, type ListCard, type ListFilter } from "./RegistryListView";
import { RegistryActions, RegistryStatus } from "./RegistryStatus";

const SCOPES = [
  { key: "PUBLIC_AGREEMENT", color: "var(--color-status-info)" },
  { key: "PRIVATE_CONTRACT", color: "var(--color-status-warning)" },
] as const;
const MODELS = ["ROLLING_24H", "CALENDAR", "DATE_BASED"] as const;
const CARDS: readonly ListCard[] = [
  { filter: "active", label: "Ativas", icon: CheckCircle2, iconBg: "var(--ps-ok-fundo)", iconColor: "var(--ps-ok)" },
  { filter: "inactive", label: "Inativas", icon: CircleOff, iconBg: "var(--ps-superficie-2)", iconColor: "var(--text-secondary)" },
  { filter: "all-yards", label: "Valem em todos os pátios", icon: Globe2, iconBg: "var(--surface-panel-muted)", iconColor: "var(--color-status-info)" },
  { filter: "some-yards", label: "Valem em pátios escolhidos", icon: MapPin, iconBg: "var(--ps-aviso-fundo)", iconColor: "var(--ps-aviso)" },
];

function filters(key: string): ListFilter<ProfileItem> {
  if (key.startsWith("scope:")) return { label: getScopeLabel(key.slice(6)), test: (item) => item.scope === key.slice(6) };
  if (key.startsWith("model:")) return { label: `Diária: ${getDailyModelLabel(key.slice(6))}`, test: (item) => item.dailyModel === key.slice(6) };
  if (key.startsWith("daily:")) return { label: DAILY_FILTER_LABELS[key.slice(6) as DailyFilter], test: (item) => matchesDailyFilter(item, key.slice(6) as DailyFilter) };
  if (key === "active") return { label: "Ativas", test: (item) => item.active };
  if (key === "inactive") return { label: "Inativas", test: (item) => !item.active };
  const all = key === "all-yards";
  return { label: all ? "Valem em todos os pátios" : "Valem em pátios escolhidos", test: (item) => item.appliesToAllYards === all };
}

export function JurisdictionsView({ context, yardNames, canReadYards, canCreate, canUpdate }: { readonly context: RegistryApiContext; readonly yardNames: ReadonlyMap<string, string>; readonly canReadYards: boolean; readonly canCreate: boolean; readonly canUpdate: boolean }) {
  const source = useRegistryList<ProfileItem>(listJurisdictions, context);
  useAutoRefresh(source.refresh);
  const links = useDailyRegistryLinks();
  const rows = source.items ?? [];
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ readonly profile: ProfileDetail | null } | null>(null);
  const [changing, setChanging] = useState<ProfileItem | null>(null);
  // Sobe a cada gravação: o detalhe aberto relê os prazos sem piscar a cada atualização da lista.
  const [revision, setRevision] = useState(0);
  const yardsOf = useCallback((item: ProfileItem) => getYardApplicationLabel(item, yardNames), [yardNames]);

  const columns = useCallback((): DenseColumn<ProfileItem>[] => [
    { key: "name", header: "Jurisdição", width: "30%", sortable: true, sortValue: (item) => item.name, render: (item) => <strong title={item.name}>{item.name}</strong> },
    { key: "scope", header: "Natureza", width: "17%", sortable: true, sortValue: (item) => getScopeLabel(item.scope), render: (item) => getScopeLabel(item.scope) },
    { key: "yards", header: "Vale em", width: "24%", sortable: true, sortValue: yardsOf, render: (item) => <span title={yardsOf(item)}>{yardsOf(item)}</span> },
    { key: "model", header: "Diária", width: "17%", sortable: true, sortValue: (item) => getDailyModelLabel(item.dailyModel), render: (item) => getDailyModelLabel(item.dailyModel) },
    { key: "status", header: "Situação", width: "12%", sortable: true, sortValue: (item) => (item.active ? "Ativa" : "Inativa"), render: (item) => <RegistryStatus active={item.active} /> },
  ], [yardsOf]);

  function saved(profile: ProfileItem) {
    source.applySaved(profile);
    setRevision((count) => count + 1);
    setEditing(null);
    setChanging(null);
    setExpandedId(profile.id);
    void source.refresh();
  }

  return (
    <>
      <RegistryListView
        source={source}
        rows={rows}
        columns={columns}
        filters={filters}
        cards={CARDS}
        searchPlaceholder="Buscar jurisdição, natureza ou pátio…"
        searchText={(item) => [item.name, getScopeLabel(item.scope), yardsOf(item)].join(" ")}
        title="Jurisdições cadastradas"
        empty={{ title: "Nenhuma jurisdição cadastrada", detail: canCreate ? "Cadastre a primeira com a natureza, os pátios em que vale e os prazos." : "Quem administra a organização cadastra as jurisdições." }}
        action={canCreate ? <button type="button" className="pat-btn pat-btn--primary" onClick={() => setEditing({ profile: null })}><Plus size={15} aria-hidden /> Nova jurisdição</button> : null}
        notice={({ rows: all, pressed, toggle }) => <DailyServiceNotices profiles={all} pressed={pressed("daily:") as DailyFilter | null} onToggle={(key) => toggle(`daily:${key}`)} canComplete={canUpdate} links={links} />}
        expandedId={expandedId}
        onExpand={setExpandedId}
        charts={({ rows: all, pressed, toggle }) => [
          <Card key="scope" title="Jurisdições por natureza"><CategoryDonut ariaLabel="Jurisdições por natureza" centerValue={all.length} centerLabel={all.length === 1 ? "jurisdição" : "jurisdições"} pressedKey={pressed("scope:")} onSelect={(key) => toggle(`scope:${key}`)} segments={SCOPES.map(({ key, color }) => ({ key, color, label: getScopeLabel(key), count: all.filter((item) => item.scope === key).length }))} /></Card>,
          <Card key="model" title="Como contam a diária"><ProportionBars ariaLabel="Jurisdições por contagem da diária" pressedKey={pressed("model:")} onSelect={(key) => toggle(`model:${key}`)} items={MODELS.map((model) => ({ model, count: all.filter((item) => item.dailyModel === model).length })).map(({ model, count }) => ({ key: model, label: getDailyModelLabel(model), value: count, displayValue: String(count), color: "var(--color-status-info)" }))} /></Card>,
        ]}
        renderDetail={(item) => <JurisdictionDetail key={item.id} revision={revision} context={context} item={item} yards={yardsOf(item)} onEdit={canUpdate ? (profile) => setEditing({ profile }) : undefined} onToggle={() => setChanging(item)} />}
      />
      {editing && !source.denied ? <JurisdictionFormModal key={editing.profile?.id ?? "new"} context={context} profile={editing.profile} knownIds={rows.map((item) => item.id)} canReadYards={canReadYards} yardNames={yardNames} links={links} onClose={() => setEditing(null)} onConflict={() => void source.refresh()} onSaved={saved} /> : null}
      {changing && !source.denied ? (
        <ConfirmStatusModal
          key={changing.id}
          title={`${changing.active ? "Desativar" : "Reativar"} ${changing.name}?`}
          danger={changing.active}
          confirmLabel={changing.active ? "Desativar jurisdição" : "Reativar jurisdição"}
          effects={changing.active ? ["Ela não poderá mais ser ligada a um serviço do catálogo.", "Os serviços e os processos que já a usam continuam como estão, e você pode reativar quando quiser."] : ["Ela volta a poder ser ligada a um serviço do catálogo."]}
          onClose={() => setChanging(null)}
          onConfirm={async () => saved(await setJurisdictionActive(context, changing.id, !changing.active))}
        />
      ) : null}
    </>
  );
}

function JurisdictionDetail({ revision, context, item, yards, onEdit, onToggle }: { readonly revision: number; readonly context: RegistryApiContext; readonly item: ProfileItem; readonly yards: string; readonly onEdit?: (profile: ProfileDetail) => void; readonly onToggle: () => void }) {
  const [profile, setProfile] = useState<ProfileDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let alive = true;
    setError(null);
    readJurisdiction(context, item.id)
      .then((found) => { if (alive) setProfile(found); })
      .catch((cause: unknown) => { if (alive) setError(describeRegistryError(cause, "Verifique a conexão e tente de novo.")); });
    return () => { alive = false; };
  }, [attempt, context, item.id, revision]);

  if (error) return <StatePanel embedded tone="error" title="Não foi possível carregar os prazos" detail={error} actions={<StatePanelAction variant="secondary" label="Tentar de novo" onClick={() => setAttempt((count) => count + 1)} />} />;
  if (!profile) return <><span className="sr-only">Carregando</span><Skeleton lines={4} /></>;

  return (
    <div className="pat-ab-detail-content">
      <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
        <div className="pat-ab-detail-col">
          <DetailProp label="Natureza">{getScopeLabel(profile.scope)}</DetailProp>
          <DetailProp label="Vale em">{yards}</DetailProp>
          <DetailProp label="Situação"><RegistryStatus active={profile.active} /></DetailProp>
          <DetailProp label="Diária">{profile.dailyModelLabel}{profile.dailyDateMidnightRule ? ", com virada da meia-noite" : profile.dailyDateOvernightRule ? ", com pernoite" : ""}</DetailProp>
          <DetailProp label="Teto">{profile.dailyCapLabel}</DetailProp>
          <DetailProp label="Serviço de diária">{profile.dailyServiceMissing ? `Falta escolher: as diárias não são lançadas e nenhum carro sai.${onEdit ? "" : ` ${ASK_REGISTRY_KEEPER}`}` : profile.dailyServiceName ?? "—"}</DetailProp>
          {profile.dailyCoverageGaps.length && !profile.dailyServiceMissing ? <DetailProp label="Sem preço de diária">{describeCoverageGaps(profile.dailyCoverageGaps)}</DetailProp> : null}
          <DetailProp label="Cadastrada em">{formatDay(profile.createdAt)}</DetailProp>
        </div>
        <div className="pat-ab-detail-col">
          {DEADLINES.map(({ key, label }) => <DetailProp key={key} label={label}>{profile[key]}</DetailProp>)}
          <DetailProp label="Itens da entrada">{profile.entryCompositionRequired ? "Exigidos antes de ativar a custódia" : "Não exigidos"}</DetailProp>
          <DetailProp label="Documentos para liberar">{profile.releaseRequirements.length ? profile.releaseRequirements.map((requirement) => (requirement.required ? requirement.label : `${requirement.label} (opcional)`)).join("; ") : "Nenhum definido"}</DetailProp>
          {profile.notes ? <DetailProp label="Observações">{profile.notes}</DetailProp> : null}
        </div>
      </div>
      {onEdit ? <RegistryActions name={profile.name} active={profile.active} onEdit={() => onEdit(profile)} onToggle={onToggle}>{profile.dailyServiceMissing ? <Button type="button" size="sm" aria-label={`Completar ${profile.name}`} onClick={() => onEdit(profile)}>Completar</Button> : null}</RegistryActions> : null}
    </div>
  );
}
