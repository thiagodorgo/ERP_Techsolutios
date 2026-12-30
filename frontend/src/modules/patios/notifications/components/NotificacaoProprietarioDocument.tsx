import { StatePanel } from "../../../../components/patterns/StatePanel";
import { Printer, X } from "lucide-react";
import type { CSSProperties } from "react";
import { useEffect, useState } from "react";

import { Button, Modal, Skeleton } from "../../../../components/ui";
import { ApiError } from "../../../../services/api/client";
import { decodeImageInBrowser } from "../../../../lib/imagem-decodificada";
import { revokeAttachmentUrl } from "../../../attachments/attachments.service";
import { BranchLetterhead, branchDisplayName } from "../../../registry/branches/components/BranchLetterhead";
import { formatBranchAddress, formatCnpj } from "../../../registry/branches/branches.adapter";
import {
  isIssuingLogoSettled,
  useIssuingLogo,
  type IssuingBranchState,
  type IssuingLogoState,
} from "../../../registry/branches/useIssuingBranch";
import { formatDateTime } from "../../processes/processes.adapter";
import { getProcess } from "../../processes/processes.service";
import type { ProcessDetail } from "../../processes/processes.types";
import { isIssuingLetterheadSettled, useIssuingLetterhead, type IssuingLetterheadState } from "../../processes/useIssuingLetterhead";
import { formatInstantDate } from "../notifications.adapter";
import { fetchDispatchLetter, fetchLetterSealImage } from "../notifications.service";
import type {
  NotificationDispatch,
  NotificationLetter,
  NotificationLetterAddress,
  NotificationLetterPerson,
  NotificationsApiContext,
} from "../notifications.types";

// B-LEG-M12-11b (emenda E-M12-11b-A2-A3, item 2' — decisão do dono de 03/12: "Pode usar o modelo do sistema antigo
// para notificação da empresa"). Documento IMPRIMÍVEL da notificação ao proprietário, no MODELO do sistema antigo
// (edital de notificação de retirada: marca da empresa no topo, título, texto fixo com a base legal e a tabela do
// veículo com as 8 colunas do modelo). Os dados da empresa — nome, CNPJ, endereço, telefone e logo — vêm da FILIAL
// do pátio do processo, cadastrada no ERP; nada do texto do sistema antigo que fosse dado real (município, endereço,
// telefone, contrato) foi copiado. Adaptação declarada: no sistema antigo o edital é mensal e lista vários veículos;
// aqui ele sai por veículo, a partir da ação "Registrar emissão" da fila. O console não devolve o nome do proprietário
// (§2.8): a coluna "Proprietário" leva o rótulo do destinatário que o operador digitou, e o agente financeiro, que o
// ERP não guarda, sai "—" (nada se inventa). Impressão CLIENT-SIDE (window.print), mesmo padrão do comprovante.

const overlay: CSSProperties = { position: "fixed", inset: 0, background: "rgba(15,23,42,.5)", display: "flex", alignItems: "flex-start", justifyContent: "center", padding: 24, overflow: "auto", zIndex: 60 };
const sheet: CSSProperties = { background: "#FFFFFF", borderRadius: 12, width: "min(860px, 100%)", boxShadow: "0 20px 45px rgba(15,23,42,.25)" };
const header: CSSProperties = { display: "flex", alignItems: "center", justifyContent: "space-between", padding: "16px 20px", borderBottom: "1px solid #E2E8F0" };
const body: CSSProperties = { padding: "20px 24px" };
const titleStyle: CSSProperties = { fontSize: 16, fontWeight: 800, color: "#0F172A", margin: "4px 0 10px", textTransform: "uppercase" };
const textStyle: CSSProperties = { fontSize: 12, color: "#0F172A", lineHeight: 1.55, textAlign: "justify", margin: "0 0 14px" };
const table: CSSProperties = { width: "100%", borderCollapse: "collapse", fontSize: 11 };
const th: CSSProperties = { textAlign: "left", padding: "6px 8px", background: "#475569", color: "#FFFFFF", fontWeight: 600, border: "1px solid #334155" };
const td: CSSProperties = { textAlign: "left", padding: "6px 8px", background: "#F1F5F9", color: "#0F172A", border: "1px solid #CBD5E1" };
const foot: CSSProperties = { fontSize: 11, color: "#475569", marginTop: 14 };

const PRINT_STYLE = `@media print {
  body * { visibility: hidden !important; }
  .notificacao-proprietario-print, .notificacao-proprietario-print * { visibility: visible !important; }
  .notificacao-proprietario-print { position: absolute; left: 0; top: 0; width: 100%; box-shadow: none; }
  .notificacao-proprietario-noprint { display: none !important; }
}`;

/** As 8 colunas do modelo do sistema antigo, na mesma ordem. */
export const NOTIFICACAO_COLUMNS = [
  "Registro de ocorrência",
  "Proprietário",
  "Agente financeiro / arrendatário / credor",
  "Placa",
  "Chassi",
  "Marca",
  "Modelo",
  "Cor",
] as const;

function issuingCompany(
  state: IssuingBranchState,
  letterhead?: IssuingLetterheadState,
): { readonly name: string | null; readonly address: string | null; readonly phone: string | null } {
  if (letterhead?.status === "ready") {
    return {
      name: letterhead.letterhead.displayName,
      address: formatBranchAddress(letterhead.letterhead.address),
      phone: letterhead.letterhead.phone,
    };
  }
  if (state.status !== "ready") return { name: null, address: null, phone: null };
  return { name: branchDisplayName(state.branch), address: formatBranchAddress(state.branch), phone: state.branch.phone };
}

/** Texto fixo do modelo, com o depósito, o endereço e o telefone vindos da filial emissora. */
export function notificacaoBodyText(process: ProcessDetail, state: IssuingBranchState, letterhead?: IssuingLetterheadState): string {
  const company = issuingCompany(state, letterhead);
  const authority = process.originAuthority?.trim() || "A autoridade solicitante";
  const deposit = company.name ? `no depósito ${company.name}` : "no depósito responsável pela guarda";
  const address = company.address ? `, situado em ${company.address}` : "";
  const phone = company.phone ? `, telefone ${company.phone}` : "";
  return (
    `NOTIFICAÇÃO DE RETIRADA, NA FORMA A SEGUIR: ${authority}, com base na Lei Federal nº 13.160/2015, que dispõe sobre ` +
    "a retenção, remoção e leilão de veículos, faz saber a todos que a presente Notificação de Retirada virem, ou dela " +
    "conhecimento tiverem, especialmente ao proprietário, ou às pessoas comunicadas de venda, o agente financeiro, o " +
    "arrendatário do bem, entidade credora ou pessoa que tenha se sub-rogado nos direitos de propriedade, para retirarem " +
    "o veículo abaixo relacionado com base no Art. 5º da Resolução 623/2016 do CONTRAN, por estar acautelado " +
    `${deposit}${address}${phone}, com a devida quitação dos débitos a ele vinculados e regularizados, sob pena de ser ` +
    "incluído em procedimento de alienação em leilão público, preferencialmente por meio eletrônico."
  );
}

function monthYear(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const parts = new Intl.DateTimeFormat("pt-BR", { month: "2-digit", year: "numeric", timeZone: "America/Sao_Paulo" }).formatToParts(date);
  const month = parts.find((part) => part.type === "month")?.value ?? "";
  const year = parts.find((part) => part.type === "year")?.value ?? "";
  return month && year ? `${month}/${year}` : "";
}

/** Documento PURO (SSR-testável): quem chama resolve o processo e a filial emissora. */
export function NotificacaoProprietarioDocument({
  process,
  issuingBranch = { status: "unavailable" },
  issuingLetterhead,
  issuedAt,
  recipientLabel,
  fallbackName,
  printLogo,
}: {
  readonly process: ProcessDetail;
  readonly issuingBranch?: IssuingBranchState;
  readonly issuingLetterhead?: IssuingLetterheadState;
  /** B-LEG-IMPRESSOS-F2b (E4.1/E5.3) — logo do pátio carregado à parte do cadastro. */
  readonly printLogo?: IssuingLogoState;
  readonly issuedAt: string;
  readonly recipientLabel?: string | null;
  readonly fallbackName?: string | null;
}) {
  const cells = [
    process.incidentReportNumber ?? "—",
    recipientLabel?.trim() || "—",
    "—",
    process.vehicleUnidentified ? "sem placa" : process.vehiclePlate ?? "—",
    process.vehicleChassis ?? "—",
    process.vehicleBrand ?? "—",
    process.vehicleModel ?? "—",
    process.vehicleColor ?? "—",
  ];
  const letterhead = issuingLetterhead?.status === "ready" ? issuingLetterhead.letterhead : null;
  const cnpj = formatCnpj(letterhead?.cnpj ?? (issuingBranch.status === "ready" ? issuingBranch.branch.cnpj : null));
  return (
    <article className="notificacao-proprietario__doc">
      <BranchLetterhead state={issuingBranch} letterhead={letterhead} fallbackName={fallbackName} printLogo={printLogo} />
      <h1 style={titleStyle}>{`Notificação de retirada de veículo ${monthYear(issuedAt)}`.trim()}</h1>
      <p style={textStyle}>{notificacaoBodyText(process, issuingBranch, issuingLetterhead)}</p>
      <table style={table}>
        <thead>
          <tr>
            {NOTIFICACAO_COLUMNS.map((column) => (
              <th key={column} scope="col" style={th}>
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          <tr>
            {cells.map((cell, index) => (
              <td key={NOTIFICACAO_COLUMNS[index]} style={td}>
                {cell}
              </td>
            ))}
          </tr>
        </tbody>
      </table>
      <p style={foot}>
        {`Emitida em ${formatDateTime(issuedAt)}`}
        {cnpj ? ` · CNPJ do depósito ${cnpj}` : ""}
      </p>
    </article>
  );
}

// ── B-LEG-M08-05 fatia 21A — a CARTA ao proprietário no molde do sistema velho ────────────────────────────────
// D-DONO-0512-IMPRESSOS-IGUAL-LEGADO: mesmas linhas, rótulos, ordem, posições (pt, A4 retrato), tamanhos (8/12 pt) e
// negritos do documento velho; p.1 do proprietário e, havendo comprador ativo, p.2 do comprador no MESMO documento,
// repetindo o molde. Os dados vêm SÓ da carta auditada do backend (`NotificationLetter`) e do processo.
// Fica para a fatia 21B, depois do B-LEG-M08-05C (cadastros oficiais): o corpo (órgão, empresa e leiloeiro), o fecho
// com a cidade da filial, as duas assinaturas e o brasão do órgão à esquerda (sem cadastro, a posição fica sem
// imagem). Por isso esta carta ainda não é ligada à impressão; o edital acima continua onde está.

type Box = { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
/** Geometria das marcas da variante 70×70 (órgão, à esquerda) e 120×70 (organização, à direita), y=15 (E4.22 A2). */
export const CARTA_MARCAS_70_120: { readonly esquerda: Box; readonly direita: Box } = {
  esquerda: { x: 20, y: 15, width: 70, height: 70 },
  direita: { x: 450, y: 15, width: 120, height: 70 },
};

type CartaLinha = {
  readonly block: string;
  readonly x: number;
  readonly y: number;
  readonly size: 8 | 12;
  readonly bold: boolean;
  readonly text: string;
};

/** Sufixo do molde: só sai com valor; sem valor, nada (nem rótulo, nem traço). */
function suffix(label: string, value: string | null | undefined): string {
  if (!value) return "";
  return `${label}${value}`;
}

/** Endereço em uma linha, na ordem do molde: logradouro, número - complemento - bairro - cidade-UF - CEP. */
function cartaEndereco(address: NotificationLetterAddress | null): string {
  if (!address) return "";
  let line = address.street ?? "";
  if (address.number) line += `, ${address.number}`;
  for (const part of [address.complement, address.neighborhood, address.city]) if (part) line += ` - ${part}`;
  if (address.state) line += `-${address.state}`;
  if (address.postalCode) line += ` - CEP: ${address.postalCode}`;
  return line;
}

/** Veículo em uma linha, na ordem do molde: marca - modelo - Cor - Ano - Placas - Chassi - Renavan. */
function cartaVeiculo(process: ProcessDetail): string {
  let line = process.vehicleBrand ?? "";
  const parts: ReadonlyArray<readonly [string, string | number | null | undefined]> = [
    [" - ", process.vehicleModel],
    [" - Cor: ", process.vehicleColor],
    [" - Ano: ", process.vehicleYear],
    [" - Placas: ", process.vehicleUnidentified ? null : process.vehiclePlate],
    [" - Chassi: ", process.vehicleChassis],
    [" - Renavan: ", process.vehicleRenavam],
  ];
  for (const [label, value] of parts) if (value !== null && value !== undefined && value !== "") line += `${label}${value}`;
  return line;
}

/** As linhas de UMA página da carta, na ordem do molde (a pessoa da página e, só na p.1, o telefone). */
export function cartaLinhas(letter: NotificationLetter, process: ProcessDetail, page: 1 | 2): readonly CartaLinha[] {
  const person: NotificationLetterPerson | null = page === 1 ? letter.recipient : letter.buyer;
  const name = person?.name ? `${person.name}${suffix(" - CPF/CNPJ: ", person.documentNumber)}` : "";
  const address = `${cartaEndereco(person?.address ?? null)}${page === 1 ? suffix(" - Fone: ", letter.recipient.phone) : ""}`;
  const issuer = letter.issuer;
  return [
    { block: "titulo", x: 110, y: 150, size: 12, bold: false, text: "NOTIFICAÇÃO PARA RETIRADA DE VEÍCULO APREENDIDO" },
    { block: "destinatario-rotulo", x: 20, y: 180, size: 8, bold: false, text: "Notificação para o Sr(a): " },
    { block: "endereco-rotulo", x: 20, y: 190, size: 8, bold: false, text: "Endereço: " },
    { block: "veiculo-rotulo", x: 20, y: 200, size: 8, bold: false, text: "Veículo: " },
    { block: "destinatario-valor", x: 110, y: 180, size: 8, bold: true, text: name },
    { block: "endereco-valor", x: 60, y: 190, size: 8, bold: true, text: address },
    { block: "veiculo-valor", x: 55, y: 200, size: 8, bold: true, text: cartaVeiculo(process) },
    { block: "patio-fone", x: 20, y: 400, size: 8, bold: false, text: `Pátio Fone: ${issuer.branchPhone ?? ""}` },
    { block: "patio-endereco", x: 20, y: 410, size: 8, bold: false, text: `Endereço: ${issuer.branchAddress ?? ""}` },
    { block: "rodape-divisor", x: 60, y: 770, size: 8, bold: false, text: "_".repeat(107) },
    { block: "rodape-endereco", x: 140, y: 780, size: 8, bold: false, text: issuer.footer.address },
    { block: "rodape-telefone", x: 250, y: 790, size: 8, bold: false, text: "Telefone: " + issuer.footer.phone },
    { block: "rodape-email", x: 240, y: 800, size: 8, bold: false, text: issuer.footer.email },
  ];
}

const cartaPagina: CSSProperties = { position: "relative", width: "595pt", height: "842pt", background: "#FFFFFF", color: "#000000", fontFamily: "Helvetica, Arial, sans-serif", overflow: "hidden", breakAfter: "page" };

function CartaMarca({ side, box, logoUrl, fallbackName }: { readonly side: "esquerda" | "direita"; readonly box: Box; readonly logoUrl?: string | null; readonly fallbackName?: string | null }) {
  const style: CSSProperties = { position: "absolute", left: `${box.x}pt`, top: `${box.y}pt`, width: `${box.width}pt`, height: `${box.height}pt`, display: "flex", alignItems: "center", justifyContent: "center", fontSize: "8pt", textAlign: "center" };
  return (
    <div data-carta-marca={side} data-x={box.x} data-y={box.y} data-largura={box.width} data-altura={box.height} style={style}>
      {logoUrl ? <img src={logoUrl} alt={fallbackName ?? "Marca da organização"} style={{ width: "100%", height: "100%", objectFit: "contain" }} /> : (fallbackName ?? null)}
    </div>
  );
}

/** Carta PURA (SSR-testável): p.1 do proprietário; p.2 do comprador quando há. */
export function CartaProprietarioDocument({
  letter,
  process,
  logoUrl,
  sealUrl,
}: {
  readonly letter: NotificationLetter;
  readonly process: ProcessDetail;
  readonly sealUrl?: string;
  /** Logo da organização emissora, já decodificado (blob autenticado); sem logo, o nome da organização. */
  readonly logoUrl?: string | null;
}) {
  const pages: ReadonlyArray<1 | 2> = letter.buyer ? [1, 2] : [1];
  return (
    <article className="notificacao-proprietario__carta">
      {pages.map((page) => (
        <section key={page} data-carta-pagina={page} style={cartaPagina}>
          <CartaMarca side="esquerda" box={CARTA_MARCAS_70_120.esquerda} logoUrl={sealUrl} />
          <CartaMarca side="direita" box={CARTA_MARCAS_70_120.direita} logoUrl={logoUrl} fallbackName={letter.issuer.organizationName} />
          {cartaLinhas(letter, process, page).map((line) => (
            <p
              key={line.block}
              data-carta-bloco={line.block}
              data-x={line.x}
              data-y={line.y}
              data-tamanho={line.size}
              data-peso={line.bold ? "negrito" : "normal"}
              style={{ position: "absolute", left: `${line.x}pt`, top: `${line.y - line.size}pt`, margin: 0, fontSize: `${line.size}pt`, fontWeight: line.bold ? 700 : 400, whiteSpace: "pre", lineHeight: 1 }}
            >
              {line.text}
            </p>
          ))}
        </section>
      ))}
    </article>
  );
}

type ProcessLoad =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly process: ProcessDetail }
  | { readonly status: "forbidden" }
  | { readonly status: "error" };

/** Casca: busca o processo e a filial emissora, mostra os estados (§7) e só libera Imprimir com a marca decidida. */
export function NotificacaoProprietarioPrint({
  context,
  processId,
  recipientLabel,
  fallbackName,
  onClose,
}: {
  readonly context: NotificationsApiContext;
  readonly processId: string;
  readonly recipientLabel?: string | null;
  readonly fallbackName?: string | null;
  readonly onClose: () => void;
}) {
  const [load, setLoad] = useState<ProcessLoad>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [issuedAt] = useState(() => new Date().toISOString());

  useEffect(() => {
    let cancelled = false;
    setLoad({ status: "loading" });
    getProcess(context, processId)
      .then((process) => {
        if (cancelled) return;
        setLoad(process ? { status: "ready", process } : { status: "error" });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setLoad(error instanceof ApiError && error.status === 403 ? { status: "forbidden" } : { status: "error" });
      });
    return () => {
      cancelled = true;
    };
  }, [context, processId, attempt]);

  const yardId = load.status === "ready" ? load.process.yardId : null;
  // B-LEG-IMPRESSOS-F2b (E4.1/E5.3) — o logo vem à parte do cadastro; o cadastro não baixa imagem (modo external) e
  // Imprimir espera as DUAS decisões. Carregar logo ou imprimir não envia nem grava notificação.
  const issuingLetterhead = useIssuingLetterhead(load.status === "ready" ? context : undefined, load.status === "ready" ? processId : null);
  const printLogo = useIssuingLogo(load.status === "ready" ? context : undefined, yardId);
  const printReady = load.status === "ready" && isIssuingLetterheadSettled(issuingLetterhead) && isIssuingLogoSettled(printLogo);

  return (
    <div style={overlay} role="presentation">
      <style>{PRINT_STYLE}</style>
      <section className="notificacao-proprietario-print" style={sheet} role="dialog" aria-modal="true" aria-label="Notificação ao proprietário">
        <header style={header}>
          <div>
            <strong style={{ fontSize: 16, color: "#0F172A" }}>Notificação ao proprietário</strong>
            <p style={{ fontSize: 12, color: "#64748B", margin: "2px 0 0" }}>Modelo de notificação de retirada</p>
          </div>
          <div className="notificacao-proprietario-noprint" style={{ display: "flex", gap: 8 }}>
            <Button type="button" variant="secondary" size="sm" onClick={() => window.print()} disabled={!printReady} aria-label="Imprimir notificação">
              <Printer size={14} aria-hidden /> {printReady ? "Imprimir" : "Preparando…"}
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={onClose} aria-label="Fechar notificação">
              <X size={14} aria-hidden />
            </Button>
          </div>
        </header>
        <div style={body}>
          {load.status === "loading" ? <Skeleton lines={6} /> : null}
          {load.status === "forbidden" ? (
            <StatePanel embedded tone="forbidden" title="Acesso não permitido" detail={<>
              O seu perfil não pode ver os dados deste veículo.
            </>} />
          ) : null}
          {load.status === "error" ? (
            <StatePanel embedded tone="error" title="Não foi possível montar a notificação" detail={<>
              <span>Não foi possível carregar os dados do veículo. </span>
              <button type="button" className="pat-btn" onClick={() => setAttempt((value) => value + 1)}>
                Tentar de novo
              </button>
            </>} />
          ) : null}
          {load.status === "ready" ? (
            <NotificacaoProprietarioDocument
              process={load.process}
              issuingLetterhead={issuingLetterhead}
              printLogo={printLogo}
              issuedAt={issuedAt}
              recipientLabel={recipientLabel}
              fallbackName={fallbackName}
            />
          ) : null}
        </div>
      </section>
    </div>
  );
}

// ── B-LEG-M08-05b (T3) — imprimir a carta de UM envio ─────────────────────────────────────────────────────────
// A carta vem do servidor pelo envio (`POST …/letter` com `dispatch_id`): a reimpressão de um envio usa o endereço
// usado NAQUELE envio, nunca o vigente (A18). Imprimir só libera com a carta e o veículo carregados. Sem a permissão de
// dado pessoal o servidor devolve a carta restrita: ela sai sem o bloco de destinatário, Imprimir continua habilitado e
// a tela diz o porquê (A19). Cada abertura do nome e do endereço fica registrada no servidor.

export const CARTA_RESTRITA_AVISO = "Seu perfil não abre o nome e o endereço completos. A carta sai sem o bloco de destinatário.";

type LetterLoad =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly letter: NotificationLetter; readonly sealUrl?: string; readonly context: NotificationsApiContext; readonly dispatchId: string; readonly role?: string; readonly attempt: number }
  | { readonly status: "error"; readonly message: string; readonly needsSeal?: boolean };

function letterFailure(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.reason === "seal_selection_required" || error.reason === "seal_role_unavailable" || error.reason === "invalid_seal_role") return error.safeMessage;
    if (error.status === 403) return "O seu perfil não pode imprimir a carta deste envio.";
    if (error.status === 422) return "Este envio não tem pessoa do processo como destinatário: não há carta para imprimir.";
    if (error.status === 503) return "Não foi possível abrir os dados da carta agora. Nada foi impresso e nenhum dado saiu.";
  }
  return "Não foi possível abrir os dados da carta. Nada foi impresso e nenhum dado saiu.";
}

function dispatchOptionLabel(dispatch: NotificationDispatch): string {
  const address = dispatch.recipient?.hasAddress ? (dispatch.recipient.addressIsCurrent ? " · endereço atual" : " · endereço antigo") : "";
  return `Envio nº ${dispatch.sequence} · ${formatInstantDate(dispatch.sentAt)}${address}`;
}

export function CartaEnvioPrint({
  context,
  processId,
  notificationId,
  dispatches,
  initialDispatchId,
  onClose,
}: {
  readonly context: NotificationsApiContext;
  readonly processId: string;
  readonly notificationId: string;
  readonly dispatches: readonly NotificationDispatch[];
  readonly initialDispatchId: string;
  readonly onClose: () => void;
}) {
  const [dispatchId, setDispatchId] = useState(initialDispatchId);
  const [sealRole, setSealRole] = useState("");
  const [requestedSealRole, setRequestedSealRole] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const [processLoad, setProcessLoad] = useState<ProcessLoad>({ status: "loading" });
  const [letterLoad, setLetterLoad] = useState<LetterLoad>({ status: "loading" });

  useEffect(() => {
    let cancelled = false;
    getProcess(context, processId)
      .then((process) => {
        if (!cancelled) setProcessLoad(process ? { status: "ready", process } : { status: "error" });
      })
      .catch((error: unknown) => {
        if (!cancelled) setProcessLoad(error instanceof ApiError && error.status === 403 ? { status: "forbidden" } : { status: "error" });
      });
    return () => {
      cancelled = true;
    };
  }, [context, processId, attempt]);

  useEffect(() => {
    let cancelled = false;
    setLetterLoad({ status: "loading" });
    let sealUrl: string | undefined;
    fetchDispatchLetter(context, processId, notificationId, dispatchId, requestedSealRole)
      .then(async (result) => {
        if (cancelled) return;
        if (!result) {
          setLetterLoad({ status: "error", message: letterFailure(null) });
          return;
        }
        if (result.marks.authoritySeal) {
          sealUrl = await fetchLetterSealImage(context, processId, notificationId, result.marks.authoritySeal.attachmentId, requestedSealRole);
          await decodeImageInBrowser(sealUrl);
        }
        if (cancelled) revokeAttachmentUrl(sealUrl);
        else setLetterLoad({ status: "ready", letter: result, sealUrl, context, dispatchId, role: requestedSealRole, attempt });
      })
      .catch((error: unknown) => {
        revokeAttachmentUrl(sealUrl);
        sealUrl = undefined;
        if (!cancelled) setLetterLoad({
          status: "error",
          message: letterFailure(error),
          needsSeal: error instanceof ApiError && ["seal_selection_required", "seal_role_unavailable"].includes(error.reason ?? ""),
        });
      });
    return () => {
      cancelled = true;
      revokeAttachmentUrl(sealUrl);
    };
  }, [context, dispatchId, notificationId, processId, requestedSealRole, attempt]);

  const letter = letterLoad.status === "ready" && processLoad.status === "ready"
    && letterLoad.context === context && letterLoad.dispatchId === dispatchId
    && letterLoad.role === requestedSealRole && letterLoad.attempt === attempt ? letterLoad.letter : null;
  const loading = letterLoad.status === "loading" || processLoad.status === "loading";
  const failed = letterLoad.status === "error" || processLoad.status === "error" || processLoad.status === "forbidden";
  const restricted = letter?.restricted === true;

  return (
    <Modal title="Imprimir carta ao proprietário" open onClose={onClose} size="lg">
      <style>{PRINT_STYLE}</style>
      <div className="nt-carta notificacao-proprietario-print">
        <div className="nt-carta__barra notificacao-proprietario-noprint">
          <label className="ui-field">
            <span>Qual carta</span>
            <select className="ui-input" value={dispatchId} onChange={(event) => {
              setDispatchId(event.target.value);
              setRequestedSealRole(undefined);
              setSealRole("");
            }} aria-label="Qual carta imprimir">
              {dispatches.map((dispatch) => (
                <option key={dispatch.id} value={dispatch.id}>
                  {dispatchOptionLabel(dispatch)}
                </option>
              ))}
            </select>
          </label>
          <span className="nt-dica">A reimpressão de um envio usa o endereço daquele envio.</span>
        </div>
        {restricted ? (
          <div className="nt-aviso nt-aviso--atencao notificacao-proprietario-noprint" role="status">
            {CARTA_RESTRITA_AVISO}
          </div>
        ) : null}
        <div className="nt-carta__folha">
          {loading ? (
            <div aria-busy="true">
              <Skeleton lines={8} />
              <span className="nt-sr" role="status">
                Carregando os dados da carta…
              </span>
            </div>
          ) : null}
          {!loading && failed ? (
            <div role="alert">
              <StatePanel embedded tone="error" title="Não foi possível abrir os dados da carta" detail={<>
                {letterLoad.status === "error" ? letterLoad.message : "Não foi possível carregar os dados do veículo."}{" "}
                {letterLoad.status === "error" && letterLoad.needsSeal ? (
                  <form onSubmit={(event) => {
                    event.preventDefault();
                    if (!sealRole.trim()) return;
                    setRequestedSealRole(sealRole.trim());
                    setAttempt((value) => value + 1);
                  }}>
                    <label className="ui-field">
                      <span>Papel/função do selo</span>
                      <input className="ui-input" required maxLength={200} value={sealRole} onChange={(event) => setSealRole(event.target.value)} />
                    </label>
                    <button type="submit" className="pat-btn">Usar selo</button>
                  </form>
                ) : (
                  <button type="button" className="pat-link" onClick={() => setAttempt((value) => value + 1)}>
                    Tentar de novo
                  </button>
                )}
              </>} />
            </div>
          ) : null}
          {letter && processLoad.status === "ready" ? <CartaProprietarioDocument letter={letter} process={processLoad.process} sealUrl={letterLoad.status === "ready" ? letterLoad.sealUrl : undefined} /> : null}
        </div>
        <div className="nt-modal__pe notificacao-proprietario-noprint">
          <span className="nt-dica">{restricted ? "Nenhum dado pessoal foi aberto." : "Esta abertura do nome e do endereço fica registrada: quem abriu e quando."}</span>
          <button type="button" className="pat-btn" onClick={onClose}>
            Cancelar
          </button>
          <button type="button" className="pat-btn pat-btn--primary" disabled={!letter} title={letter ? undefined : "Imprimir só libera com os dados carregados"} onClick={() => window.print()}>
            <Printer size={14} aria-hidden="true" />
            Imprimir
          </button>
        </div>
      </div>
    </Modal>
  );
}

export default NotificacaoProprietarioPrint;
