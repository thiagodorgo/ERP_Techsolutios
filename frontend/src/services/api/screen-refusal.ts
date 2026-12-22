import { useSyncExternalStore } from "react";

// B-GRV-TELA-OPERACAO-PATIO (F3) — o que a tela não conseguiu ler ou fazer, por página, para o aviso do shell
// (`ScreenRefusalBanner`). O erro continua subindo para quem chamou: aqui só fica o motivo, em português, mesmo quando o
// serviço engole a falha. Nunca guarda rota, chave ou código.

export type ScreenNotice = {
  readonly page: string;
  readonly kind: "read" | "action" | "unread";
  readonly label: string;
  readonly retry?: () => void;
};

// Primeira linha que casar vence: as partes do processo vêm antes do processo.
const PARTS: readonly (readonly [RegExp, string])[] = [
  [/^\/impound-processes\/[^/]+\/inspection/, "a vistoria"],
  [/^\/impound-processes\/[^/]+\/(release|judicial-exit)/, "a liberação do veículo"],
  [/^\/impound-processes\/[^/]+\/charges\/settle/, "a quitação"],
  [/^\/impound-processes\/([^/]+\/charges|entry-charge)/, "os valores do pátio"],
  [/^\/impound-processes\/([^/]+\/auction|auction-funnel)/, "o leilão"],
  [/^\/impound-processes\/[^/]+\/notifications|^\/impound-notifications/, "as notificações do processo"],
  [/^\/impound-processes\/[^/]+\/(events|verify)/, "o histórico do processo"],
  [/^\/impound-processes/, "os processos do pátio"],
  [/^\/impound-presentations/, "as apresentações"],
  [/^\/patios\/dashboard/, "os indicadores dos pátios"],
  [/^\/(yards|yard-areas|yard-spots)/, "os pátios e as vagas"],
  [/^\/(price-tables|tariffs)/, "as tabelas de preço"],
  [/^\/provider-vehicles/, "os reboques"],
  [/^\/operator-profiles/, "os profissionais"],
  [/^\/suppliers/, "os fornecedores"],
  [/^\/branches/, "as filiais"],
  [/^\/teams/, "as equipes"],
  [/^\/financial-titles/, "os títulos financeiros"],
];
const UNNAMED_PART = "uma parte desta tela";

// Contadores do menu, lidos em toda página: a falta deles não é falta desta tela.
const MENU_COUNTERS = /^\/(notifications\/unread-count|approvals\/pending)/;

export function partLabel(path: string): string {
  const clean = path.replace(/\?.*$/, "");
  return PARTS.find(([pattern]) => pattern.test(clean))?.[1] ?? UNNAMED_PART;
}

let notices: readonly ScreenNotice[] = [];
const listeners = new Set<() => void>();

function update(next: readonly ScreenNotice[]): void {
  notices = next;
  for (const listener of listeners) listener();
}

export function currentPage(): string {
  return typeof window === "undefined" ? "" : window.location?.pathname ?? "";
}

export function reportScreenRefusal(input: { readonly method: string; readonly path: string; readonly page: string }): void {
  if (MENU_COUNTERS.test(input.path)) return;
  add({ page: input.page, kind: input.method === "GET" ? "read" : "action", label: partLabel(input.path) });
}

/** Leitura que falhou (não é "não existe"): a página avisa e oferece tentar de novo. */
export function reportUnreadPart(input: { readonly page: string; readonly label: string; readonly retry: () => void }): void {
  clearUnreadPart(input.page, input.label);
  add({ ...input, kind: "unread" });
}

export function clearUnreadPart(page: string, label: string): void {
  const next = notices.filter((notice) => !(notice.kind === "unread" && notice.page === page && notice.label === label));
  if (next.length !== notices.length) update(next);
}

export function clearScreenNotices(page: string): void {
  const next = notices.filter((notice) => notice.page !== page);
  if (next.length !== notices.length) update(next);
}

function add(notice: ScreenNotice): void {
  const repeated = notices.some((item) => item.page === notice.page && item.kind === notice.kind && item.label === notice.label);
  if (!repeated) update([...notices, notice]);
}

export function useScreenNotices(page: string): readonly ScreenNotice[] {
  const all = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => notices,
    () => notices,
  );
  return all.filter((notice) => notice.page === page);
}
