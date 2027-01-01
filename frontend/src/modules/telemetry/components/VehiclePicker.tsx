import { useEffect, useMemo, useState } from "react";
import { Button, Select } from "../../../components/ui";
import { useAuth } from "../../../providers/AuthProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { usePermissions } from "../../../providers/PermissionProvider";
import { listTelemetryVehicles } from "../telemetry.service";

export function VehiclePicker({ value, onChange }: { value: string; onChange: (id: string) => void }) {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const { can } = usePermissions();
  const canRead = can("telemetry:read") && can("screen:telemetry.rastreamento");
  const [attempt, setAttempt] = useState(0);
  const context = useMemo(() => ({ token: session?.accessToken, tenantId: activeContext?.tenantId, branchId: activeContext?.branchId,
    role: activeContext?.role, permissions: activeContext?.permissions }), [activeContext, session?.accessToken]);
  const [loaded, setLoaded] = useState<{ context: typeof context; attempt: number; result: Awaited<ReturnType<typeof listTelemetryVehicles>> }>();
  useEffect(() => {
    if (!canRead || !activeContext) return;
    const controller = new AbortController();
    void listTelemetryVehicles(context, controller.signal).then(result => { if (!controller.signal.aborted) setLoaded({ context, attempt, result }); });
    return () => controller.abort();
  }, [canRead, activeContext, context, attempt]);
  if (!canRead) return null;
  const result = loaded?.context === context && loaded.attempt === attempt ? loaded.result : undefined;
  if (result?.source === "forbidden") return <p role="status">Acesso aos veículos não permitido.</p>;
  if (result?.source === "fallback") return <div><p role="alert">Não foi possível carregar os veículos.</p><Button type="button" variant="secondary" size="sm" onClick={() => setAttempt(value => value + 1)}>Tentar novamente</Button></div>;
  const items = result?.items ?? [];
  const loading = Boolean(activeContext) && !result;
  return <Select label="Veículo" aria-label="Veículo" value={value} disabled={loading || !items.length} onChange={event => onChange(event.target.value)}>
    <option value="">{loading ? "Carregando veículos…" : items.length ? "Selecione um veículo" : "Nenhum veículo disponível"}</option>
    {items.map(item => <option key={item.id} value={item.id}>{item.plate} · {item.model}</option>)}
  </Select>;
}
