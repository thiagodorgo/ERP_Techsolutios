import { useCallback, useEffect, useMemo, useState } from "react";

import { useAuth } from "../../../providers/AuthProvider";
import { usePermissions } from "../../../providers/PermissionProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { createChargeComment, getChargeComments } from "./charges.service";
import type { ChargeCommentView } from "./charges.types";

export function useChargeComments(processId: string | undefined) {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const { can } = usePermissions();
  const canRead = can("charging:read") && can("screen:impound_charges");
  const canCreate = can("charging:create") && can("screen:impound_charges");
  const context = useMemo(() => ({
    token: session?.accessToken,
    tenantId: activeContext?.tenantId,
    branchId: activeContext?.branchId,
    role: activeContext?.role,
    permissions: activeContext?.permissions,
  }), [session?.accessToken, activeContext]);
  const [comments, setComments] = useState<ChargeCommentView[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const reload = useCallback(async () => {
    if (!processId || !canRead) return;
    setLoading(true);
    setError(null);
    try {
      setComments(await getChargeComments(context, processId));
    } catch {
      setError("Não foi possível carregar as observações.");
    } finally {
      setLoading(false);
    }
  }, [processId, canRead, context]);

  useEffect(() => { void reload(); }, [reload]);

  const create = useCallback(async (body: string, alert: boolean): Promise<boolean> => {
    if (!processId || !canCreate) return false;
    setSaving(true);
    setError(null);
    try {
      await createChargeComment(context, processId, body, alert);
      await reload();
      return true;
    } catch {
      setError("Não foi possível registrar a observação.");
      return false;
    } finally {
      setSaving(false);
    }
  }, [processId, canCreate, context, reload]);

  return { comments, loading, error, saving, canRead, canCreate, reload, create };
}
