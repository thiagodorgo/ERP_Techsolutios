import { useEffect, useState } from "react";
import { ApiError } from "../../services/api/client";
import { listWorkOrderCreateGrants } from "./users.service";
import type { UsersApiContext, WorkOrderCreateGrant } from "./users.types";

export function useUserPermissionGrants(context: UsersApiContext, userId: string) {
  const [grants, setGrants] = useState<WorkOrderCreateGrant[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [forbidden, setForbidden] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let active = true;
    setGrants(null);
    setForbidden(false);
    listWorkOrderCreateGrants(context, userId).then((result) => { if (active) { setGrants(result); setError(null); } })
      .catch((reason: unknown) => {
        if (!active) return;
        if (reason instanceof ApiError && reason.status === 403) { setError(null); setForbidden(true); }
        else setError("Não foi possível consultar a liberação.");
      });
    return () => { active = false; };
  }, [context, userId, revision]);
  function retry() { setError(null); setRevision((value) => value + 1); }
  return { grants, setGrants, error, setError, forbidden, setForbidden, retry };
}
