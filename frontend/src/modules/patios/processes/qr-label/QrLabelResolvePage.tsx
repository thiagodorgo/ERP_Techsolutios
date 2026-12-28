import { useLayoutEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";

import { Alert, Button, EmptyState, ErrorState } from "../../../../components/ui";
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

  if (state === "not-found") {
    return <EmptyState title="Processo não encontrado" detail="Confira a etiqueta do veículo." />;
  }
  if (state === "forbidden") {
    return <ErrorState title="Acesso não autorizado" detail="Seu usuário não possui permissão para visualizar esta área." />;
  }
  if (state === "unavailable") {
    return (
      <div>
        <Alert title="Não foi possível localizar o processo" tone="danger">
          Confira a conexão e tente de novo.
        </Alert>
        <Button type="button" onClick={() => setAttempt((previous) => previous + 1)}>Tentar de novo</Button>
      </div>
    );
  }
  return <p role="status" aria-busy="true">Localizando processo…</p>;
}
