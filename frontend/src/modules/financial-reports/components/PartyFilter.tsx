// Cliente (a receber/recebidas) ou fornecedor (a pagar/pagas), no mesmo jeito do seletor de fornecedor da Nova conta: lista dos
// ativos e inativos do cadastro e busca pelo nome quando há mais do que a janela traz.
import React, { useEffect, useMemo, useState } from "react";

import { useAuth } from "../../../providers/AuthProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { getCustomer } from "../../registry/customers/customers.service";
import { useCustomers } from "../../registry/customers/useCustomers";
import { getSupplier } from "../../registry/suppliers/suppliers.service";
import { useSuppliers } from "../../registry/suppliers/useSuppliers";

/**
 * Nome pelo cadastro, para quando a lista não tem título que o traga. `id` vem vazio quando não há o que buscar (ou quando o
 * perfil não lê o cadastro); recusa ou falha deixam o nome sem resposta e a tela segue com o texto neutro.
 */
export function useRegisteredPartyName(kind: "customer" | "supplier", id: string | undefined): string | undefined {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const [found, setFound] = useState<{ readonly key: string; readonly name: string } | null>(null);
  const key = id ? `${activeContext?.tenantId ?? ""}|${kind}|${id}` : null;
  useEffect(() => {
    if (!key || !id) return;
    let alive = true;
    const context = { token: session?.accessToken, tenantId: activeContext?.tenantId, branchId: activeContext?.branchId, role: activeContext?.role, permissions: activeContext?.permissions };
    (kind === "customer" ? getCustomer(context, id) : getSupplier(context, id)).then(
      (person) => { if (alive && person?.name) setFound({ key, name: person.name }); },
      () => undefined,
    );
    return () => { alive = false; };
    // A chave resume a organização, o cadastro e a pessoa.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return found && found.key === key ? found.name : undefined;
}

type PartyFilterProps = {
  readonly value?: string;
  /** Nome do escolhido, para ele continuar na lista quando a busca o tira dela. */
  readonly valueName: string;
  readonly onChange: (id: string | undefined, name?: string) => void;
};

export function CustomerFilter(props: PartyFilterProps) {
  const [text, search, setText] = useDelayedText();
  const data = useCustomers(useMemo(() => ({ search, isActive: "all" as const, limit: 100 }), [search]));
  return <PartyField {...props} label="Cliente" all="Todos os clientes" text={text} onText={setText} data={data} />;
}

export function SupplierFilter(props: PartyFilterProps) {
  const [text, search, setText] = useDelayedText();
  const data = useSuppliers(useMemo(() => ({ search, isActive: "all" as const, limit: 100 }), [search]));
  return <PartyField {...props} label="Fornecedor" all="Todos os fornecedores" text={text} onText={setText} data={data} />;
}

function useDelayedText() {
  const [text, setText] = useState("");
  const [search, setSearch] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setSearch(text), 300);
    return () => clearTimeout(timer);
  }, [text]);
  return [text, search, setText] as const;
}

function PartyField({ value, valueName, onChange, label, all, text, onText, data }: PartyFilterProps & {
  readonly label: string; readonly all: string; readonly text: string; readonly onText: (next: string) => void;
  readonly data: { readonly items: readonly { readonly id: string; readonly name: string }[]; readonly pagination: { readonly total: number }; readonly source: string; readonly error: string | null; readonly refresh: () => Promise<void> };
}) {
  const listed = value && !data.items.some((item) => item.id === value) ? [{ id: value, name: valueName }, ...data.items] : data.items;
  return (
    <div className="pat-filter-field" style={{ minWidth: 0, maxWidth: 280 }}>
      <label htmlFor="con-pessoa">{label}</label>
      <select id="con-pessoa" value={value ?? ""} onChange={(event) => onChange(event.target.value || undefined, listed.find((item) => item.id === event.target.value)?.name)}>
        <option value="">{all}</option>
        {listed.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select>
      {text || data.pagination.total > data.items.length ? (
        <input type="search" aria-label={`Buscar ${label.toLowerCase()} pelo nome`} placeholder="Buscar pelo nome" value={text} onChange={(event) => onText(event.target.value)} />
      ) : null}
      {data.source === "fallback" ? (
        <small role="alert">{data.error} <button type="button" className="pat-link" onClick={() => void data.refresh()}>Tentar de novo</button></small>
      ) : null}
    </div>
  );
}
