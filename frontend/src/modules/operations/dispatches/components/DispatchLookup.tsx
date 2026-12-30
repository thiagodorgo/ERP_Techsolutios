import { useEffect, useRef, useState } from "react";

import { Button, Input, Select } from "../../../../components/ui";
import { listUserOptions } from "../../../users/users.service";
import { listWorkOrdersFromApi } from "../../../work-orders/work-orders.service";
import type { DispatchesApiContext } from "../dispatches.types";

export type DispatchOption = { readonly id: string; readonly label: string; readonly description?: string };
type LookupResult = {
  readonly status: "ready" | "denied" | "error";
  readonly options?: readonly DispatchOption[];
  readonly truncated?: boolean;
};

async function findWorkOrders(context: DispatchesApiContext, term: string): Promise<LookupResult> {
  const result = await listWorkOrdersFromApi(context, { dispatchSearch: term, limit: 20 });
  if (result.forbidden) return { status: "denied" };
  if (result.source !== "api") return { status: "error" };
  return {
    status: "ready",
    options: result.items.map((item) => ({
      id: item.id,
      label: item.code || item.title,
      ...(item.code ? { description: item.title } : {}),
    })),
    truncated: result.pagination.total > result.items.length,
  };
}

async function findOperators(context: DispatchesApiContext, term: string, dispatchTarget: boolean): Promise<LookupResult> {
  const result = await listUserOptions(context, term, dispatchTarget ? "dispatch" : undefined);
  if (result.source === "forbidden") return { status: "denied" };
  if (result.source !== "api") return { status: "error" };
  return {
    status: "ready",
    options: result.items.map((item) => ({ id: item.id, label: item.name })),
    truncated: result.items.length === 20,
  };
}

export function DispatchLookup({
  kind, context, allowed, label, selected, onSelect, exclude, dispatchTarget = false,
}: {
  readonly kind: "order" | "operator";
  readonly context: DispatchesApiContext;
  readonly allowed: boolean;
  readonly label: string;
  readonly selected: DispatchOption | null;
  readonly onSelect: (option: DispatchOption | null) => void;
  readonly exclude?: string;
  readonly dispatchTarget?: boolean;
}) {
  const [typed, setTyped] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [read, setRead] = useState<{ term: string; attempt: number; context: DispatchesApiContext; result: LookupResult } | null>(null);
  const selection = useRef({ selected, onSelect });
  selection.current = { selected, onSelect };
  const term = typed.trim();
  const result = read?.term === term && read.attempt === attempt && read.context === context ? read.result : null;
  const order = kind === "order";
  const denied = order ? "Seu perfil não tem permissão para consultar ordens de serviço." : "Seu perfil não tem permissão para consultar pessoas.";

  useEffect(() => {
    if (!allowed || !term) return;
    let active = true;
    const timer = window.setTimeout(() => {
      const lookup = kind === "order" ? findWorkOrders(context, term) : findOperators(context, term, dispatchTarget);
      void lookup.then((next) => {
        if (!active) return;
        setRead({ term, attempt, context, result: next });
        // A leitura refeita (sessão renovada, nova tentativa) vale mais que a escolha antiga: o que ela não confirma, sai.
        const { selected: chosen, onSelect: choose } = selection.current;
        if (chosen && !next.options?.some((option) => option.id === chosen.id)) choose(null);
      });
    }, 250);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [allowed, attempt, context, dispatchTarget, kind, term]);

  if (!allowed) return <div className="dispatch-lookup"><strong>{label}</strong><p>{denied}</p></div>;

  const options = result?.options?.filter((option) => option.id !== exclude) ?? [];
  return (
    <div className="dispatch-lookup">
      <Input
        label={label}
        value={typed}
        maxLength={120}
        autoComplete="off"
        placeholder={order ? "Número ou placa completa" : "Nome do operador"}
        onChange={(event) => {
          const value = event.target.value;
          setTyped(value);
          if (value.trim() !== term) {
            setRead(null);
            onSelect(null);
          }
        }}
      />
      {term && result?.status === "ready" && options.length > 0 ? (
        <Select
          label={order ? "Escolher ordem de serviço" : "Escolher operador"}
          value={selected?.id ?? ""}
          onChange={(event) => onSelect(options.find((item) => item.id === event.target.value) ?? null)}
        >
          <option value="">Selecione um resultado</option>
          {options.map((item) => (
            <option key={item.id} value={item.id}>
              {item.description && selected?.id !== item.id ? `${item.label} · ${item.description}` : item.label}
            </option>
          ))}
        </Select>
      ) : null}
      {result?.status === "ready" && selected?.description ? <p>{selected.description}</p> : null}
      {term && !result ? <p role="status">Buscando…</p> : null}
      {result?.status === "denied" ? <p role="alert">{denied}</p> : null}
      {result?.status === "ready" && options.length === 0 ? <p role="status">Nenhum resultado encontrado.</p> : null}
      {result?.truncated ? <p role="status">Digite mais para refinar a busca.</p> : null}
      {result?.status === "error" ? (
        <div role="alert">
          <p>Não foi possível concluir a busca.</p>
          <Button type="button" variant="ghost" size="sm" onClick={() => setAttempt((value) => value + 1)}>Tentar novamente</Button>
        </div>
      ) : null}
    </div>
  );
}
