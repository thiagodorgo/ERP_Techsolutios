import { Printer, X } from "lucide-react";
import type { CSSProperties } from "react";
import { useEffect, useState } from "react";

import { Alert, Button, Skeleton } from "../../../../components/ui";
import { ApiError } from "../../../../services/api/client";
import { BranchLetterhead, branchDisplayName } from "../../../registry/branches/components/BranchLetterhead";
import { formatBranchAddress, formatCnpj } from "../../../registry/branches/branches.adapter";
import {
  isIssuingBranchSettled,
  isIssuingLogoSettled,
  useIssuingBranch,
  useIssuingLogo,
  type IssuingBranchState,
  type IssuingLogoState,
} from "../../../registry/branches/useIssuingBranch";
import { formatDateTime } from "../../processes/processes.adapter";
import { getProcess } from "../../processes/processes.service";
import type { ProcessDetail } from "../../processes/processes.types";
import type { NotificationsApiContext } from "../notifications.types";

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

function issuingCompany(state: IssuingBranchState): { readonly name: string | null; readonly address: string | null; readonly phone: string | null } {
  if (state.status !== "ready") return { name: null, address: null, phone: null };
  return { name: branchDisplayName(state.branch), address: formatBranchAddress(state.branch), phone: state.branch.phone };
}

/** Texto fixo do modelo, com o depósito, o endereço e o telefone vindos da filial emissora. */
export function notificacaoBodyText(process: ProcessDetail, state: IssuingBranchState): string {
  const company = issuingCompany(state);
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
  issuingBranch,
  issuedAt,
  recipientLabel,
  fallbackName,
  printLogo,
}: {
  readonly process: ProcessDetail;
  readonly issuingBranch: IssuingBranchState;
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
  const cnpj = issuingBranch.status === "ready" ? formatCnpj(issuingBranch.branch.cnpj) : null;
  return (
    <article className="notificacao-proprietario__doc">
      <BranchLetterhead state={issuingBranch} fallbackName={fallbackName} printLogo={printLogo} />
      <h1 style={titleStyle}>{`Notificação de retirada de veículo ${monthYear(issuedAt)}`.trim()}</h1>
      <p style={textStyle}>{notificacaoBodyText(process, issuingBranch)}</p>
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
  const issuingBranch = useIssuingBranch(load.status === "ready" ? context : undefined, yardId, undefined, { logoMode: "external" });
  const printLogo = useIssuingLogo(load.status === "ready" ? context : undefined, yardId);
  const printReady = load.status === "ready" && isIssuingBranchSettled(issuingBranch) && isIssuingLogoSettled(printLogo);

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
            <Alert title="Acesso não permitido" tone="warning">
              O seu perfil não pode ver os dados deste veículo.
            </Alert>
          ) : null}
          {load.status === "error" ? (
            <Alert title="Não foi possível montar a notificação" tone="danger">
              <span>Não foi possível carregar os dados do veículo. </span>
              <button type="button" className="pat-btn" onClick={() => setAttempt((value) => value + 1)}>
                Tentar de novo
              </button>
            </Alert>
          ) : null}
          {load.status === "ready" ? (
            <NotificacaoProprietarioDocument
              process={load.process}
              issuingBranch={issuingBranch}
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

export default NotificacaoProprietarioPrint;
