import { KeyRound, ShieldCheck, ShieldOff } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { DenseColumn } from "../../../components/dense-list";
import { DenseTable } from "../../../components/dense-list";
import { DetailProp, FilterChip, KpiStatCard, StatePanel, StatePanelAction } from "../../../components/patterns";
import { Alert, Button, Checkbox, Select, Skeleton } from "../../../components/ui";
import { useAuth } from "../../../providers/AuthProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { roleLabel } from "../../users/users.adapter";
import {
  changeFleetAccess,
  FLEET_ACCESS_SCREENS,
  fleetAccessErrorMessage,
  fleetScreenLabel,
  getFleetAccess,
  SCREENS_THAT_PICK_VEHICLE,
  VEHICLES_SCREEN,
  type FleetAccessData,
  type FleetAccessPerson,
} from "../platform-fleet-access.service";

// B-DEPLOY-ACESSOS-INICIAIS F5 — painel "Acesso à Frota" no detalhe da organização (Admin da Plataforma). Padrão
// D-PADRAO-BLOCOS-CLICAVEIS: dois blocos que filtram, lista de uma linha, detalhe embaixo com as telas e as ações.
// Liberar e revogar exigem motivo; o resultado mostrado é o que o servidor devolve na releitura.

type AccessFilter = "com" | "sem" | null;
type AccessNotice = {
  readonly operation: "grant" | "revoke";
  readonly userId: string;
  readonly name: string;
  readonly screens: readonly string[];
};

const NAME_COLLATOR = new Intl.Collator("pt-BR");

const rolesText = (person: FleetAccessPerson) => person.roles.map(roleLabel).join(", ") || "Sem perfil";
const screensText = (keys: readonly string[]) => keys.map(fleetScreenLabel).join(", ") || "Nenhuma";

type FleetAccessPanelProps = { readonly tenantId: string; readonly canManage: boolean; readonly enabledModules: readonly string[] };

export function FleetAccessPanel(props: FleetAccessPanelProps) {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const owner = JSON.stringify([props.tenantId, session?.user.id, activeContext?.tenantId, activeContext?.branchId]);
  return <FleetAccessPanelContent key={owner} {...props} />;
}

function FleetAccessPanelContent({ tenantId, canManage, enabledModules }: FleetAccessPanelProps) {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const context = useMemo(
    () => ({ token: session?.accessToken, tenantId: activeContext?.tenantId, role: activeContext?.role, permissions: activeContext?.permissions }),
    [activeContext, session?.accessToken],
  );
  const [data, setData] = useState<(FleetAccessData & { readonly tenant: string }) | null>(null);
  const [filter, setFilter] = useState<AccessFilter>(null);
  const [screen, setScreen] = useState("");
  const [role, setRole] = useState("");
  const [expanded, setExpanded] = useState<string | null>(null);
  const [notice, setNotice] = useState<AccessNotice | null>(null);
  const round = useRef(0);
  const active = useRef(true);

  // Cada organização recomeça o painel: resposta atrasada de outra é descartada.
  const load = useCallback(async () => {
    const current = ++round.current;
    const next = await getFleetAccess(tenantId, context);
    if (round.current === current) setData({ ...next, tenant: tenantId });
  }, [tenantId, context]);

  useEffect(() => {
    active.current = true;
    setFilter(null);
    setScreen("");
    setRole("");
    setExpanded(null);
    setNotice(null);
    void load();
    return () => {
      active.current = false;
      round.current += 1;
    };
  }, [load]);

  const view = data?.tenant === tenantId ? data : null;
  const people = view?.status === "ready" ? view.people : [];
  const updatedPerson = notice && people.find((person) => person.userId === notice.userId);
  const keptScreens = notice?.operation === "revoke"
    ? notice.screens.filter((key) => updatedPerson && updatedPerson.grantedScreens.includes(key))
    : [];
  const withAccess = people.filter((person) => person.grantedScreens.length > 0).length;
  const roles = [...new Set(people.flatMap((person) => person.roles))].sort((a, b) => NAME_COLLATOR.compare(roleLabel(a), roleLabel(b)));
  const rows = people.filter(
    (person) =>
      (filter === null || (filter === "com") === person.grantedScreens.length > 0) &&
      (!screen || person.grantedScreens.includes(screen)) &&
      (!role || person.roles.includes(role)),
  );
  const offModules = [
    enabledModules.includes("vehicles") ? null : "Frota",
    enabledModules.includes("telemetry") ? null : "Telemetria (rastreamento e quilometragem)",
  ].filter((label): label is string => label !== null);

  const columns: DenseColumn<FleetAccessPerson>[] = [
    { key: "name", header: "Pessoa", width: "30%", render: (person) => person.name },
    { key: "roles", header: "Perfil", width: "28%", render: rolesText },
    { key: "screens", header: "Telas liberadas", width: "42%", render: (person) => screensText(person.grantedScreens) },
  ];

  const chip = [filter === "com" ? "Com acesso" : filter === "sem" ? "Sem acesso" : null, screen ? fleetScreenLabel(screen) : null, role ? roleLabel(role) : null]
    .filter(Boolean)
    .join(" · ");

  function toggle(next: Exclude<AccessFilter, null>) {
    setFilter((current) => (current === next ? null : next));
    setExpanded(null);
  }

  let body;
  if (!view) body = <div style={{ padding: 18 }}><Skeleton lines={4} /></div>;
  else if (view.status === "forbidden") body = <StatePanel tone="forbidden" embedded title="Acesso não permitido" detail="Seu perfil não consulta o acesso à Frota desta organização." />;
  else if (view.status === "error") body = <StatePanel tone="error" embedded title="Não foi possível carregar o acesso à Frota" detail="Nada é mostrado enquanto a leitura falha." actions={<StatePanelAction label="Tentar de novo" onClick={() => void load()} />} />;
  else if (view.status === "mock") body = <StatePanel tone="empty" embedded title="Indisponível no modo demonstração" detail="O acesso à Frota aparece quando a plataforma está conectada." />;
  else if (rows.length === 0) body = <StatePanel tone="empty" embedded title={people.length === 0 ? "Nenhuma pessoa ativa" : "Nenhuma pessoa neste filtro"} detail={people.length === 0 ? "Esta organização ainda não tem pessoas ativas." : "Remova um filtro para ver as demais pessoas."} />;
  else {
    body = (
      <DenseTable
        rows={rows}
        keyForRow={(person) => person.userId}
        columns={columns}
        cellTitle={(person, key) => (key === "name" ? person.name : key === "roles" ? rolesText(person) : screensText(person.grantedScreens))}
        sort={null}
        onSort={() => undefined}
        onRowClick={(person) => setExpanded((current) => (current === person.userId ? null : person.userId))}
        expandedKey={expanded}
        renderDetail={(person) => (
          <FleetAccessDetail
            key={`${tenantId}|${person.userId}`}
            person={person}
            canManage={canManage}
            onChange={async (operation, screens, reason) => {
              setNotice(null);
              await changeFleetAccess(operation, tenantId, person.userId, { screens, reason }, context);
              if (!active.current) return;
              await load();
              if (!active.current) return;
              setNotice({ operation, userId: person.userId, name: person.name, screens });
            }}
          />
        )}
      />
    );
  }

  return (
    <section aria-label="Acesso à Frota" data-bloco="acesso-frota" style={{ marginTop: 14 }}>
      {view?.status === "ready" ? (
        <div className="pat-kpi-row pat-kpi-row--4">
          <KpiStatCard icon={ShieldCheck} iconColor="var(--color-status-success)" iconBg="color-mix(in srgb, var(--color-status-success) 12%, var(--surface-panel))" value={String(withAccess)} label="Com acesso" hint="ao menos uma tela da Frota" pressed={filter === "com"} border={filter === "com" ? "var(--color-status-info)" : undefined} onClick={() => toggle("com")} />
          <KpiStatCard icon={ShieldOff} iconColor="var(--text-secondary)" iconBg="var(--surface-panel-muted)" value={String(people.length - withAccess)} label="Sem acesso" hint="a Frota fica fechada" pressed={filter === "sem"} border={filter === "sem" ? "var(--color-status-info)" : undefined} onClick={() => toggle("sem")} />
        </div>
      ) : null}
      {view?.status === "ready" && offModules.length > 0 ? (
        <div className="fleet-access__notice">
          <Alert tone="warning" title="Módulo desligado nesta organização">
            {offModules.join(" e ")}: a liberação fica guardada e só vale quando o módulo for ligado. Viaturas e o extrato do profissional abrem mesmo assim.
          </Alert>
        </div>
      ) : null}
      {notice ? (
        <div className="fleet-access__notice" role="status">
          <Alert title="Alteração registrada" tone={view?.status === "ready" ? "info" : "warning"}>
            {notice.operation === "grant" ? "Liberação" : "Revogação"} registrada para {notice.name}. A pessoa precisa entrar de novo no sistema.
            {view?.status !== "ready" ? " Ainda não foi possível conferir as telas liberadas." : null}
            {keptScreens.length > 0 ? ` Continua liberado por outra origem: ${screensText(keptScreens)}.` : null}
          </Alert>
        </div>
      ) : null}
      <div className="pat-table">
        <div className="pat-table__topbar fleet-access__topbar">
          <span className="pat-table__title"><KeyRound size={15} aria-hidden="true" /> Acesso à Frota</span>
          {view?.status === "ready" && people.length > 0 ? (
            <div className="fleet-access__filters">
              <Select label="Tela liberada" value={screen} onChange={(event) => { setScreen(event.target.value); setExpanded(null); }}>
                <option value="">Todas</option>
                {FLEET_ACCESS_SCREENS.map((option) => <option key={option.key} value={option.key}>{option.label}</option>)}
              </Select>
              <Select label="Perfil" value={role} onChange={(event) => { setRole(event.target.value); setExpanded(null); }}>
                <option value="">Todos os perfis</option>
                {roles.map((key) => <option key={key} value={key}>{roleLabel(key)}</option>)}
              </Select>
            </div>
          ) : null}
          {view?.status === "ready" ? <span className="pat-table__count">{rows.length} de {people.length} pessoas</span> : null}
        </div>
        <FilterChip label={chip || null} onClear={() => { setFilter(null); setScreen(""); setRole(""); setExpanded(null); }} />
        {body}
      </div>
    </section>
  );
}

function FleetAccessDetail({ person, canManage, onChange }: { readonly person: FleetAccessPerson; readonly canManage: boolean; readonly onChange: (operation: "grant" | "revoke", screens: string[], reason: string) => Promise<void> }) {
  const [chosen, setChosen] = useState<readonly string[]>([]);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const toGrant = chosen.filter((key) => !person.grantedScreens.includes(key) && !person.revocableScreens.includes(key));
  const toRevoke = chosen.filter((key) => person.revocableScreens.includes(key));
  const has = (key: string) => person.grantedScreens.includes(key) || chosen.includes(key);
  const needsVehicles = SCREENS_THAT_PICK_VEHICLE.some(has) && !has(VEHICLES_SCREEN);
  const outOfReach = chosen.filter((key) => person.inaccessibleScreens.includes(key));

  async function run(operation: "grant" | "revoke", screens: string[]) {
    if (!reason.trim()) {
      setError("Escreva o motivo antes de confirmar.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onChange(operation, screens, reason.trim());
      setChosen([]);
      setReason("");
    } catch (failure) {
      setError(fleetAccessErrorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="pat-ab-detail-content">
      <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
        <div className="pat-ab-detail-col">
          <DetailProp label="Perfil">{rolesText(person)}</DetailProp>
          <DetailProp label="Telas liberadas">{screensText(person.grantedScreens)}</DetailProp>
        </div>
        <div className="pat-ab-detail-col">
          <DetailProp label="Negadas pela organização">{screensText(person.deniedScreens)}</DetailProp>
          <DetailProp label="O perfil não alcança">{screensText(person.inaccessibleScreens)}</DetailProp>
        </div>
      </div>
      {canManage ? (
        <>
          <fieldset className="fleet-access__screens" disabled={busy}>
            <legend className="platform-fleet-hint">Marque as telas para liberar ou revogar</legend>
            {FLEET_ACCESS_SCREENS.map((screen) => {
              const granted = person.grantedScreens.includes(screen.key);
              const revocable = person.revocableScreens.includes(screen.key);
              if (granted && !revocable) return null;
              const status = granted ? "liberada" : revocable ? "liberação registrada" : "";
              return (
                <Checkbox
                  key={screen.key}
                  label={status ? `${screen.label} (${status})` : screen.label}
                  checked={chosen.includes(screen.key)}
                  onChange={(event) => setChosen((current) => (event.target.checked ? [...current, screen.key] : current.filter((key) => key !== screen.key)))}
                />
              );
            })}
          </fieldset>
          {needsVehicles ? (
            <p className="platform-fleet-hint">
              Essa tela escolhe a viatura: sem a tela de Viaturas o seletor abre vazio.{" "}
              <button type="button" className="pat-link" onClick={() => setChosen((current) => [...current, VEHICLES_SCREEN])}>Marcar Viaturas também</button>
            </p>
          ) : null}
          {outOfReach.length > 0 ? <p className="platform-fleet-hint">O perfil desta pessoa não alcança: {screensText(outOfReach)}. A liberação não vai abrir a tela.</p> : null}
          <label className="ui-field" style={{ marginTop: 8 }}>
            <span>Motivo *</span>
            <input className="ui-input" value={reason} maxLength={500} disabled={busy} onChange={(event) => setReason(event.target.value)} />
          </label>
          {error ? <div role="alert"><Alert tone="danger" title="Não foi possível concluir">{error}</Alert></div> : null}
          <div className="pat-ab-detail-actions fleet-access__actions">
            <Button type="button" size="sm" disabled={busy || toGrant.length === 0} onClick={() => void run("grant", toGrant)}>
              Liberar{toGrant.length > 0 ? ` (${toGrant.length})` : ""}
            </Button>
            <Button type="button" size="sm" variant="danger" disabled={busy || toRevoke.length === 0} onClick={() => void run("revoke", toRevoke)}>
              Revogar{toRevoke.length > 0 ? ` (${toRevoke.length})` : ""}
            </Button>
          </div>
        </>
      ) : (
        <p className="platform-fleet-hint">Seu perfil consulta o acesso, mas não libera nem revoga.</p>
      )}
    </div>
  );
}
