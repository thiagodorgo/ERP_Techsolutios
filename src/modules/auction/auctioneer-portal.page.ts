import type { AuctioneerDispatch } from "./auctioneer-portal.repository.js";

const escapes: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const text = (value: string): string => value.replace(/[&<>"']/g, (char) => escapes[char]!);

const STYLE = `
*{box-sizing:border-box}body{margin:0;background:#f4f6fa;color:#14213d;font:16px/1.5 system-ui,sans-serif}
main{max-width:1000px;margin:0 auto;padding:24px 16px}h1{font-size:24px;margin:0 0 4px}h2{font-size:18px;margin:0}
p{margin:4px 0 12px;color:#475569}.box{background:#fff;border:1px solid #d9e0ea;border-radius:12px;padding:16px;margin:16px 0}
label{display:block;font-weight:600;margin-bottom:6px}input[type=password]{width:100%;min-height:44px;padding:8px 12px;border:1px solid #94a3b8;border-radius:8px;font:inherit}
button{min-height:44px;padding:8px 18px;border:1px solid #1d4ed8;border-radius:8px;background:#1d4ed8;color:#fff;font:inherit;font-weight:600;cursor:pointer}
button.second{background:#fff;color:#1d4ed8}button:focus-visible,input:focus-visible,summary:focus-visible{outline:3px solid #f59e0b;outline-offset:2px}
.actions{display:flex;flex-wrap:wrap;gap:12px;margin-top:12px}.ok{color:#166534;font-weight:600}.warn{color:#991b1b;font-weight:600}
summary{min-height:44px;display:flex;align-items:center;cursor:pointer;color:#1d4ed8;font-weight:600}.scroll{overflow-x:auto}
table{width:100%;border-collapse:collapse}th,td{text-align:left;padding:8px;border-top:1px solid #e2e8f0;white-space:nowrap}`;

function page(title: string, body: string): string {
  return "<!doctype html><html lang=\"pt-BR\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">" +
    `<title>${text(title)}</title><style>${STYLE}</style></head><body><main>${body}</main></body></html>`;
}

/** `base` é o caminho público do acesso; a chave vai no corpo do formulário e nunca no endereço. */
export function entryPage(base: string, message?: string): string {
  return page("Portal do leiloeiro", "<h1>Portal do leiloeiro</h1><p>Informe a chave de acesso que a organização entregou a você.</p>" +
    `<form class="box" method="post" action="${text(base)}">` +
    (message ? `<p class="warn" role="alert">${text(message)}</p>` : "") +
    "<label for=\"chave\">Chave de acesso</label><input id=\"chave\" name=\"chave\" type=\"password\" autocomplete=\"off\" required maxlength=\"120\">" +
    "<div class=\"actions\"><button>Entrar</button></div></form>");
}

export function messagePage(message: string, base: string): string {
  return page("Portal do leiloeiro", `<h1>Portal do leiloeiro</h1><p class="warn" role="alert">${text(message)}</p>` +
    `<p><a href="${text(base)}">Voltar para a entrada</a></p>`);
}

const day = (value: Date): string => new Intl.DateTimeFormat("pt-BR", { timeZone: "UTC" }).format(value);
const moment = (value: Date): string =>
  new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" }).format(value);

function dispatchBox(base: string, session: string, dispatch: AuctioneerDispatch): string {
  const form = (action: string, label: string, second: boolean) =>
    `<form method="post" action="${text(base)}/${action}"><input type="hidden" name="sessao" value="${text(session)}">` +
    `<input type="hidden" name="envio" value="${text(dispatch.id)}"><button${second ? " class=\"second\"" : ""}>${label}</button></form>`;
  const lots = dispatch.lots.map((lot) =>
    `<tr><td>${text(lot.lotNumber ?? "Sem número")}</td><td>${text(lot.plate ?? "Sem placa")}</td><td>${text(lot.model ?? "Não informado")}</td>` +
    `<td>${lot.withdrawn ? "<span class=\"warn\">Retirado do leilão</span>" : "No leilão"}</td></tr>`).join("");
  return `<section class="box"><h2>${text(dispatch.eventName)}</h2>` +
    `<p>Leilão em ${day(dispatch.auctionOn)}. Envio ${dispatch.version}, com ${dispatch.lots.length} ${dispatch.lots.length === 1 ? "lote" : "lotes"}.</p>` +
    (dispatch.confirmedAt ? `<p class="ok">Recebimento confirmado em ${text(moment(dispatch.confirmedAt))}</p>` : "") +
    `<div class="actions">${form("pacote", "Baixar fotos e dados", false)}${dispatch.confirmedAt ? "" : form("confirmar", "Confirmar recebimento", true)}</div>` +
    `<details><summary>Ver os lotes</summary><div class="scroll"><table><thead><tr><th scope="col">Lote</th><th scope="col">Placa</th><th scope="col">Modelo</th><th scope="col">Situação</th></tr></thead><tbody>${lots}</tbody></table></div></details></section>`;
}

export function dispatchesPage(input: {
  readonly base: string; readonly session: string; readonly auctioneerName: string;
  readonly dispatches: readonly AuctioneerDispatch[]; readonly notice?: string;
}): string {
  return page("Seus lotes", `<h1>Seus lotes</h1><p>${text(input.auctioneerName)}</p>` +
    (input.notice ? `<p class="ok" role="status">${text(input.notice)}</p>` : "") +
    (input.dispatches.map((dispatch) => dispatchBox(input.base, input.session, dispatch)).join("") ||
      "<section class=\"box\"><h2>Nenhum lote enviado</h2><p>Quando a organização enviar um lote a você, ele aparece aqui.</p></section>"));
}
