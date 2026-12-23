import { useCallback, useEffect, useMemo, useRef, useState } from "react";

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
  const identity = `${activeContext?.tenantId ?? ""}/${processId ?? ""}`;
  const loadedIdentity = useRef<string | null>(null);
  const requestSequence = useRef(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const reload = useCallback(async () => {
    if (!processId || !canRead) return;
    const sequence = ++requestSequence.current;
    setLoading(true);
    setError(null);
    try {
      const next = await getChargeComments(context, processId);
      if (sequence !== requestSequence.current) return;
      setComments(next);
      loadedIdentity.current = identity;
    } catch {
      if (sequence === requestSequence.current) setError("Não foi possível carregar as observações.");
    } finally {
      if (sequence === requestSequence.current) setLoading(false);
    }
  }, [processId, canRead, context, identity]);

  useEffect(() => { void reload(); }, [reload]);

  const create = useCallback(async (body: string, alert: boolean, chargeId?: string): Promise<boolean> => {
    if (!processId || !canCreate) return false;
    setSaving(true);
    setError(null);
    try {
      await createChargeComment(context, processId, body, alert, chargeId);
      await reload();
      return true;
    } catch {
      setError("Não foi possível registrar a observação.");
      return false;
    } finally {
      setSaving(false);
    }
  }, [processId, canCreate, context, reload]);

  return { comments: loadedIdentity.current === identity ? comments : [], loading, error, saving, canRead, canCreate, reload, create };
}
