import { ArrowDownRight, ArrowUpRight, Link2 } from "lucide-react";
import { useState, type ReactNode } from "react";

import { saoPauloDay } from "../../../../lib/sao-paulo-day";
import { SingleDesignNotice } from "../../../appearance";

import { CHEQUE_STATUS_LABELS, CHEQUE_STATUS_TONES } from "../cheque-actions";
import { formatMoney } from "../cheque-cash-impact";
import { CHEQUE_STATUSES, type Cheque, type ChequeStatus } from "../cheques.types";
import { EMPTY_FILTER, type ChequeListFilter } from "../useCheques";
import { chequeCount, CountSkeleton, daysUntilDue, formatDay, type ChequesViewModel } from "./cheques.shared";
import { ChequeListPanel, ChequesBlocking, ChequesHeader, ChequesStates } from "./ChequeListPanel";

// B-SAN3-24 (24a) — APARÊNCIA B "Visão analítica" (referência aprovada `screen-refs/cheques-3opcoes.reference.html`,
// opção B). Mesma camada de dados e mesmas ações da A. Cartões: pendentes por direção (valores do `/financial-summary`),
// esteira por situação (contagens do servidor) e pendentes por conta (registrados e depositados de cada conta, cada
// número do servidor); todos os blocos filtram a lista "Todos os cheques", com a direção de cada linha. Os cartões que a
// referência marca "falta no backend" (bom para nas próximas 6 semanas; compensados × devolvidos por mês) não existem
// no servidor e não entram.

const card = { background: "var(--surface-panel)", border: "1px solid var(--tela-fio)", borderRadius: 14, padding: 16 } as const;

function Card({ title, hint, children }: { readonly title: string; readonly hint?: string; readonly children: ReactNode }) {
  return (
    <article style={card}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 8, marginBottom: 12 }}>
        <b style={{ fontSize: 14 }}>{title}</b>
        {hint ? <small style={{ color: "var(--tela-texto-4)", fontSize: 11.5 }}>{hint}</small> : null}
      </div>
      {children}
    </article>
  );
}

function Bar({ value, max, color }: { readonly value: number | null; readonly max: number; readonly color: string }) {
  const width = value !== null && max > 0 ? Math.max(3, Math.round((value / max) * 100)) : 0;
  return (
    <span aria-hidden="true" style={{ flex: 1, height: 7, background: "var(--tela-neutro-fundo)", borderRadius: 99, overflow: "hidden" }}>
      <span style={{ display: "block", width: `${width}%`, height: "100%", background: color, borderRadius: 99 }} />
    </span>
  );
}

// J-547 C3-11 — o botão de linha usa o cartão clicável da biblioteca (`financeiro-b__account`: borda, passar o mouse,
// pressionado e o anel de foco de 2 px #2563EB do sistema), deitado em linha; nada de anel padrão do navegador.
function RowButton({ pressed, label, onClick, children }: { readonly pressed: boolean; readonly label: string; readonly onClick: () => void; readonly children: ReactNode }) {
  return (
    <button
      type="button"
      className="financeiro-b__account"
      aria-pressed={pressed}
      aria-label={label}
      onClick={onClick}
      style={{ flexDirection: "row", alignItems: "center", gap: 10, padding: "9px 12px", fontSize: 12.5, color: "var(--text-strong)", minHeight: 40 }}
    >
      {children}
    </button>
  );
}

const DEADLINES = [
  { id: "overdue", label: "Bom para já passou" },
  { id: "today", label: "Bom para hoje" },
  { id: "next-week", label: "Próximos 7 dias" },
  { id: "deposit-today", label: "Depositar hoje" },
] as const;

type Deadline = (typeof DEADLINES)[number]["id"];

function matchesDeadline(cheque: Cheque, filter: Deadline, today: Date): boolean {
  const days = daysUntilDue(cheque.dueDate, today);
  if (days === null) return false;
  switch (filter) {
    case "overdue": return days < 0;
    case "today": return days === 0;
    case "next-week": return days > 0 && days <= 7;
    case "deposit-today": return cheque.direction === "received" && days <= 0;
  }
}

type DateFilter = { readonly day: string } | { readonly deadline: Deadline };

export function ChequesViewB(model: ChequesViewModel) {
  const [dateFilter, setDateFilter] = useState<DateFilter | null>(null);
  const { summary, filter, counts } = model;
  const blocking = model.list.forbidden || (model.list.failed && !model.list.stale);
  const go = (next: Partial<ChequeListFilter>) => {
    setDateFilter(null);
    model.onFilter({ ...EMPTY_FILTER, accountId: filter.accountId, ...next });
  };
  // F17 (ACHADO-CONSERTO, colisão com o D3) — o número da "Esteira por situação" é contado no recorte de direção e conta
  // do momento (`useChequeCounts(filter.direction, filter.accountId)`): clicar nele CONSERVA as duas, troca a situação e
  // tira o "sem bom-para" e o vínculo — como os blocos da lista (`StatusBlocks` da ChequesViewA). O `go` reiniciava a
  // direção e a lista deixava de bater com o número do bloco; a prova é
  // `frontend/tests/b-req-cad-f17-filtro-cheques-tela.test.tsx` ("conserva direção, conta e situação"), vermelho na base.
  const setStatus = (status: ChequeStatus) => {
    setDateFilter(null);
    model.onFilter({ ...filter, status, link: null, missingSettlement: false });
  };
  // O bloco da esteira vale para qualquer direção (o número já é do recorte): pressionado é "esta situação, sem outros recortes".
  const statusPressed = (status: ChequeStatus) =>
    dateFilter === null && !filter.missingSettlement && filter.status === status && filter.link === null;
  const { pending: agenda } = model;
  const today = new Date();
  const todayKey = saoPauloDay(today.toISOString());
  const days = todayKey === null ? [] : Array.from({ length: 15 }, (_, index) => {
    const day = new Date(`${todayKey}T00:00:00Z`);
    day.setUTCDate(day.getUTCDate() + index - 2);
    return day.toISOString().slice(0, 10);
  });
  const directory = agenda?.items ?? [];
  const agendaPartial = agenda?.total != null && agenda.total > directory.length;
  const activeDay = dateFilter && "day" in dateFilter ? dateFilter.day : null;
  const activeDeadline = dateFilter && "deadline" in dateFilter ? dateFilter.deadline : null;
  const chosenLabel = activeDay
    ? `Bom para ${formatDay(activeDay)}`
    : DEADLINES.find(({ id }) => id === activeDeadline)?.label;
  const localRows = dateFilter && agenda ? directory.filter((cheque) =>
    (!filter.direction || cheque.direction === filter.direction) &&
    ("day" in dateFilter ? cheque.dueDate === dateFilter.day : matchesDeadline(cheque, dateFilter.deadline, today))
  ) : null;
  const chooseDate = (next: DateFilter | null) => {
    setDateFilter(next);
    model.onFilter({ ...EMPTY_FILTER, accountId: filter.accountId });
  };
  const listModel: ChequesViewModel = {
    ...model,
    list: dateFilter && agenda && localRows ? { ...agenda, items: localRows, total: localRows.length } : model.list,
    onFilter: (next) => {
      if (next.missingSettlement || next.status || next.link) setDateFilter(null);
      model.onFilter(next);
    },
  };
  const isPressed = (next: Partial<ChequeListFilter>) =>
    dateFilter === null && !filter.missingSettlement && filter.status === (next.status ?? null) && filter.direction === (next.direction ?? null) && filter.link === (next.link ?? null) && filter.accountId === (next.accountId ?? filter.accountId);
  const knownCounts = CHEQUE_STATUSES.map((status) => counts[status]).filter((value): value is number => value !== null);
  const maxCount = Math.max(1, ...knownCounts);
  const maxReceived = summary ? Math.max(summary.pendingReceivedAmount, summary.pendingIssuedAmount, 1) : 1;
  const accounts = model.accounts.filter((account) => account.active || model.accountCounts[account.id]);
  const accountMax = Math.max(
    1,
    ...accounts.map((account) => Math.max(model.accountCounts[account.id]?.registered ?? 0, model.accountCounts[account.id]?.deposited ?? 0)),
  );

  return (
    <div data-aparencia="B" style={{ color: "var(--text-strong)" }}>
      <ChequesHeader model={model} />
      <SingleDesignNotice screenKey="cheques" />
      <ChequesStates model={model} />
      {blocking ? (
        <ChequesBlocking model={model} />
      ) : (
        <>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))", gap: 16, marginBottom: 16 }}>
            <Card title="Pendentes por direção" hint="todos os pendentes">
              <div style={{ display: "grid", gap: 8 }}>
                <RowButton
                  pressed={isPressed({ status: "pending", direction: "received" })}
                  label={`A receber pendentes: ${summary ? formatMoney(summary.pendingReceivedAmount) : "indisponível"} — filtrar a lista`}
                  onClick={() => go({ status: "pending", direction: "received" })}
                >
                  <ArrowUpRight size={14} color="var(--tela-ok)" aria-hidden="true" />
                  <span style={{ minWidth: 120 }}>{summary ? `A receber · ${chequeCount(summary.pendingReceivedCount)}` : "A receber"}</span>
                  <Bar value={summary?.pendingReceivedAmount ?? null} max={maxReceived} color="var(--color-chart-inflow)" />
                  <b style={{ color: "var(--tela-sucesso)" }}>{summary ? formatMoney(summary.pendingReceivedAmount) : "—"}</b>
                </RowButton>
                <RowButton
                  pressed={isPressed({ status: "pending", direction: "issued" })}
                  label={`A pagar pendentes: ${summary ? formatMoney(summary.pendingIssuedAmount) : "indisponível"} — filtrar a lista`}
                  onClick={() => go({ status: "pending", direction: "issued" })}
                >
                  <ArrowDownRight size={14} color="var(--tela-perigo)" aria-hidden="true" />
                  <span style={{ minWidth: 120 }}>{summary ? `A pagar · ${chequeCount(summary.pendingIssuedCount)}` : "A pagar"}</span>
                  <Bar value={summary?.pendingIssuedAmount ?? null} max={maxReceived} color="var(--color-chart-outflow)" />
                  <b style={{ color: "var(--tela-perigo)" }}>{summary ? formatMoney(summary.pendingIssuedAmount) : "—"}</b>
                </RowButton>
                <RowButton
                  pressed={isPressed({ status: "pending", link: "linked" })}
                  label={`Vinculados a título: ${summary ? formatMoney(summary.linkedPendingAmount) : "indisponível"} — filtrar a lista`}
                  onClick={() => go({ status: "pending", link: "linked" })}
                >
                  <Link2 size={14} color="var(--tela-info-forte)" aria-hidden="true" />
                  <span style={{ flex: 1, color: "var(--tela-info-forte)", fontWeight: 700 }}>{summary ? `Vinculados a título · ${summary.linkedPendingCount}` : "Vinculados a título"}</span>
                  <b style={{ color: "var(--tela-info-forte)" }}>{summary ? formatMoney(summary.linkedPendingAmount) : "—"}</b>
                </RowButton>
              </div>
            </Card>
            <Card title="Esteira por situação" hint="contagem de cheques">
              <div style={{ display: "grid", gap: 6 }}>
                {CHEQUE_STATUSES.map((status: ChequeStatus) => (
                  <RowButton
                    key={status}
                    pressed={statusPressed(status)}
                    label={`${CHEQUE_STATUS_LABELS[status]}: ${counts[status] ?? "contagem indisponível"} — filtrar a lista`}
                    onClick={() => setStatus(status)}
                  >
                    <span aria-hidden="true" style={{ width: 8, height: 8, borderRadius: 99, background: CHEQUE_STATUS_TONES[status].fg }} />
                    <span style={{ minWidth: 92 }}>{CHEQUE_STATUS_LABELS[status]}</span>
                    <Bar value={counts[status]} max={maxCount} color={CHEQUE_STATUS_TONES[status].fg} />
                    <b>{counts[status] ?? "—"}</b>
                  </RowButton>
                ))}
              </div>
              <p style={{ margin: "10px 0 0", fontSize: 11.5, color: "var(--tela-texto-3)" }}>
                Registrado → Depositado → <b>Compensado</b>; a devolução pode vir depois do depósito ou da compensação.
              </p>
            </Card>
            <Card title="Pendentes por conta" hint="contagem">
              {accounts.length === 0 ? (
                <p style={{ margin: 0, fontSize: 12.5, color: "var(--tela-texto-3)" }}>Nenhuma conta para mostrar.</p>
              ) : (
                <div style={{ display: "grid", gap: 6 }}>
                  {accounts.map((account) => {
                    const pair = model.accountCounts[account.id];
                    return (
                      <RowButton
                        key={account.id}
                        pressed={!filter.missingSettlement && filter.status === "pending" && filter.accountId === account.id && filter.direction === null && filter.link === null}
                        label={`${account.name}: ${pair?.registered ?? "—"} registrados e ${pair?.deposited ?? "—"} depositados — filtrar a lista`}
                        onClick={() => go({ status: "pending", accountId: account.id })}
                      >
                        <span style={{ minWidth: 110, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={account.name}>
                          {account.name}
                        </span>
                        <Bar value={pair ? Math.max(pair.registered ?? 0, pair.deposited ?? 0) : null} max={accountMax} color="var(--tela-info-medio)" />
                        <small style={{ color: "var(--tela-texto-2)", whiteSpace: "nowrap" }}>{pair ? `${pair.registered ?? "—"} reg. · ${pair.deposited ?? "—"} dep.` : "—"}</small>
                      </RowButton>
                    );
                  })}
                </div>
              )}
              <p style={{ margin: "10px 0 0", fontSize: 11.5, color: "var(--tela-texto-3)" }}>A conta é onde o dinheiro entra ou sai quando o cheque compensar.</p>
            </Card>
          </div>
          <div className="cheques-agenda">
            <Card title="Agenda do bom para">
              {agenda?.forbidden ? (
                <p className="pat-cell-muted">Acesso à agenda não permitido.</p>
              ) : agenda?.failed && !agenda.stale ? (
                <p>Não foi possível carregar a agenda. <button type="button" className="pat-link" onClick={model.onRetry}>Tentar novamente</button></p>
              ) : (
                <>
                  <div className="cheques-agenda__dias" role="group" aria-label="Cheques registrados por dia do bom para">
                    {days.map((day) => {
                      const count = agenda?.loading ? null : directory.filter((cheque) => cheque.dueDate === day).length;
                      const label = formatDay(day);
                      return (
                        <RowButton key={day} pressed={activeDay === day} label={`${label}: ${count === null ? "carregando" : chequeCount(count)} — filtrar a lista`} onClick={() => chooseDate(activeDay === day ? null : { day })}>
                          <span>{day === todayKey ? "Hoje" : label}</span>
                          {count === null ? <CountSkeleton width={20} /> : <b>{count}</b>}
                        </RowButton>
                      );
                    })}
                  </div>
                  <div className="cheques-agenda__prazos" role="group" aria-label="Prazo dos cheques">
                    {DEADLINES.map(({ id, label }) => {
                      const count = agenda?.loading ? null : directory.filter((cheque) => matchesDeadline(cheque, id, today)).length;
                      return (
                        <RowButton key={id} pressed={activeDeadline === id} label={`${label}: ${count === null ? "carregando" : chequeCount(count)} — filtrar a lista`} onClick={() => chooseDate(activeDeadline === id ? null : { deadline: id })}>
                          <span>{label}</span>
                          {count === null ? <CountSkeleton width={20} /> : <b>{count}</b>}
                        </RowButton>
                      );
                    })}
                  </div>
                  {agendaPartial ? <p className="pat-cell-muted">A agenda e os prazos consideram apenas os 100 cheques registrados carregados.</p> : null}
                </>
              )}
            </Card>
          </div>
          <ChequeListPanel
            model={listModel}
            title="Lista de cheques"
            localFilter={chosenLabel ? { label: chosenLabel, clear: () => chooseDate(null) } : undefined}
          />
        </>
      )}
    </div>
  );
}
