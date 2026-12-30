import { useEffect, useMemo, useState } from "react";

import { Button, Select } from "../../../components/ui";
import { useAuth } from "../../../providers/AuthProvider";
import { usePermissions } from "../../../providers/PermissionProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { listTelemetryProfessionals } from "../telemetry.service";

// Ω4C PR-14 — seletor de profissional das telas Quilometragem/Acessos/Recusas (backend exige professionalId,
// 422 professional_required sem ele). Reusa o registry `operator-profiles` (id + fullName). Modo mock →
// lista vazia (D-007). Sem seleção = valor vazio → a tela mostra o estado honesto e NÃO chama o endpoint.

export function ProfessionalPicker({ value, onChange }: { value: string; onChange: (professionalId: string) => void }) {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const { can } = usePermissions();
  const canRead = can("operator_profiles:read");
  const [attempt, setAttempt] = useState(0);

  const context = useMemo(
    () => ({
      token: session?.accessToken,
      tenantId: activeContext?.tenantId,
      branchId: activeContext?.branchId,
      role: activeContext?.role,
      permissions: activeContext?.permissions,
    }),
    [activeContext, session?.accessToken],
  );
  const [loaded, setLoaded] = useState<{
    readonly context: typeof context;
    readonly attempt: number;
    readonly result: Awaited<ReturnType<typeof listTelemetryProfessionals>>;
  }>();

  useEffect(() => {
    if (!activeContext || !canRead) return undefined;
    const request = new AbortController();
    void listTelemetryProfessionals(context, request.signal).then((result) => {
      if (!request.signal.aborted) setLoaded({ context, attempt, result });
    });
    return () => request.abort();
  }, [activeContext, attempt, canRead, context]);

  const result = loaded?.context === context && loaded.attempt === attempt ? loaded.result : undefined;
  if (!canRead || result?.source === "forbidden") {
    return <p role="status">Seu perfil não pode consultar a lista de profissionais.</p>;
  }
  if (result?.source === "fallback" || result?.source === "invalid_window") {
    return (
      <div>
        <p role="alert">Não foi possível carregar os profissionais.</p>
        <Button type="button" variant="secondary" size="sm" onClick={() => setAttempt((value) => value + 1)}>Tentar novamente</Button>
      </div>
    );
  }
  const loading = Boolean(activeContext) && !result;
  const options = result?.items ?? [];
  const placeholder = loading ? "Carregando profissionais…"
    : options.length === 0 ? "Nenhum profissional disponível" : "Selecione um profissional";

  return (
    <Select label="Profissional" aria-label="Profissional" value={value} disabled={loading || options.length === 0} onChange={(event) => onChange(event.target.value)}>
      <option value="">{placeholder}</option>
      {options.map((option) => (
        <option key={option.id} value={option.id}>
          {option.name}
        </option>
      ))}
    </Select>
  );
}

export default ProfessionalPicker;
