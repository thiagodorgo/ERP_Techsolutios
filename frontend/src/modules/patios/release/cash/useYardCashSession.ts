import { useCallback, useEffect, useRef, useState } from "react";

import { useAutoRefresh } from "../../../../hooks/useAutoRefresh";
import { ApiError } from "../../../../services/api/client";
import type { ReleaseApiContext } from "../release.types";
import { cashMoment, cashRefusalMessage } from "./yard-cash-session.adapter";
import { closeYardCash, getYardCashBoard, getYardCashDetail, openYardCash } from "./yard-cash-session.service";
import type { YardCashDetail, YardCashLine } from "./yard-cash-session.types";

// B-FECHA-BALCAO-QUITACAO-TELA (C1b) — o estado do caixa do pátio. Regras que este arquivo garante:
//   • nada é somado aqui: abertura, recebido, esperado e diferença vêm do servidor;
//   • sem uma decisão do servidor, a tela relê antes de falar, e só diz aberto ou fechado com o que ele devolveu;
//   • um envio por vez, mesmo com dois cliques;
//   • o caixa é do pátio, um por vez: abrir de novo depois de uma queda nunca cria um segundo.

/** Sem resposta neste prazo, a tela para de esperar e confere no servidor. */
const SEND_TIMEOUT_MS = 30_000;
const FIRST_RECEIPTS = 50;
/** O máximo que o servidor devolve de uma vez. */
const MAX_RECEIPTS = 200;

export type CashNotice = { readonly tone: "info" | "warning" | "danger"; readonly title: string; readonly text: string };

export type CashPhase =
  | { readonly name: "loading" }
  | { readonly name: "load_error"; readonly notice: CashNotice; readonly retryable: boolean }
  | { readonly name: "open_form" }
  | { readonly name: "session" }
  | { readonly name: "checking" }
  | { readonly name: "unknown"; readonly notice: CashNotice }
  | { readonly name: "closed" };

const refusalOf = (error: unknown): string | null => (error instanceof ApiError && error.status < 500 ? cashRefusalMessage(error.reason, error.status) : null);
const reasonOf = (error: unknown): string | null => (error instanceof ApiError ? (error.reason ?? null) : null);
/** O servidor não disse sim nem não: queda de rede, prazo, erro 5xx ou motivo fora do contrato. */
const isUncertain = (error: unknown): boolean => refusalOf(error) === null;

function withDeadline<T>(work: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = globalThis.setTimeout(() => reject(new Error("sem resposta no prazo")), SEND_TIMEOUT_MS);
    work.then(resolve, reject).finally(() => globalThis.clearTimeout(timer));
  });
}

export function useYardCashBoard(context: ReleaseApiContext, enabled: boolean) {
  const [lines, setLines] = useState<readonly YardCashLine[] | null>(null);
  const [error, setError] = useState<{ readonly text: string; readonly retryable: boolean } | null>(null);
  const turn = useRef(0);

  const refresh = useCallback(async () => {
    if (!enabled) return;
    const mine = ++turn.current;
    try {
      const fresh = await getYardCashBoard(context);
      if (mine !== turn.current) return;
      setLines(fresh);
      setError(null);
    } catch (failure) {
      if (mine !== turn.current) return;
      // O que estava na tela pode não valer mais: melhor dizer que não se sabe do que mostrar o estado antigo.
      setLines(null);
      const refusal = refusalOf(failure);
      setError({ text: refusal ?? "O servidor não respondeu como esperado. Não dá para dizer se há caixa aberto.", retryable: refusal === null });
    }
  }, [context, enabled]);

  useEffect(() => {
    setLines(null);
    setError(null);
    void refresh();
    return () => {
      turn.current += 1;
    };
  }, [refresh]);
  useAutoRefresh(refresh, { enabled });

  return { lines, error, refresh };
}

export function useYardCashSession({
  context,
  line,
  onChanged,
  onOpened,
}: {
  readonly context: ReleaseApiContext;
  readonly line: YardCashLine;
  /** O caixa mudou no servidor: quem abriu a janela relê o quadro. */
  readonly onChanged: () => void;
  /** Este envio abriu o caixa: a janela acaba aqui, e o aviso fica com quem a abriu. Ausente = a janela mostra o caixa aberto. */
  readonly onOpened?: (notice: CashNotice) => void;
}) {
  const [phase, setPhase] = useState<CashPhase>({ name: "loading" });
  const [detail, setDetail] = useState<YardCashDetail | null>(null);
  const [notice, setNotice] = useState<CashNotice | null>(null);
  const [sending, setSending] = useState(false);
  const [needsReason, setNeedsReason] = useState(false);
  const cashId = useRef<string | null>(line.current?.id ?? null);
  const limit = useRef(FIRST_RECEIPTS);
  const inFlight = useRef(false);
  const alive = useRef(false);

  function show(fresh: YardCashDetail, next: CashNotice | null): void {
    setDetail(fresh);
    setNotice(next);
    setPhase(fresh.closedAt === null ? { name: "session" } : { name: "closed" });
  }

  function showLoadError(error: unknown, title = "Não foi possível carregar o caixa"): void {
    const refusal = refusalOf(error);
    setPhase({ name: "load_error", retryable: refusal === null, notice: { tone: "warning", title, text: refusal ?? "O servidor não respondeu como esperado. Tente de novo." } });
  }

  const readDetail = (id: string) => withDeadline(getYardCashDetail(context, id, limit.current));

  /** Pergunta ao servidor qual é o caixa aberto do pátio. Devolve o detalhe dele, ou `null` se não há nenhum. */
  async function readOpen(): Promise<YardCashDetail | null> {
    const lines = await withDeadline(getYardCashBoard(context));
    const current = lines.find((item) => item.yardId === line.yardId)?.current ?? null;
    if (current === null) return null;
    cashId.current = current.id;
    return readDetail(current.id);
  }

  async function load(): Promise<void> {
    setPhase({ name: "loading" });
    try {
      const fresh = cashId.current === null ? await readOpen() : await readDetail(cashId.current);
      if (!alive.current) return;
      if (fresh === null) setPhase({ name: "open_form" });
      else show(fresh, null);
    } catch (error) {
      if (alive.current) showLoadError(error);
    }
  }

  /** Relê o caixa do pátio e só então fala. `refused` = o servidor decidiu que este envio não abriu nada. */
  async function afterOpen(refused: boolean): Promise<void> {
    setPhase({ name: "checking" });
    try {
      const fresh = await readOpen();
      onChanged();
      if (!alive.current) return;
      if (fresh !== null) {
        return show(fresh, {
          tone: "info",
          title: `${fresh.openedBy} abriu este caixa ${cashMoment(fresh.openedAt, new Date())}`,
          text: refused ? "O pátio tem um caixa por vez. Receba neste mesmo caixa." : "A resposta do seu envio não chegou, e isto é o que consta no servidor. Confira o valor de abertura.",
        });
      }
      setNotice({
        tone: "warning",
        title: refused ? "O caixa que estava aberto já foi fechado" : "A abertura não consta no servidor",
        text: refused ? "Confira o dinheiro da gaveta e abra um novo." : "Envie de novo. Se o primeiro pedido ainda chegar, o pátio fica com um caixa só.",
      });
      setPhase({ name: "open_form" });
    } catch (error) {
      if (!alive.current) return;
      setPhase({ name: "unknown", notice: { tone: "warning", title: "Ainda sem confirmação", text: `${refusalOf(error) ?? "A conexão falhou."} Não dá para dizer se o caixa abriu. Confira de novo antes de receber em dinheiro.` } });
    }
  }

  async function afterClose(id: string, next: (fresh: YardCashDetail) => CashNotice | null): Promise<void> {
    setPhase({ name: "checking" });
    try {
      const fresh = await readDetail(id);
      onChanged();
      if (alive.current) show(fresh, next(fresh));
    } catch (error) {
      if (!alive.current) return;
      setPhase({ name: "unknown", notice: { tone: "warning", title: "Ainda sem confirmação", text: `${refusalOf(error) ?? "A conexão falhou."} Não dá para dizer se o caixa fechou. Confira de novo.` } });
    }
  }

  async function singleFlight(work: () => Promise<void>): Promise<void> {
    if (inFlight.current) return; // SINGLE_FLIGHT
    inFlight.current = true;
    setSending(true);
    setNotice(null);
    try {
      await work();
    } finally {
      inFlight.current = false;
      if (alive.current) setSending(false);
    }
  }

  const open = (openingAmount: string) =>
    singleFlight(async () => {
      const rereadBeforeSaying = () => afterOpen(false);
      let id: string | null;
      try {
        id = await withDeadline(openYardCash(context, line.yardId, openingAmount));
      } catch (error) {
        if (!alive.current) return;
        if (isUncertain(error)) return rereadBeforeSaying();
        if (reasonOf(error) === "cash_session_already_open") return afterOpen(true);
        return setNotice({ tone: "danger", title: "O caixa não foi aberto", text: refusalOf(error) ?? "" });
      }
      if (id === null) return rereadBeforeSaying();
      cashId.current = id;
      onChanged();
      try {
        const fresh = await readDetail(id);
        if (!alive.current) return;
        const opened: CashNotice = { tone: "info", title: "Caixa aberto", text: `${fresh.openedBy} ficou como quem abriu, ${cashMoment(fresh.openedAt, new Date())}.` };
        if (onOpened) onOpened(opened); // OPEN_ENDS_THE_WINDOW: o segundo clique não encontra [Fechar caixa]
        else show(fresh, opened);
      } catch (error) {
        if (alive.current) showLoadError(error, "O caixa foi aberto, mas não foi possível mostrar os dados");
      }
    });

  const close = (countedAmount: string, justification: string) =>
    singleFlight(async () => {
      const id = cashId.current;
      if (id === null) return;
      const stillOpen: CashNotice = { tone: "warning", title: "O fechamento não consta no servidor", text: "O caixa segue aberto. Confira o valor contado e envie de novo." };
      const rereadBeforeSaying = () =>
        afterClose(id, (fresh) =>
          fresh.closedAt === null ? stillOpen : { tone: "info", title: `${fresh.closedBy ?? "Alguém"} fechou este caixa ${cashMoment(fresh.closedAt, new Date())}`, text: "A resposta do seu envio não chegou, e isto é o que consta no servidor." },
        );
      try {
        await withDeadline(closeYardCash(context, id, countedAmount, justification));
      } catch (error) {
        if (!alive.current) return;
        if (isUncertain(error)) return rereadBeforeSaying(); // NEVER_GUESS
        const refusal = refusalOf(error) ?? "";
        if (reasonOf(error) === "cash_session_not_found") {
          return afterClose(id, (fresh) =>
            fresh.closedAt === null
              ? { tone: "danger", title: "O caixa não foi fechado", text: refusal }
              : { tone: "info", title: `${fresh.closedBy ?? "Alguém"} já fechou este caixa ${cashMoment(fresh.closedAt, new Date())}`, text: "O seu envio não mudou nada." },
          );
        }
        if (reasonOf(error) === "cash_session_difference_justification_required") {
          setNeedsReason(true);
          // O esperado pode ter mudado com um recebimento de agora: a pessoa confere contra o valor novo.
          return afterClose(id, () => ({ tone: "warning", title: "O caixa não foi fechado", text: refusal }));
        }
        return setNotice({ tone: "danger", title: "O caixa não foi fechado", text: refusal });
      }
      onChanged();
      try {
        const fresh = await readDetail(id);
        if (alive.current) show(fresh, null);
      } catch (error) {
        if (alive.current) showLoadError(error, "O caixa foi fechado, mas não foi possível mostrar o resumo");
      }
    });

  /** Mostra os recebimentos que a primeira leitura não trouxe. */
  const showMore = () =>
    singleFlight(async () => {
      limit.current = MAX_RECEIPTS;
      await reload();
    });

  /** Releitura em segundo plano: uma falha aqui não muda o que a pessoa está fazendo. */
  async function reload(): Promise<void> {
    const id = cashId.current;
    if (id === null) return;
    try {
      const fresh = await readDetail(id);
      if (!alive.current) return;
      if (fresh.closedAt === null) return setDetail(fresh);
      show(fresh, { tone: "info", title: `${fresh.closedBy ?? "Alguém"} fechou este caixa ${cashMoment(fresh.closedAt, new Date())}`, text: "Nada mais entra nele." });
      onChanged();
    } catch {
      // O envio seguinte confere no servidor de qualquer forma.
    }
  }
  useAutoRefresh(
    async () => {
      if (!inFlight.current) await reload();
    },
    { enabled: phase.name === "session" && !sending },
  );

  useEffect(() => {
    alive.current = true;
    void load();
    return () => {
      alive.current = false;
    };
    // Uma janela por caixa: ela nasce, lê e morre com a abertura. Trocar de pátio ou de organização remonta.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** "Conferir de novo", depois de uma releitura que também falhou. */
  const check = () => singleFlight(load);

  return { phase, detail, notice, sending, needsReason, open, close, check, showMore, canShowMore: detail !== null && detail.receipts.length < Math.min(detail.receiptTotal, MAX_RECEIPTS) };
}
