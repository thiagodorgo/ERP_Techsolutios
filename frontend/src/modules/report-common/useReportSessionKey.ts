import { useAuth } from "../../providers/AuthProvider";
import { useTenantContext } from "../../providers/TenantProvider";

export function useReportSessionKey(): string {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  return JSON.stringify([
    activeContext?.tenantId,
    activeContext?.branchId,
    activeContext?.role,
    activeContext?.scope,
    session?.tenant?.id,
    session?.user.id,
    session?.sessionId,
    session?.user.permissions.slice().sort(),
  ]);
}
