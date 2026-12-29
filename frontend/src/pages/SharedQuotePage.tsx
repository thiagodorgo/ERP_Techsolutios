import { Printer } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { StatePanel, StatePanelAction } from "../components/patterns";
import { Button, Skeleton } from "../components/ui";
import { readFrontendEnv } from "../config/env";
import { moneyLabel } from "../modules/fleet/purchasing/total";

// P-COTACAO-PAGINA-DO-FORNECEDOR — a página que o fornecedor abre pelo link da cotação (`/cotacao#t=<código>`), sem login.
// Mostra só o que a rota pública devolve (fornecedor, título, itens e total). O código vem no fragmento, que não vai ao
// servidor da página, e sai da barra de endereço antes do pedido. O link ABRE UMA VEZ SÓ: por isso há um único pedido por
// abertura, e a página oferece a impressão para guardar o que foi recebido.

export type SharedQuote = {
  readonly supplier: string | null;
  readonly title: string;
  readonly total: string;
  readonly items: readonly { readonly description: string; readonly partNumber: string | null; readonly quantity: string; readonly unitValue: string }[];
};

type Result = { readonly status: "ready"; readonly quote: SharedQuote } | { readonly status: "gone" | "busy" | "error" };

async function openSharedQuote(token: string): Promise<Result> {
  try {
    const response = await fetch(`${readFrontendEnv("VITE_API_BASE_URL", "/api/v1")}/purchase-quotes/shared/${encodeURIComponent(token)}`,
      { cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer" });
    if (response.status === 404) return { status: "gone" };
    if (response.status === 429) return { status: "busy" };
    if (!response.ok) return { status: "error" };
    const { data } = (await response.json()) as { data?: SharedQuote };
    return data && Array.isArray(data.items) ? { status: "ready", quote: data } : { status: "error" };
  } catch {
    return { status: "error" };
  }
}

export function SharedQuotePage() {
  const [result, setResult] = useState<Result | { readonly status: "loading" }>({ status: "loading" });
  // O pedido é guardado: remontar o efeito não abre o link de novo (ele só abre uma vez).
  const request = useRef<Promise<Result> | null>(null);

  useEffect(() => {
    let active = true;
    if (!request.current) {
      const token = new URLSearchParams(window.location.hash.replace(/^#/, "")).get("t");
      if (token) window.history.replaceState(null, "", window.location.pathname);
      request.current = token ? openSharedQuote(token) : Promise.resolve<Result>({ status: "gone" });
    }
    void request.current.then((next) => { if (active) setResult(next); });
    return () => { active = false; };
  }, []);

  return (
    <main className="cotacao-publica">
      <div className="cotacao-publica__folha">
        {result.status === "loading" ? <Skeleton lines={6} /> : null}
        {result.status === "gone" ? (
          <StatePanel tone="forbidden" title="Este link não vale mais" detail="Ele abre uma única vez e tem prazo. Peça um link novo a quem enviou a cotação." />
        ) : null}
        {result.status === "busy" ? (
          <StatePanel tone="error" title="Muitas tentativas" detail="Aguarde alguns minutos e abra o link de novo." />
        ) : null}
        {result.status === "error" ? (
          <StatePanel tone="error" title="Não foi possível abrir a cotação" detail="Peça um link novo a quem enviou a cotação."
            actions={<StatePanelAction label="Voltar ao início" onClick={() => window.location.assign("/")} />} />
        ) : null}
        {result.status === "ready" ? <QuoteSheet quote={result.quote} /> : null}
      </div>
    </main>
  );
}

export function QuoteSheet({ quote }: { readonly quote: SharedQuote }) {
  return (
    <>
      <header className="cotacao-publica__topo">
        <div>
          <p className="cotacao-publica__kicker">Cotação de compra</p>
          <h1>{quote.title}</h1>
          {quote.supplier ? <p>Fornecedor: {quote.supplier}</p> : null}
        </div>
        <Button type="button" variant="secondary" className="cotacao-publica__imprimir" onClick={() => window.print()}>
          <Printer size={15} aria-hidden /> Imprimir
        </Button>
      </header>
      <p className="cotacao-publica__aviso">Este link abre uma única vez. Imprima ou salve a página antes de fechar.</p>
      <div className="cotacao-publica__rolagem">
        <table className="pat-ab-table">
          <thead><tr><th>Item</th><th>Código da peça</th><th>Quantidade</th><th>Valor unitário</th></tr></thead>
          <tbody>
            {quote.items.map((item, index) => (
              <tr key={index}>
                <td>{item.description}</td>
                <td>{item.partNumber ?? "—"}</td>
                <td>{item.quantity}</td>
                <td>{moneyLabel(item.unitValue)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="cotacao-publica__total">Total: <strong>{moneyLabel(quote.total)}</strong></p>
    </>
  );
}
