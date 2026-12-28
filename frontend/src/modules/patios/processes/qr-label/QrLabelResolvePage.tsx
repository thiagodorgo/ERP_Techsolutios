import { useLayoutEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";

import { PageHeader, StatePanel, StatePanelAction } from "../../../../components/patterns";
import { useAuth } from "../../../../providers/AuthProvider";
import { useTenantContext } from "../../../../providers/TenantProvider";
import { ApiError } from "../../../../services/api/client";
import { resolveQrLabel } from "./qr-label.adapter";

type ResolveState = "loading" | "not-found" | "forbidden" | "unavailable";

export function QrLabelResolvePage() {
  const { code } = useParams<"code">();
  const navigate = useNavigate();
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const token = session?.accessToken;
  const [state, setState] = useState<ResolveState>("loading");
  const [attempt, setAttempt] = useState(0);

  // Cancela no commit da troca de página ou contexto, antes que uma resposta antiga possa navegar.
  useLayoutEffect(() => {
    if (!code || !activeContext) return;
    const controller = new AbortController();
    const { signal } = controller;
    setState("loading");

    void resolveQrLabel({
      token,
      tenantId: activeContext.tenantId,
      branchId: activeContext.branchId,
      role: activeContext.role,
      permissions: activeContext.permissions,
    }, code, { signal }).then(
      (processId) => {
        if (!signal.aborted) navigate(`/patios/processos/${encodeURIComponent(processId)}`, { replace: true });
      },
      (error: unknown) => {
        if (signal.aborted) return;
        const status = error instanceof ApiError ? error.status : undefined;
        if (status === 404) setState("not-found");
        else if (status === 403 || status === 401) setState("forbidden");
        else setState("unavailable");
      },
    );

    return () => controller.abort();
  }, [activeContext, attempt, code, navigate, token]);

  return (
    <section className="page-stack">
      <PageHeader
        kicker="PÁTIOS · PROCESSOS"
        title="Etiqueta do veículo"
        subtitle="Localiza o processo pela etiqueta e abre o dossiê."
      />
      {state === "loading" ? (
        <div role="status" aria-busy="true" style={{ display: "grid", gap: 10 }}>
          <p style={{ margin: 0 }}>Localizando processo…</p>
          <div className="pat-skel" style={{ height: 14, maxWidth: 420 }} />
          <div className="pat-skel" style={{ height: 14, maxWidth: 320 }} />
        </div>
      ) : null}
      {state === "not-found" ? (
        <StatePanel tone="empty" title="Processo não encontrado" detail="Confira a etiqueta do veículo." />
      ) : null}
      {state === "forbidden" ? (
        <StatePanel tone="forbidden" title="Acesso não autorizado" detail="Seu usuário não possui permissão para visualizar esta área." />
      ) : null}
      {state === "unavailable" ? (
        <StatePanel
          tone="error"
          title="Não foi possível localizar o processo"
          detail="Confira a conexão e tente de novo."
          actions={<StatePanelAction label="Tentar de novo" onClick={() => setAttempt((previous) => previous + 1)} />}
        />
      ) : null}
    </section>
  );
}
