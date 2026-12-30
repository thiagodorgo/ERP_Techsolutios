import { CheckCircle2, CircleOff, Landmark, Network, Plus } from "lucide-react";
import { useCallback, useMemo, useState, type CSSProperties } from "react";

import { CategoryDonut } from "../../../../components/charts/CategoryDonut";
import { ProportionBars } from "../../../../components/charts/ProportionBars";
import type { DenseColumn } from "../../../../components/dense-list";
import { DetailProp } from "../../../../components/patterns";
import { Button, Card } from "../../../../components/ui";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { useAutoRefresh } from "../../../../hooks/useAutoRefresh";
import { buildUnitTree, formatDay, UNIT_KIND_LABEL, UNIT_KINDS } from "../authority-units.adapter";
import { listAuthorityUnits, setAuthorityUnitActive } from "../authority-units.service";
import type { AuthorityUnitItem, AuthorityUnitNode, RegistryApiContext } from "../authority-units.types";
import { useRegistryList } from "../useRegistryList";
import { AuthorityUnitFormModal } from "./AuthorityUnitFormModal";
import { ConfirmStatusModal } from "./ConfirmStatusModal";
import { RegistryListView, type ListCard, type ListFilter } from "./RegistryListView";
import { RegistryActions, RegistryStatus } from "./RegistryStatus";
import { UnitYardsSection } from "./UnitYardsSection";

const KIND_COLOR = { ORGAO: "var(--color-status-info)", DELEGACIA: "var(--color-status-success)", UOP: "var(--color-status-warning)", SETOR: "var(--text-muted)" } as const;
const CARDS: readonly ListCard[] = [
  { filter: "active", label: "Ativas", icon: CheckCircle2, iconBg: "var(--ps-ok-fundo)", iconColor: "var(--ps-ok)" },
  { filter: "inactive", label: "Inativas", icon: CircleOff, iconBg: "var(--ps-superficie-2)", iconColor: "var(--text-secondary)" },
  { filter: "top", label: "No topo da hierarquia", icon: Landmark, iconBg: "var(--surface-panel-muted)", iconColor: "var(--color-status-info)" },
  { filter: "parents", label: "Com unidades abaixo", icon: Network, iconBg: "var(--ps-aviso-fundo)", iconColor: "var(--ps-aviso)" },
];
const FIXED: Readonly<Record<string, ListFilter<AuthorityUnitNode>>> = {
  active: { label: "Ativas", test: (unit) => unit.isActive },
  inactive: { label: "Inativas", test: (unit) => !unit.isActive },
  top: { label: "No topo da hierarquia", test: (unit) => unit.depth === 0 },
  parents: { label: "Com unidades abaixo", test: (unit) => unit.childIds.length > 0 },
};
const TOP_YARDS = 5;
const muted: CSSProperties = { color: "var(--text-secondary)" };

type Editing = { readonly unit: AuthorityUnitItem | null; readonly parentUnitId?: string };

export function AuthorityUnitsView({ context, yardNames, canReadYards, canCreate, canUpdate, canSeeUnitYards }: { readonly context: RegistryApiContext; readonly yardNames: ReadonlyMap<string, string>; readonly canReadYards: boolean; readonly canCreate: boolean; readonly canUpdate: boolean; readonly canSeeUnitYards: boolean }) {
  const { can } = usePermissions();
  const source = useRegistryList(listAuthorityUnits, context);
  useAutoRefresh(source.refresh);
  const units = useMemo(() => buildUnitTree(source.items ?? []), [source.items]);
  const byId = useMemo(() => new Map(units.map((unit) => [unit.id, unit])), [units]);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [changing, setChanging] = useState<AuthorityUnitNode | null>(null);

  const yardOf = useCallback((unit: AuthorityUnitItem) => (unit.defaultYardId ? (yardNames.get(unit.defaultYardId) ?? "—") : "—"), [yardNames]);
  const searchText = useCallback((unit: AuthorityUnitNode) => [unit.name, UNIT_KIND_LABEL[unit.kind], yardOf(unit), ...unit.path].join(" · "), [yardOf]);
  const parentOf = (unit: AuthorityUnitNode) => unit.path[unit.path.length - 1] ?? "—";

  const filters = useCallback((key: string): ListFilter<AuthorityUnitNode> => {
    const kind = UNIT_KINDS.find((known) => `kind:${known}` === key);
    if (kind) return { label: UNIT_KIND_LABEL[kind], test: (unit) => unit.kind === kind };
    if (key.startsWith("yard:")) return { label: `Pátio ${yardNames.get(key.slice(5)) ?? ""}`.trim(), test: (unit) => unit.defaultYardId === key.slice(5) };
    return FIXED[key]!;
  }, [yardNames]);

  const columns = useCallback((flat: boolean): DenseColumn<AuthorityUnitNode>[] => [
    {
      key: "name",
      header: "Unidade",
      width: canReadYards ? "34%" : "42%",
      sortable: true,
      sortValue: (unit) => unit.name,
      render: (unit) => (
        <span title={[...unit.path, unit.name].join(" › ")} style={flat ? undefined : { paddingLeft: unit.depth * 18 }}>
          {!flat && unit.depth > 0 ? <span aria-hidden style={muted}>└ </span> : null}
          <strong>{unit.name}</strong>
        </span>
      ),
    },
    { key: "kind", header: "Tipo", width: "16%", sortable: true, sortValue: (unit) => UNIT_KIND_LABEL[unit.kind], render: (unit) => UNIT_KIND_LABEL[unit.kind] },
    { key: "parent", header: "Unidade superior", width: canReadYards ? "22%" : "28%", sortable: true, sortValue: parentOf, render: (unit) => <span title={parentOf(unit)}>{parentOf(unit)}</span> },
    ...(canReadYards ? [{ key: "yard", header: "Pátio", width: "16%", sortable: true, sortValue: yardOf, render: (unit: AuthorityUnitNode) => <span title={yardOf(unit)}>{yardOf(unit)}</span> }] : []),
    { key: "status", header: "Situação", width: "12%", sortable: true, sortValue: (unit) => (unit.isActive ? "Ativa" : "Inativa"), render: (unit) => <RegistryStatus active={unit.isActive} /> },
  ], [canReadYards, yardOf]);

  function saved(unit: AuthorityUnitItem) {
    source.applySaved(unit);
    setEditing(null);
    setChanging(null);
    setExpandedId(unit.id);
    void source.refresh();
  }

  const activeBelow = changing ? changing.childIds.filter((id) => byId.get(id)?.isActive).length : 0;

  return (
    <>
      <RegistryListView
        source={source}
        rows={units}
        columns={columns}
        filters={filters}
        cards={CARDS}
        sidebarSearch={can("screen:registry.authorityUnits") && can("authority_units:read")}
        searchText={searchText}
        title="Órgãos e unidades cadastrados"
        naturalOrder="Voltar à hierarquia"
        empty={{ title: "Nenhuma unidade cadastrada", detail: canCreate ? "Cadastre o primeiro órgão e, abaixo dele, as unidades." : "Quem administra a organização cadastra os órgãos e as unidades." }}
        action={canCreate ? <button type="button" className="pat-btn pat-btn--primary" onClick={() => setEditing({ unit: null })}><Plus size={15} aria-hidden /> Nova unidade</button> : null}
        expandedId={expandedId}
        onExpand={setExpandedId}
        charts={({ rows, pressed, toggle }) => {
          const kinds = UNIT_KINDS.map((kind) => ({ key: kind, label: UNIT_KIND_LABEL[kind], count: rows.filter((unit) => unit.kind === kind).length, color: KIND_COLOR[kind] }));
          const perYard = [...yardNames].map(([id, name]) => ({ id, name, count: rows.filter((unit) => unit.defaultYardId === id).length })).filter((yard) => yard.count > 0).sort((left, right) => right.count - left.count || left.name.localeCompare(right.name, "pt-BR")).slice(0, TOP_YARDS);
          return [
            <Card key="kind" title="Unidades por tipo"><CategoryDonut ariaLabel="Unidades por tipo" centerValue={rows.length} centerLabel="unidades" segments={kinds} pressedKey={pressed("kind:")} onSelect={(key) => toggle(`kind:${key}`)} /></Card>,
            ...(perYard.length ? [<Card key="yard" title="Pátios com mais unidades"><ProportionBars ariaLabel="Unidades por pátio" pressedKey={pressed("yard:")} onSelect={(key) => toggle(`yard:${key}`)} items={perYard.map((yard) => ({ key: yard.id, label: yard.name, value: yard.count, displayValue: String(yard.count), color: "var(--color-status-info)" }))} /></Card>] : []),
          ];
        }}
        renderDetail={(unit) => (
          <div className="pat-ab-detail-content">
            <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
              <div className="pat-ab-detail-col">
                <DetailProp label="Nome"><strong>{unit.name}</strong></DetailProp>
                <DetailProp label="Tipo">{UNIT_KIND_LABEL[unit.kind]}</DetailProp>
                <DetailProp label="Unidade superior">{unit.path.length ? unit.path.join(" › ") : "Nenhuma: está no topo"}</DetailProp>
                {canReadYards ? <DetailProp label="Pátio que atende">{yardOf(unit)}</DetailProp> : null}
              </div>
              <div className="pat-ab-detail-col">
                <DetailProp label="Situação"><RegistryStatus active={unit.isActive} /></DetailProp>
                <DetailProp label="Unidades abaixo">{unit.childIds.length ? unit.childIds.map((id) => byId.get(id)?.name).join(", ") : "Nenhuma"}</DetailProp>
                <DetailProp label="Cadastrada em">{formatDay(unit.createdAt)}</DetailProp>
                <DetailProp label="Última mudança">{formatDay(unit.updatedAt)}</DetailProp>
              </div>
            </div>
            {canSeeUnitYards ? <UnitYardsSection key={unit.id} context={context} unitId={unit.id} unitName={unit.name} version={unit.updatedAt} canUpdate={canUpdate} onSaved={() => void source.refresh()} /> : null}
            {canUpdate ? (
              <RegistryActions name={unit.name} active={unit.isActive} onEdit={() => setEditing({ unit })} onToggle={() => setChanging(unit)}>
                {canCreate && unit.isActive ? <Button type="button" size="sm" variant="secondary" onClick={() => setEditing({ unit: null, parentUnitId: unit.id })}><Plus size={14} aria-hidden /> Nova unidade abaixo</Button> : null}
              </RegistryActions>
            ) : null}
          </div>
        )}
      />
      {editing && !source.denied ? <AuthorityUnitFormModal key={editing.unit?.id ?? "new"} context={context} unit={editing.unit} parentUnitId={editing.parentUnitId} units={units} canReadYards={canReadYards} currentYardName={editing.unit ? yardNames.get(editing.unit.defaultYardId ?? "") : undefined} onClose={() => setEditing(null)} onConflict={() => void source.refresh()} onSaved={saved} /> : null}
      {changing && !source.denied ? (
        <ConfirmStatusModal
          key={changing.id}
          title={`${changing.isActive ? "Desativar" : "Reativar"} ${changing.name}?`}
          danger={changing.isActive}
          confirmLabel={changing.isActive ? "Desativar unidade" : "Reativar unidade"}
          effects={changing.isActive
            ? ["Ela deixa de ser usada em novas credenciais de autoridade.", "As credenciais e os pedidos que já existem continuam como estão, e você pode reativar quando quiser.", ...(activeBelow ? [activeBelow === 1 ? "A unidade logo abaixo dela continua ativa." : `As ${activeBelow} unidades logo abaixo dela continuam ativas.`] : [])]
            : ["Ela volta a ser usada em novas credenciais de autoridade."]}
          onClose={() => setChanging(null)}
          onConfirm={async () => saved(await setAuthorityUnitActive(context, changing.id, !changing.isActive))}
        />
      ) : null}
    </>
  );
}
