import { Link, Navigate, useLocation, useParams } from "react-router-dom";

import { PageHeader } from "../../../components/patterns";
import { usePermissions } from "../../../providers/PermissionProvider";
import { CHECKLIST_LIST_PATH, CHECKLIST_RUNS_PATH, checklistEditorPath } from "../checklist-editor.model";
import { ChecklistEditorPage } from "./ChecklistEditorPage";
import { ChecklistRunsPage } from "./ChecklistRunsPage";
import { TenantChecklistsPage } from "./TenantChecklistsPage";

// D-DONO-2912-CHECKLISTS-UMA-TELA — uma tela só, com as abas Vistorias e Montagem; o editor abre DENTRO da Montagem.
// Cada aba mantém a permissão que a sua rota tinha: Vistorias = `checklist_runs:read|create`; Montagem =
// `tenant_checklists:read`. Quem tem só uma vê só ela. As abas são LINKS: a guarda de saída suja do editor
// intercepta âncoras, então trocar de aba com rascunho sujo também pergunta antes.

export const CHECKLIST_MONTAGEM_SUBTITLE = "Monte os checklists que a equipe preenche no aplicativo.";

export function ChecklistsPage({ editor = false }: { readonly editor?: boolean } = {}) {
  const { can } = usePermissions();
  const { search } = useLocation();
  const canRuns = can("screen:operations.checklists") && (can("checklist_runs:read") || can("checklist_runs:create"));
  const canBuild = can("screen:tenant.checklists") && can("tenant_checklists:read");
  const wantsBuild = editor || new URLSearchParams(search).get("aba") === "montagem";
  const aba = wantsBuild ? (canBuild ? "montagem" : "vistorias") : canRuns ? "vistorias" : "montagem";

  const tabs = (
    <nav className="ckl-tabs" aria-label="Checklists">
      {canRuns ? (
        <Link to={CHECKLIST_RUNS_PATH} className={aba === "vistorias" ? "ckl-tab is-active" : "ckl-tab"} aria-current={aba === "vistorias" ? "page" : undefined}>
          Vistorias
        </Link>
      ) : null}
      {canBuild ? (
        <Link to={CHECKLIST_LIST_PATH} className={aba === "montagem" ? "ckl-tab is-active" : "ckl-tab"} aria-current={aba === "montagem" ? "page" : undefined}>
          Montagem
        </Link>
      ) : null}
    </nav>
  );

  if (editor && canBuild) {
    return (
      <div className="ckl-editor-page">
        <PageHeader kicker="Operação" title="Checklists" subtitle={CHECKLIST_MONTAGEM_SUBTITLE} />
        {tabs}
        <ChecklistEditorPage />
      </div>
    );
  }

  return aba === "montagem" ? <TenantChecklistsPage tabs={tabs} /> : <ChecklistRunsPage tabs={tabs} />;
}

/** Endereço antigo de um checklist → o mesmo checklist, dentro da aba Montagem (leva o estado junto). */
export function ChecklistEditorRedirect() {
  const { checklistId = "" } = useParams<{ checklistId: string }>();
  const { state } = useLocation();
  return <Navigate to={checklistEditorPath(checklistId)} replace state={state} />;
}
