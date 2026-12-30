import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";

import { Card, Button, Skeleton } from "../../../../components/ui";
import { StatePanel, StatePanelAction } from "../../../../components/patterns/StatePanel";
import { ApiError } from "../../../../services/api/client";
import { checklistRunViewPath } from "../../../checklists/components/ChecklistRunDetail";
import { getChecklistRunStatusLabel, yardExitInspectionAction } from "../processes.adapter";
import { createYardExitChecklistRun } from "../processes.service";
import type { ChecklistRunSummaryItem, ProcessesApiContext } from "../processes.types";
import { YardExitComparisonPanel } from "./YardExitComparisonPanel";

const stylesheetUrl = new URL("../processes.css", import.meta.url).href;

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
  const navigate = useNavigate();
  const active = useRef(false);
  const pending = useRef(false);
  const [startState, setStartState] = useState<"idle" | "pending" | "denied" | "error">("idle");
  const action = yardExitInspectionAction(processId, runs, context.permissions ?? []);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  if (action.kind === "hidden") return null;
  const refused = denied || startState === "denied";
  const readingFailed = error !== null || (read && action.kind === "invalid");

  async function start() {
    if (!read || refused || readingFailed || pending.current || action.kind !== "start") return;
    pending.current = true;
    setStartState("pending");
    try {
      const run = await createYardExitChecklistRun(context, processId);
      if (active.current) navigate(checklistRunViewPath(run.runId));
    } catch (cause) {
      if (!active.current) return;
      const denied = cause instanceof ApiError && [401, 403, 404].includes(cause.status);
      setStartState(denied ? "denied" : "error");
      if (!denied) onReload();
    } finally {
      pending.current = false;
    }
  }

  const canAct = read && !refused && !readingFailed;
  const actionButton = canAct && action.kind === "start" ? (
    <Button type="button" size="sm" disabled={startState === "pending"} onClick={() => void start()}>
      {startState === "pending" ? "Abrindo…" : "Iniciar vistoria de saída"}
    </Button>
  ) : canAct && action.kind === "open" ? (
    <Link className="ui-button ui-button--secondary ui-button--sm" to={checklistRunViewPath(action.runId)}>Abrir vistoria de saída</Link>
  ) : null;

  return (
    <>
      <link rel="stylesheet" href={stylesheetUrl} />
      <Card title="Vistoria de saída" action={actionButton}>
        {refused ? (
          <StatePanel tone="forbidden" embedded title="Acesso não permitido" detail="Seu perfil não pode acessar a vistoria de saída deste processo." />
        ) : readingFailed ? (
          <StatePanel tone="error" embedded title="Não foi possível confirmar a vistoria de saída" detail="Atualize a lista para continuar." actions={<StatePanelAction label="Tentar novamente" onClick={onReload} />} />
        ) : !read ? (
          <div role="status" aria-label="Carregando a vistoria de saída"><Skeleton lines={2} /></div>
        ) : action.kind === "open" || action.kind === "summary" ? (
          <p>{getChecklistRunStatusLabel(action.status)}</p>
        ) : (
          <StatePanel
            tone={startState === "error" ? "error" : "empty"}
            embedded
            title={startState === "error" ? "Não foi possível iniciar a vistoria" : "Ainda sem vistoria de saída"}
            detail={startState === "error" ? "Atualize a vistoria antes de tentar novamente." : null}

          />
        )}
      </Card>
      {!refused ? (
        <div className="yard-exit-inspection__comparison">
          <YardExitComparisonPanel processId={processId} context={context} exitRequired={exitRequired} runs={runs} />
        </div>
      ) : null}
    </>
  );
}
