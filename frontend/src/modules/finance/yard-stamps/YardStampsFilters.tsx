import { useEffect, useRef, useState } from "react";

import { Modal } from "../../../components/ui";
import { PERSON_SEARCH_LIMIT, searchPeople, type PersonOption } from "./yard-stamps.service";
import type { YardStampsApiContext } from "./yard-stamps.types";

// Filtros de período e de pessoa da fila "Sem pátio". O servidor é quem filtra; aqui só se escolhe.

type Period = { readonly from: string; readonly to: string };

export const periodProblem = ({ from, to }: Period) => (from && to && from > to ? "A data inicial vem depois da final. Ajuste o período." : null);

const STAMPS_PERIOD_HINT = "Título pela data de emissão, lançamento pela data dele e cheque pela data do cadastro.";

export function PeriodFields({ value, onChange, hint = STAMPS_PERIOD_HINT }: { readonly value: Period; readonly onChange: (value: Period) => void; readonly hint?: string }) {
  return (
    <div className="sem-patio__period" role="group" aria-label="Período" title={hint}>
      <label>
        De
        <input className="ui-input" type="date" aria-label="Início do período" value={value.from} onChange={(event) => onChange({ ...value, from: event.currentTarget.value })} />
      </label>
      <label>
        Até
        <input className="ui-input" type="date" aria-label="Fim do período" value={value.to} onChange={(event) => onChange({ ...value, to: event.currentTarget.value })} />
      </label>
    </div>
  );
}

type Found = { readonly people: readonly PersonOption[]; readonly more: boolean; readonly unavailable: boolean };
export type PeopleAccess = { readonly customers: boolean; readonly suppliers: boolean };

export function PersonDialog({
  context,
  allowed,
  current,
  onChoose,
  onClose,
}: {
  readonly context: YardStampsApiContext;
  readonly allowed: PeopleAccess;
  readonly current: PersonOption | null;
  readonly onChoose: (person: PersonOption | null) => void;
  readonly onClose: () => void;
}) {
  const [search, setSearch] = useState("");
  const [found, setFound] = useState<Found | "loading" | "failed" | null>(null);
  const ask = useRef(0);
  useEffect(() => () => {
    ask.current += 1;
  }, []);
  const run = async () => {
    const term = search.trim();
    if (term.length < 2) return;
    const mine = ++ask.current;
    setFound("loading");
    const result = await searchPeople(context, term, allowed).catch(() => "failed" as const);
    if (mine === ask.current) setFound(result);
  };
  return (
    <Modal title="Filtrar por pessoa" size="lg" open onClose={onClose}>
      <form
        className="sem-patio__search"
        onSubmit={(event) => {
          event.preventDefault();
          void run();
        }}
      >
        <label className="ui-field">
          <span>Nome ou documento</span>
          <input className="ui-input" type="search" aria-label="Nome ou documento da pessoa" placeholder="Pelo menos 2 letras" value={search} onChange={(event) => setSearch(event.currentTarget.value)} />
        </label>
        <button type="submit" className="pat-btn pat-btn--primary" disabled={search.trim().length < 2 || found === "loading"}>
          {found === "loading" ? "Buscando…" : "Buscar"}
        </button>
      </form>
      <p className="sem-patio__note">Entram os títulos da pessoa e os lançamentos e cheques ligados a eles.</p>
      {found && found !== "loading" && found !== "failed" && found.unavailable ? <p role="alert" className="sem-patio__note">Parte dos cadastros não pôde ser consultada.</p> : null}
      <div className="sem-patio__people">
        {found === "failed" ? (
          <p role="alert" className="pat-banner pat-banner--error">
            Não foi possível consultar o cadastro. Tente buscar de novo.
          </p>
        ) : found === null || found === "loading" ? null : found.people.length === 0 ? (
          <p data-state="empty" className="sem-patio__empty">
            Ninguém encontrado com este nome.
          </p>
        ) : (
          <>
            {found.people.map((person) => (
              <button key={`${person.kind}:${person.id}`} type="button" className="financeiro-bc__block" aria-pressed={current?.id === person.id} onClick={() => onChoose(person)}>
                {person.name}
                <span className="pat-cell-muted">{person.document ? `${person.kind} · ${person.document}` : person.kind}</span>
              </button>
            ))}
            {found.more ? <p className="sem-patio__note">{`Aparecem até ${PERSON_SEARCH_LIMIT} de cada cadastro. Escreva mais do nome para achar o certo.`}</p> : null}
          </>
        )}
      </div>
      <div className="sem-patio__footer">
        <button type="button" className="pat-btn" onClick={onClose}>
          Voltar
        </button>
        {current ? (
          <button type="button" className="pat-btn" onClick={() => onChoose(null)}>
            Tirar o filtro de pessoa
          </button>
        ) : null}
      </div>
    </Modal>
  );
}
