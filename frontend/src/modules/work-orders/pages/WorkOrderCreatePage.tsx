import { usePermissions } from "../../../providers/PermissionProvider";
import { useLayoutEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";

import { PageHeader, StatePanel } from "../../../components/patterns";
import { useAuth } from "../../../providers/AuthProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { runCreateWorkOrder, type CreateWorkOrderOutcome } from "../work-orders-create.handlers";
import type { WorkOrderCreatePayload } from "../work-orders.types";
import { WorkOrderForm } from "../components/WorkOrderForm";

export function WorkOrderCreatePage() {
  const { can } = usePermissions();
  const navigate = useNavigate();
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // B-SAN3-01 (P-008) — o envio vai pelo handler de efeito com deps injetadas (runCreateWorkOrder, testado em
  // work-orders-honest-errors C1-C6; fiação conferida por S1). Recusa do backend → mensagem AQUI, sem navegar;
  // o WorkOrderForm continua montado na mesma posição da árvore, então o que o operador digitou fica onde está.
  function submit(payload: WorkOrderCreatePayload): Promise<CreateWorkOrderOutcome | void> {
    if (!activeContext) return Promise.resolve();

    return runCreateWorkOrder(
      {
        context: {
          token: session?.accessToken,
          tenantId: activeContext.tenantId,
          branchId: activeContext.branchId,
          role: activeContext.role,
          permissions: activeContext.permissions,
        },
        navigate: (to) => {
          if (mounted.current) navigate(to);
        },
        setSaving,
        setError,
      },
      payload,
    );
  }

  if (!can("work_orders:create")) return <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não pode criar ordens de serviço." />;

  return (
    <section className="page-stack work-orders-page work-order-create">
      <PageHeader kicker="OPERAÇÃO" title="Inserir chamado" subtitle="Crie a ordem de serviço para despachar e acompanhar no mapa." />
      {error ? (
        <StatePanel tone="error" title="Não foi possível salvar a OS" detail={error} />
      ) : null}
      <WorkOrderForm saving={saving} onCancel={() => navigate("/work-orders")} onSubmit={submit} />
    </section>
  );
}
