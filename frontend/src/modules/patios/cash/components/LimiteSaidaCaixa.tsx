import { useState, type FormEvent } from "react";

import { Button } from "../../../../components/ui";
import { formatMoney } from "../../charges/charges.adapter";
import { parseDrawerAmount } from "../../release/cash/yard-cash-session.adapter";
import type { ReleaseApiContext } from "../../release/release.types";
import { saveCashOutLimit } from "../cash-page.service";
import type { CashSource } from "../cash-page.types";
import { useCashAct } from "../useCashOut";
import { Aviso, CaixaJanela } from "./CaixaJanela";

// B-CAIXA-SAIDAS F3 — o limite até onde o atendente paga sozinho. Só para quem autoriza.

const MIN_CENTS = 100;
const MAX_CENTS = 1_000_000;

export function LimiteSaidaCaixa({ source, context, onChanged }: { readonly source: CashSource<string>; readonly context: ReleaseApiContext; readonly onChanged: () => void }) {
  const [open, setOpen] = useState(false);
  if (source.forbidden) return null;
  return (
    <div className="cx-limite">
      <span>Limite de pagamento do caixa: <b>{source.data ? formatMoney(source.data) : source.failed ? "não foi possível ler" : "…"}</b></span>
      {source.data ? <button type="button" className="pat-link" onClick={() => setOpen(true)}>Mudar o limite</button> : source.failed ? <button type="button" className="pat-link" onClick={onChanged}>Tentar de novo</button> : null}
      {open && source.data ? <Janela current={source.data} context={context} onChanged={onChanged} onClose={() => setOpen(false)} /> : null}
    </div>
  );
}

function Janela({ current, context, onChanged, onClose }: { readonly current: string; readonly context: ReleaseApiContext; readonly onChanged: () => void; readonly onClose: () => void }) {
  const { busy, notice, run } = useCashAct(onChanged);
  const [value, setValue] = useState(current.replace(".", ","));
  const [missing, setMissing] = useState(false);
  async function save(event: FormEvent): Promise<void> {
    event.preventDefault();
    // "50.00" vira 5000 só tirando o ponto: nenhuma conta com dinheiro aqui.
    const cents = Number((parseDrawerAmount(value) ?? "0").replace(".", ""));
    if (cents < MIN_CENTS || cents > MAX_CENTS) return setMissing(true);
    if (!(await run(() => saveCashOutLimit(context, cents)))) return;
    onChanged();
    onClose();
  }
  return (
    <CaixaJanela title="Limite de pagamento do caixa" busy={busy} onClose={onClose}>
      <form className="quitacao" noValidate aria-label="Limite de pagamento do caixa" onSubmit={(event) => void save(event)}>
        {notice ? <Aviso notice={notice} /> : null}
        <div className="quitacao__colunas cx-janela__duas">
          <section className="quitacao__coluna">
            <label className="ui-field">
              <span>Limite (R$) *</span>
              <input className="ui-input" name="limite" inputMode="decimal" autoComplete="off" value={value} disabled={busy} aria-invalid={missing} data-foco="" onChange={(event) => { setMissing(false); setValue(event.target.value); }} />
            </label>
            {missing ? <p className="quitacao__erro" role="alert">O limite vai de R$ 1,00 a R$ 10.000,00.</p> : null}
          </section>
          <section className="quitacao__coluna"><p className="quitacao__ajuda">Pagamentos até esse valor saem na hora; acima, só com a sua autorização. Vale para todos os pátios, a partir do próximo pagamento.</p></section>
        </div>
        <footer className="quitacao__rodape">
          <Button type="button" variant="secondary" disabled={busy} onClick={onClose}>Voltar</Button>
          <Button type="submit" disabled={busy}>{busy ? "Salvando…" : "Salvar"}</Button>
        </footer>
      </form>
    </CaixaJanela>
  );
}
