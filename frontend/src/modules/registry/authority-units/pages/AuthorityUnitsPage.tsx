import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";

import { PageHeader, StatePanel, StatePanelAction } from "../../../../components/patterns";
import { Skeleton } from "../../../../components/ui";
import { isMockMode } from "../../../../config/env";
import { useAuth } from "../../../../providers/AuthProvider";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { useTenantContext } from "../../../../providers/TenantProvider";
import { readsWholeCompany, readWholeCompanyAccess } from "../../../fleet/guincheiros/guincheiros.service";
import { listYardNames } from "../authority-units.service";
import type { RegistryApiContext } from "../authority-units.types";
import { AuthorityUnitsView } from "../components/AuthorityUnitsView";
import { JurisdictionsView } from "../components/JurisdictionsView";

const NO_NAMES: ReadonlyMap<string, string> = new Map();
const VIEW_PARAM = "visao";
const VIEWS = [
  { key: "unidades", label: "Órgãos e unidades", permission: "authority_units:read" },
  { key: "jurisdicoes", label: "Jurisdições", permission: "jurisdiction:read" },
] as const;

/** Trocar de organização recomeça a tela: nada da anterior fica à vista. */
export function AuthorityUnitsPage() {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const context = useMemo<RegistryApiContext>(
    () => ({ token: session?.accessToken, tenantId: activeContext?.tenantId, branchId: activeContext?.branchId, role: activeContext?.role, permissions: activeContext?.permissions }),
    [activeContext, session?.accessToken],
  );
  return <AuthorityUnitsContent key={`${context.tenantId ?? ""}:${context.branchId ?? ""}`} context={context} />;
}

function AuthorityUnitsContent({ context }: { readonly context: RegistryApiContext }) {
  const { can } = usePermissions();
  const [searchParams, setSearchParams] = useSearchParams();
  const views = VIEWS.filter((view) => can(view.permission));
  const view = views.find((item) => item.key === searchParams.get(VIEW_PARAM)) ?? views[0];
  const canReadYards = can("yard:read");
  const [yardNames, setYardNames] = useState(NO_NAMES);
  // Criar e alterar são de quem alcança a organização inteira; sem resposta clara do servidor, a tela não oferece.
  const [wholeCompany, setWholeCompany] = useState(false);

  useEffect(() => {
    let alive = true;
    void readsWholeCompany(context).then((value) => { if (alive) setWholeCompany(value); });
    if (canReadYards) listYardNames(context).then((names) => { if (alive) setYardNames(names); }).catch(() => undefined);
    return () => { alive = false; };
  }, [canReadYards, context]);

  const header = <PageHeader kicker="Cadastros" title="Órgãos e unidades" subtitle="Órgãos, unidades e jurisdições que pedem remoção e guarda de veículos." />;
  if (!view) {
    return (
      <section className="page-stack work-orders-page">
        {header}
        <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não tem acesso aos órgãos nem às jurisdições. Peça ao administrador da organização." />
      </section>
    );
  }

  const shared = { context, yardNames, canReadYards };
  return (
    <section className="page-stack work-orders-page">
      {header}
      {views.length > 1 ? (
        <div className="pat-os-tabs" role="tablist" aria-label="O que mostrar">
          {views.map((item) => (
            <button key={item.key} type="button" role="tab" aria-selected={item === view} className={item === view ? "pat-os-tab pat-os-tab--active" : "pat-os-tab"} onClick={() => setSearchParams({ [VIEW_PARAM]: item.key }, { replace: true })}>
              {item.label}
            </button>
          ))}
        </div>
      ) : null}
      {view.key === "unidades" ? (
        <AuthorityUnitsView {...shared} canSeeUnitYards={wholeCompany} canCreate={wholeCompany && can("authority_units:create")} canUpdate={wholeCompany && can("authority_units:update")} />
      ) : (
        <JurisdictionsView {...shared} canCreate={wholeCompany && can("jurisdiction:create")} canUpdate={wholeCompany && can("jurisdiction:update")} />
      )}
    </section>
  );
}

/**
 * `/patios/unidades-autoridade`, o endereço que o menu do servidor publica: a mesma tela, só para quem alcança a
 * organização inteira. Enquanto não se sabe, nada da tela aparece.
 */
export function AuthorityUnitYardsRoute() {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const [attempt, setAttempt] = useState(0);
  const key = `${activeContext?.tenantId ?? ""}:${activeContext?.branchId ?? ""}:${attempt}`;
  const [answer, setAnswer] = useState<{ readonly key: string; readonly whole: boolean | null } | null>(null);

  useEffect(() => {
    let alive = true;
    const context = { token: session?.accessToken, tenantId: activeContext?.tenantId, branchId: activeContext?.branchId, role: activeContext?.role, permissions: activeContext?.permissions };
    void (isMockMode() ? Promise.resolve(true) : readWholeCompanyAccess(context))
      .then((whole) => { if (alive) setAnswer({ key, whole }); })
      .catch(() => { if (alive) setAnswer({ key, whole: null }); });
    return () => { alive = false; };
  }, [activeContext, key, session?.accessToken]);

  if (answer?.key !== key) return <div className="pat-skel" data-state="loading"><Skeleton lines={6} /></div>;
  if (answer.whole === null) return <StatePanel tone="error" title="Não foi possível conferir o seu acesso" detail="Tente novamente." actions={<StatePanelAction label="Tentar novamente" onClick={() => setAttempt((value) => value + 1)} />} />;
  if (!answer.whole) return <StatePanel tone="forbidden" title="Acesso não permitido" detail="Os pátios das unidades da autoridade são de quem acompanha a organização inteira." />;
  return <AuthorityUnitsPage />;
}

export default AuthorityUnitsPage;
