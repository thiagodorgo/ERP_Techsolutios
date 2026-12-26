import { useEffect, useState } from "react";
import { listWorkOrderCreateGrants } from "./users.service";
import type { UsersApiContext, WorkOrderCreateGrant } from "./users.types";

export function useUserPermissionGrants(context: UsersApiContext, userId: string) {
  const [grants, setGrants] = useState<WorkOrderCreateGrant[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let active = true;
    setGrants(null);
    listWorkOrderCreateGrants(context, userId).then((result) => { if (active) { setGrants(result); setError(null); } })
      .catch(() => { if (active) setError("Não foi possível consultar a liberação."); });
    return () => { active = false; };
  }, [context, userId, revision]);
  function retry() { setError(null); setRevision((value) => value + 1); }
  return { grants, setGrants, error, setError, retry };
}
