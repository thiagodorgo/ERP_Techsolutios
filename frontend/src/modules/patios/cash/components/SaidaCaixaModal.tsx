import { Camera, CircleCheck, Clock } from "lucide-react";
import { useState, type FormEvent, type ReactNode } from "react";

import { Button } from "../../../../components/ui";
import { formatMoney } from "../../charges/charges.adapter";
import { cashMoment, parseDrawerAmount } from "../../release/cash/yard-cash-session.adapter";
import type { YardCashLine } from "../../release/cash/yard-cash-session.types";
import type { ReleaseApiContext } from "../../release/release.types";
import type { CashOutBody } from "../cash-page.service";
import type { CashOutAnswer, DrawerKind } from "../cash-page.types";
import { useCashOut, type CashOutDraft } from "../useCashOut";
import { Aviso, CaixaJanela, Fato } from "./CaixaJanela";

// B-CAIXA-SAIDAS F3 — "Pagar despesa" e "Retirada"; B-CAIXA-ENTRADA-AVULSA — "Entrada" (dinheiro que não vem de veículo). Tela-modelo: `CaixaPatioModal`. O servidor decide se paga agora ou se
// espera o gestor; a tela só diz o que ele respondeu.

const TITLES: Readonly<Record<DrawerKind, string>> = { expense: "Pagar despesa", withdrawal: "Retirada", supply: "Entrada" };
const TYPES: Readonly<Record<DrawerKind, string>> = { expense: "Despesa do pátio", withdrawal: "Retirada da gaveta", supply: "Entrada avulsa" };
const DESTINATIONS: Readonly<Record<DrawerKind, string>> = { expense: "Para quem", withdrawal: "Para onde", supply: "Motivo" };
const VERBS: Readonly<Record<DrawerKind, string>> = { expense: "Pagar", withdrawal: "Retirar", supply: "Registrar entrada de" };

type Missing = "description" | "destination" | "responsible" | "amount" | "receipt";
const long = (value: string) => value.trim().length >= 3;

export function SaidaCaixaModal({ kind, line, live, stored, context, userId, limit, onChanged, onClose }: {
  readonly kind: DrawerKind;
  /** O pátio com o caixa aberto; "Deve ter na gaveta" vem dele, do servidor. */
  readonly line: YardCashLine;
  /** O caixa desta janela é o que está aberto agora? Um envio antigo se resolve no caixa dele, e nada novo nasce ali. */
  readonly live: boolean;
  readonly stored: CashOutBody | null;
  readonly context: ReleaseApiContext;
  readonly userId: string | undefined;
  /** Só quem autoriza lê o limite; para os outros é null, e a frase fala sem o valor. */
  readonly limit: string | null;
  readonly onChanged: (answer: CashOutAnswer | null) => void;
  readonly onClose: () => void;
}) {
  const cash = line.current!;
  const { phase, notice, sending, send, resend, hasStoredReceipt } = useCashOut({
    context, userId, stored, onChanged,
    origin: { kind, cashSessionId: cash.id, yardId: line.yardId, yardName: line.yardName, openedBy: cash.openedBy, openedAt: cash.openedAt },
  });
  const [description, setDescription] = useState(stored?.description ?? "");
  const [destination, setDestination] = useState(stored?.destination ?? "");
  const [responsible, setResponsible] = useState(stored?.responsible_name ?? "");
  const [amount, setAmount] = useState(stored?.amount.replace(".", ",") ?? "");
  const [file, setFile] = useState<File | null>(null);
  const [missing, setMissing] = useState<Missing | null>(null);
  const expense = kind === "expense";
  const supply = kind === "supply";
  const typed = parseDrawerAmount(amount);
  const value = typed !== null && /[1-9]/.test(typed) ? typed : null;

  function handleSubmit(event: FormEvent): void {
    event.preventDefault();
    if (expense && !long(description)) return setMissing("description");
    if (!long(destination)) return setMissing("destination");
    if (!expense && !long(responsible)) return setMissing("responsible");
    if (value === null) return setMissing("amount");
    if (expense && !file && !hasStoredReceipt) return setMissing("receipt"); // RECEIPT_REQUIRED
    setMissing(null);
    const draft: CashOutDraft = { kind, amount: value, destination: destination.trim(), ...(expense ? { description: description.trim() } : { responsible_name: responsible.trim() }) };
    void send(draft, file);
  }

  const error = (name: Missing, text: string) => (missing === name ? <p className="quitacao__erro" role="alert">{text}</p> : null);
  const field = (name: string, id: Missing, label: string, current: string, set: (value: string) => void, extra: { readonly max?: number; readonly focus?: boolean; readonly money?: boolean; readonly error: string }) => (
    <div className="cx-janela__campo">
      <label className="ui-field">
        <span>{`${label} *`}</span>
        <input
          className="ui-input" name={name} autoComplete="off" value={current} disabled={sending} maxLength={extra.max} aria-invalid={missing === id} data-foco={extra.focus ? "" : undefined}
          {...(extra.money ? { inputMode: "decimal" as const, placeholder: "0,00" } : {})}
          onChange={(event) => { setMissing(null); set(event.target.value); }}
        />
      </label>
      {error(id, extra.error)}
    </div>
  );

  function body(): ReactNode {
    if (phase.name === "done") return <Desfecho phase={phase} kind={kind} live={live} onClose={onClose} />;
    if (phase.name === "unknown") {
      return (
        <>
          <Aviso notice={notice ?? { tone: "warning", title: "Um envio ficou sem resposta", text: `Envie de novo para saber se ele foi registrado. A mesma ${supply ? "entrada" : "saída"} não é registrada duas vezes.` }} />
          <dl className="quitacao__fatos cx-janela__linha">
            <Fato label="Valor" strong>{formatMoney(phase.body.amount)}</Fato>
            <Fato label={DESTINATIONS[kind]}>{phase.body.destination}</Fato>
          </dl>
          <footer className="quitacao__rodape">
            <Button type="button" variant="secondary" disabled={sending} onClick={onClose}>Fechar janela</Button>
            <Button type="button" disabled={sending} data-foco="" onClick={() => void resend()}>{sending ? "Enviando…" : "Enviar de novo"}</Button>
          </footer>
        </>
      );
    }
    if (!live) {
      return (
        <>
          <Aviso notice={{ tone: "info", title: "Nada foi registrado", text: `${notice?.text ?? ""} Se ainda precisar, comece de novo no caixa aberto.`.trim() }} />
          <footer className="quitacao__rodape"><Button type="button" data-foco="" onClick={onClose}>Voltar ao caixa</Button></footer>
        </>
      );
    }
    return (
      <form className="quitacao" onSubmit={handleSubmit} noValidate aria-label={TITLES[kind]}>
        {notice ? <Aviso notice={phase.name === "form" && phase.short ? { ...notice, text: `Não há ${formatMoney(phase.short)} na gaveta. Quanto deve ter: ${formatMoney(cash.expected)}` } : notice} /> : null}
        <div className="quitacao__colunas cx-janela__saida">
          <section className="quitacao__coluna">
            <h3>{TYPES[kind]}</h3>
            {expense
              ? field("descricao", "description", "O que é? (ex.: material de limpeza)", description, setDescription, { max: 200, focus: true, error: "Diga o que é, com pelo menos 3 letras." })
              : supply
              ? field("motivo", "destination", "Por que entra? (ex.: reforço de troco)", destination, setDestination, { max: 200, focus: true, error: "Diga por que o dinheiro entra, com pelo menos 3 letras." })
              : field("destino", "destination", "Para onde vai o dinheiro? (ex.: depósito no banco)", destination, setDestination, { max: 200, focus: true, error: "Diga para onde vai o dinheiro." })}
            {expense
              ? field("destino", "destination", "Para quem ou para quê? (nome de quem recebe)", destination, setDestination, { max: 200, error: "Diga quem recebe, com pelo menos 3 letras." })
              : field("quem", "responsible", supply ? "De quem veio? (nome de quem entregou)" : "Nome de quem levou", responsible, setResponsible, { max: 120, error: supply ? "Escreva o nome de quem entregou o dinheiro." : "Escreva o nome de quem levou." })}
          </section>
          <section className="quitacao__coluna">
            <h3>{supply ? "Valor" : "Valor e comprovante"}</h3>
            {field("valor", "amount", "Quanto? (R$)", amount, setAmount, { money: true, error: "Informe o valor em reais, como 35,00." })}
            {supply ? null : <div className="ui-field">
              <span>{expense ? "Foto do comprovante *" : "Foto do comprovante (se tiver)"}</span>
              <label className="pat-btn cx-foto" aria-disabled={sending}>
                <Camera size={16} aria-hidden="true" />
                <span className="cx-foto__nome">{file?.name ?? (hasStoredReceipt ? "Foto já anexada" : "Tirar ou anexar foto")}</span>
                <input className="sr-only" type="file" name="comprovante" accept="image/*" disabled={sending} aria-invalid={missing === "receipt"} onChange={(event) => { setMissing(null); setFile(event.target.files?.[0] ?? null); }} />
              </label>
            </div>}
            {error("receipt", "Anexe a foto do comprovante para pagar")}
          </section>
          <section className="quitacao__coluna">
            <h3>Confira antes</h3>
            <dl className="quitacao__fatos">
              <Fato label="Deve ter na gaveta" strong>{formatMoney(cash.expected)}</Fato>
              <Fato label={supply ? "Vai entrar" : "Vai sair"}>{value ? formatMoney(value) : "Ainda não informado"}</Fato>
            </dl>
            <p className="quitacao__ajuda">
              {supply ? "Soma na gaveta e não conta como recebimento de veículo." : `${limit ? `Acima de ${formatMoney(limit)} o gestor autoriza.` : "Acima do limite do caixa, o gestor autoriza."} Até lá, nada sai da gaveta.`}
            </p>
          </section>
        </div>
        <footer className="quitacao__rodape">
          <Button type="button" variant="secondary" disabled={sending} onClick={onClose}>Voltar</Button>
          <Button type="submit" disabled={sending}>{sending ? "Enviando…" : value ? `${VERBS[kind]} ${formatMoney(value)}` : supply ? "Registrar entrada" : VERBS[kind]}</Button>
        </footer>
      </form>
    );
  }

  return (
    <CaixaJanela title={TITLES[kind]} subtitle={<><strong>{line.yardName}</strong>{`, caixa aberto por ${cash.openedBy} ${cashMoment(cash.openedAt, new Date())}`}</>} busy={sending} step={phase.name} onClose={onClose}>
      {body()}
    </CaixaJanela>
  );
}

function Desfecho({ phase, kind, live, onClose }: { readonly live: boolean; readonly phase: Extract<ReturnType<typeof useCashOut>["phase"], { name: "done" }>; readonly kind: DrawerKind; readonly onClose: () => void }) {
  const { answer, body, doubt } = phase;
  const done = answer.status === "paid";
  const text = done
    ? live ? `${kind === "supply" ? "Entrou na" : "Saiu da"} gaveta. A linha está aberta no movimento de hoje.` : "Este envio já valeu, no caixa em que foi feito. Não envie de novo."
    : kind === "supply" ? "Esta entrada já foi registrada e estornada. O dinheiro não está mais na gaveta."
    : answer.status === "pending" ? "Enviado para o gestor. Nada saiu da gaveta ainda."
    : answer.status === "rejected" ? "O gestor recusou este pedido. Nada saiu da gaveta."
    : "Esta saída já foi registrada e estornada. O dinheiro voltou para a gaveta.";
  const Icon = done ? CircleCheck : Clock;
  return (
    <>
      <p className={done ? "quitacao__registrada" : "quitacao__registrada cx-janela__espera"} role="status"><Icon size={18} aria-hidden="true" /> {text}</p>
      {answer.status === "pending" && answer.limit ? (
        <p className="quitacao__ajuda">{`O limite do pátio é de ${formatMoney(answer.limit.value)} por dia. Antes deste pedido, o pátio já tinha usado ${formatMoney(answer.limit.used)} hoje. Pedido que espera o gestor também conta.`}</p>
      ) : null}
      {doubt ? (
        <Aviso notice={{ tone: "warning", title: "Confira o valor na página", text: "Um envio anterior desta janela tinha ficado sem resposta e pode ser o que valeu, com os dados de antes." }} />
      ) : (
        <dl className="quitacao__fatos cx-janela__linha">
          <Fato label="Valor" strong>{formatMoney(body.amount)}</Fato>
          <Fato label={DESTINATIONS[kind]}>{body.destination}</Fato>
          {body.description ? <Fato label="O que é">{body.description}</Fato> : null}
          {body.responsible_name ? <Fato label={kind === "supply" ? "De quem veio" : "Quem levou"}>{body.responsible_name}</Fato> : null}
        </dl>
      )}
      <footer className="quitacao__rodape"><Button type="button" data-foco="" onClick={onClose}>Voltar ao caixa</Button></footer>
    </>
  );
}
