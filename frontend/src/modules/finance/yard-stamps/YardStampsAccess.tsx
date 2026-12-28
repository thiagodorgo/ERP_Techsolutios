import { MapPinOff } from "lucide-react";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";

import { usePermissions } from "../../../providers/PermissionProvider";
import { readsWholeCompany } from "../../fleet/guincheiros/guincheiros.service";
import { useFinanceApiContext } from "../accounts/useFinancialAccounts";

// B-SEG-FINANCEIRO-CARIMBO (F2) — quem vê a entrada e a tela "Sem pátio": as DUAS permissões da rota e o alcance da
// organização inteira (`GET /me`). Sem resposta clara, esconde. O servidor é a autoridade (403 em todas as rotas).

export const YARD_STAMPS_TAB = "sem-patio";
export const YARD_STAMPS_PATH = `/finance?aba=${YARD_STAMPS_TAB}`;

export function isYardStampsSearch(search: string): boolean {
  return new URLSearchParams(search).get("aba") === YARD_STAMPS_TAB;
}

export type YardStampsAccess = "loading" | "allowed" | "denied";

export function useYardStampsAccess(): YardStampsAccess {
  const { can } = usePermissions();
  const { context, ready } = useFinanceApiContext();
  const allowed = ready && can("financial_titles:update") && can("financial_entries:update");
  const [access, setAccess] = useState<YardStampsAccess>("loading");
  const contextRef = useRef(context);
  contextRef.current = context;

  useEffect(() => {
    if (!allowed) {
      setAccess("denied");
      return undefined;
    }
    let alive = true;
    setAccess("loading");
    void readsWholeCompany(contextRef.current).then((whole) => {
      if (alive) setAccess(whole ? "allowed" : "denied");
    });
    return () => {
      alive = false;
    };
  }, [allowed, context.tenantId, context.token]);

  return access;
}

const EntryContext = createContext(false);

/** O Financeiro resolve o acesso uma vez; fora dele a entrada não aparece. */
export function YardStampsEntryProvider({ children }: { readonly children: ReactNode }) {
  return <EntryContext.Provider value={useYardStampsAccess() === "allowed"}>{children}</EntryContext.Provider>;
}

export const useYardStampsEntry = () => useContext(EntryContext);

/** A entrada da tela, no cabeçalho do Financeiro. */
export function YardStampsEntryLink() {
  if (!useYardStampsEntry()) return null;
  return (
    <Link className="pat-btn" to={YARD_STAMPS_PATH}>
      <MapPinOff size={15} aria-hidden="true" />
      Sem pátio
    </Link>
  );
}
