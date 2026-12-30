import { useEffect, useState } from "react";

import { searchFinancialAccounts } from "../../finance/accounts/financial-accounts.service";
import type { LegacyArchiveApiContext } from "../legacy-archive.types";

type Account = { readonly id: string; readonly name: string };
type Found = { readonly items: readonly Account[]; readonly total: number };

/**
 * Escolha da conta com a busca no servidor (o jeito do filtro de cliente e fornecedor dos relatórios): a lista traz as
 * primeiras e a busca alcança qualquer conta ativa. A conta escolhida continua na lista quando a busca a tira dela.
 */
export function FinancialAccountChoice({ context, label, value, disabled, onChange }: {
  readonly context: LegacyArchiveApiContext;
  readonly label: string;
  readonly value: string;
  readonly disabled: boolean;
  readonly onChange: (id: string) => void;
}) {
  const [text, setText] = useState("");
  const [search, setSearch] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [found, setFound] = useState<Found | null>(null);
  const [failed, setFailed] = useState(false);
  const [chosen, setChosen] = useState<Account | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => setSearch(text.trim()), 300);
    return () => clearTimeout(timer);
  }, [text]);

  useEffect(() => {
    let alive = true;
    setFailed(false);
    searchFinancialAccounts(context, { limit: 100, offset: 0, search: search || undefined }).then(
      ({ items, pagination }) => { if (alive) setFound({ items: items.filter(({ active }) => active), total: pagination.total }); },
      () => { if (alive) { setFound(null); setFailed(true); } },
    );
    return () => { alive = false; };
  }, [attempt, context, search]);

  const items = found?.items ?? [];
  const listed = chosen && chosen.id === value && !items.some(({ id }) => id === value) ? [chosen, ...items] : items;
  return (
    <div className="legacy-criteria-account">
      <label>
        {label}
        <select className="ui-input" required value={value} disabled={disabled || !listed.length} onChange={(event) => {
          setChosen(listed.find(({ id }) => id === event.target.value) ?? null);
          onChange(event.target.value);
        }}>
          <option value="">{found || failed ? "Selecione" : "Carregando…"}</option>
          {listed.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
        </select>
      </label>
      {text || (found && found.total > found.items.length) ? (
        <input className="ui-input" type="search" maxLength={160} aria-label="Buscar conta pelo nome" placeholder="Buscar pelo nome"
          value={text} disabled={disabled} onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => { if (event.key === "Enter") event.preventDefault(); }} />
      ) : null}
      {found && search && !found.items.length ? <small role="status">Nenhuma conta com este nome.</small> : null}
      {failed ? (
        <small role="alert">Não foi possível carregar as contas. <button type="button" className="pat-link" onClick={() => setAttempt((current) => current + 1)}>Tentar de novo</button></small>
      ) : null}
    </div>
  );
}
