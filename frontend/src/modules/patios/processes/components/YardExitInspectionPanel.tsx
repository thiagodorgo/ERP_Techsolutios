import { Card, Skeleton } from "../../../../components/ui";
import { StatePanel, StatePanelAction } from "../../../../components/patterns/StatePanel";
import { getChecklistRunStatusLabel, yardExitInspectionAction } from "../processes.adapter";
import type { ChecklistRunSummaryItem, ProcessesApiContext } from "../processes.types";
import { YardExitComparisonPanel } from "./YardExitComparisonPanel";

export const yardExitStylesheetUrl = new URL("../processes.css?no-inline", import.meta.url).href;

type Props = {
  readonly processId: string;
  readonly context: ProcessesApiContext;
  readonly runs: readonly ChecklistRunSummaryItem[];
  readonly read: boolean;
  readonly denied: boolean;
  readonly error: string | null;
  readonly exitRequired: boolean | undefined;
  readonly onReload: () => void;
};

export function YardExitInspectionPanel(props: Props) {
  const { context, processId } = props;
  return <ProcessYardExitInspection key={JSON.stringify([context.tenantId, context.branchId, processId])} {...props} />;
}

function ProcessYardExitInspection({ context, processId, runs, read, denied, error, exitRequired, onReload }: Props) {
  const action = yardExitInspectionAction(processId, runs, context.permissions ?? []);
  if (action.kind === "hidden") return null;
  const readingFailed = error !== null || (read && action.kind === "invalid");

  return (
    <>
      <Card title="Vistoria de saída">
        {denied ? (
          <StatePanel tone="forbidden" embedded title="Acesso não permitido" detail="Seu perfil não pode acessar a vistoria de saída deste processo." />
        ) : readingFailed ? (
          <StatePanel tone="error" embedded title="Não foi possível confirmar a vistoria de saída" detail="Atualize a lista para continuar." actions={<StatePanelAction label="Tentar novamente" onClick={onReload} />} />
        ) : !read ? (
          <div role="status" aria-label="Carregando a vistoria de saída"><Skeleton lines={2} /></div>
        ) : action.kind === "open" || action.kind === "summary" ? (
          <p>{getChecklistRunStatusLabel(action.status)}</p>
        ) : (
          <StatePanel
            tone="empty"
            embedded
            title="Ainda sem vistoria de saída"
            detail="A comparação aparece quando as vistorias de entrada e saída estão registradas."

          />
        )}
      </Card>
      {!denied ? (
        <div className="yard-exit-inspection__comparison">
          <YardExitComparisonPanel processId={processId} context={context} exitRequired={exitRequired} runs={runs} showAction={read && !readingFailed} />
        </div>
      ) : null}
    </>
  );
}
