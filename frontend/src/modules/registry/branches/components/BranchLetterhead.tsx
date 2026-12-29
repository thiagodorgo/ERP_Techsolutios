import type { CSSProperties } from "react";

import { textWidth } from "../../../../lib/metrica-helvetica";
import { formatBranchAddress, formatCnpj } from "../branches.adapter";
import type { BranchItem, IssuingLetterhead } from "../branches.types";
import type { IssuingBranchState, IssuingLogoState } from "../useIssuingBranch";

// B-LEG-M12-11b (emenda E-M12-11b-A2-A3, item 1) — cabeçalho de documento impresso com a MARCA DA FILIAL emissora
// (padrão do BranchLogoPreview: o binário já chegou autenticado como object URL). Com logo → a imagem; sem logo →
// o nome da filial. Abaixo, os dados da empresa que a filial cadastrou (CNPJ, endereço, telefone, e-mail).
// Componente PURO (SSR-testável): quem chama resolve a filial com `useIssuingBranch`.
// Filial indisponível (403, sem pátio, falha) → o nome da organização, quando houver; nunca a marca de outra filial.

const wrap: CSSProperties = { display: "flex", alignItems: "center", gap: 12, paddingBottom: 10, marginBottom: 12, borderBottom: "1px solid var(--impresso-timbre-fio)" };
const nameStyle: CSSProperties = { fontSize: 15, fontWeight: 800, color: "var(--impresso-timbre)", margin: 0 };
const metaStyle: CSSProperties = { fontSize: 11, color: "var(--impresso-timbre-2)", margin: "1px 0 0" };

export function branchDisplayName(branch: BranchItem): string {
  return branch.tradeName?.trim() || branch.name;
}

type PadraoLetterheadSource = Pick<BranchItem, "cnpj" | "phone" | "companyEmail" | "postalCode" | "street" | "number" | "district" | "city" | "state"> & {
  readonly displayName: string;
};

/** Única composição das linhas do cabeçalho padrão, usada pelo cadastro e pela leitura estreita. */
export function padraoLetterheadLines(branch: PadraoLetterheadSource) {
  const cnpj = formatCnpj(branch.cnpj);
  const address = formatBranchAddress(branch);
  const contact = [branch.phone ? `Tel. ${branch.phone}` : null, branch.companyEmail].filter(Boolean).join(" · ");
  return { name: branch.displayName, cnpj, address, contact } as const;
}

// ============================== B-LEG-IMPRESSOS-CONF F1 — variante "termo" (molde do velho) ==============================
// Regra do dono (D-DONO-0512-IMPRESSOS-IGUAL-LEGADO): o documento impresso sai no MESMO molde do sistema velho. O timbre
// do termo de liberação do velho (`imprLiberacao`, pagInicial_Patio.php:23027-23061, jsPDF A4 em pt) é: logo 70×70 em
// (20, 15); à direita, em x = 130 e linhas separadas, razão social (16 pt, negrito), `CNPJ: ` + CNPJ, endereço,
// telefone e e-mail (8 pt), cor cinza 40. A variante reproduz essa sequência e essa geometria num SVG cujo sistema de
// coordenadas é o da página A4 em pt (y = linha de base, como no jsPDF); impresso 1:1 quando o documento ocupa a
// largura A4. O enquadramento da página é de quem consome (F2). A variante "padrao" (carta, dossiê, comprovante de hoje)
// não muda.
//   - Razão social e CNPJ vêm de `issuer` (Q1 = A, D-DONO-0512-IMPRESSOS-18-19-A: cadastro existente, critério
//     documentado por quem chama). Nunca de `Branch.name`/`tradeName`/`cnpj` (a opção B, recusada). Sem valor → linha
//     vazia, como o velho (`cnpjEmp = ''`); nada é inventado nem substituído pelo nome de exibição.
//   - Endereço, telefone e e-mail vêm da FILIAL emissora (D-M02-7: a "empresa" do velho é a filial).
//   - Logo da organização/filial no mesmo lugar do logo antigo; sem logo, o lugar fica vazio (a marca antiga do velho
//     não entra). Filial indisponível → sem logo e sem dado de filial (nunca a marca de outra), mesmas posições.

/** Largura da página A4 em pt (jsPDF `new jsPDF('p', 'pt', 'a4')`) e altura da faixa do timbre (abaixo do logo, acima do título). */
export const TERMO_PAGE_WIDTH_PT = 595.28;
export const TERMO_BAND_HEIGHT_PT = 95;
export const TERMO_LOGO_BOX = { x: 20, y: 15, width: 70, height: 70 } as const;
export const TERMO_TEXT_X = 130;
export const TERMO_TEXT_FILL = "#282828";

export type TermoLetterheadField = "razao_social" | "cnpj" | "endereco" | "telefone" | "email";

/** Ordem do molde; a linha de base de cada posição vem de TERMO_BASELINES (mesmo índice). */
export const TERMO_FIELD_ORDER: readonly TermoLetterheadField[] = ["razao_social", "cnpj", "endereco", "telefone", "email"];
const TERMO_BASELINES = [42, 53, 61, 69, 77] as const;
const TERMO_FONT = [
  { size: 16, bold: true },
  { size: 8, bold: false },
  { size: 8, bold: false },
  { size: 8, bold: false },
  { size: 8, bold: false },
] as const;

/** Largura útil das linhas do timbre: do texto até a margem direita do molde. */
const TERMO_FIELD_WIDTH_PT = 435;
const TERMO_NAME_TWO_LINES_BELOW = 11;

/** O corpo do molde; texto que passaria da margem sai menor, para não estourar a folha. */
function fitSize(text: string, size: number, bold: boolean): number {
  const width = textWidth(text, size, bold);
  return width <= TERMO_FIELD_WIDTH_PT ? size : Math.floor((size * TERMO_FIELD_WIDTH_PT * 100) / width) / 100;
}

/** Razão social muito comprida: duas linhas equilibradas, a segunda na posição do molde. */
function splitName(name: string): readonly [string, string] | null {
  if (fitSize(name, 16, true) >= TERMO_NAME_TWO_LINES_BELOW) return null;
  const words = name.split(/\s+/);
  let best: readonly [string, string] | null = null;
  let bestWidth = Number.POSITIVE_INFINITY;
  for (let cut = 1; cut < words.length; cut += 1) {
    const pair = [words.slice(0, cut).join(" "), words.slice(cut).join(" ")] as const;
    const width = Math.max(textWidth(pair[0], 1, true), textWidth(pair[1], 1, true));
    if (width < bestWidth) {
      best = pair;
      bestWidth = width;
    }
  }
  return best;
}

/** Identidade cadastral do emitente no termo (razão social e CNPJ), resolvida por quem chama a partir de cadastro existente. */
export type LetterheadIssuer = {
  readonly legalName: string | null;
  readonly document: string | null;
};

/** Endereço no formato do velho: `rua, número - bairro - cidade - UF` (parte ausente sai junto com o seu separador). */
export function formatTermoAddress(branch: BranchItem): string {
  const street = [branch.street, branch.number].map((part) => part?.trim()).filter(Boolean).join(", ");
  const city = [branch.city, branch.state].map((part) => part?.trim()).filter(Boolean).join(" - ");
  return [street, branch.district?.trim(), city].filter(Boolean).join(" - ");
}

/** Valores das cinco linhas do timbre do termo, na ordem do molde. Ausente → "" (linha vazia). */
export function termoLetterheadValues(
  state: IssuingBranchState,
  issuer: LetterheadIssuer | null | undefined,
): Record<TermoLetterheadField, string> {
  const branch = state.status === "ready" ? state.branch : null;
  const document = formatCnpj(issuer?.document);
  return {
    razao_social: issuer?.legalName?.trim() ?? "",
    cnpj: document ? `CNPJ: ${document}` : "",
    endereco: branch ? formatTermoAddress(branch) : "",
    telefone: branch?.phone?.trim() ?? "",
    email: branch?.companyEmail?.trim() ?? "",
  };
}

/**
 * B-LEG-IMPRESSOS-F2b — as cinco linhas do timbre JÁ RESOLVIDAS pelo servidor (rota do termo: razão social e CNPJ do
 * emitente; endereço, telefone e e-mail da filial ou do pátio sem filial) e o logo já decodificado. Presentes,
 * substituem a resolução pelo cadastro da filial; a geometria é a mesma.
 */
export type TermoResolvedLetterhead = {
  readonly legalName: string;
  readonly document: string;
  readonly address: string;
  readonly phone: string;
  readonly email: string;
  readonly logoUrl: string | null;
};

function resolvedTermoValues(resolved: TermoResolvedLetterhead): Record<TermoLetterheadField, string> {
  const document = formatCnpj(resolved.document);
  return {
    razao_social: resolved.legalName.trim(),
    cnpj: document ? `CNPJ: ${document}` : "",
    endereco: resolved.address.trim(),
    telefone: resolved.phone.trim(),
    email: resolved.email.trim(),
  };
}

function TermoLetterhead({
  state,
  issuer,
  resolved,
}: {
  readonly state: IssuingBranchState;
  readonly issuer?: LetterheadIssuer | null;
  readonly resolved?: TermoResolvedLetterhead | null;
}) {
  const values = resolved ? resolvedTermoValues(resolved) : termoLetterheadValues(state, issuer);
  const logoUrl = resolved ? resolved.logoUrl : state.status === "ready" ? state.logoUrl : null;
  const status = resolved ? "emitente" : state.status === "ready" ? "filial" : "indisponivel";
  // Dentro da folha do termo (SVG da página inteira), a faixa ocupa o topo da página, 1:1 em pt.
  const placement = resolved ? { x: 0, y: 0, width: TERMO_PAGE_WIDTH_PT, height: TERMO_BAND_HEIGHT_PT } : { width: "100%" };
  return (
    <svg
      viewBox={`0 0 ${TERMO_PAGE_WIDTH_PT} ${TERMO_BAND_HEIGHT_PT}`}
      {...placement}
      style={{ display: "block" }}
      fontFamily="Helvetica, Arial, sans-serif"
      data-doc-letterhead="termo"
      data-letterhead-status={status}
    >
      {logoUrl ? (
        <image
          href={logoUrl}
          x={TERMO_LOGO_BOX.x}
          y={TERMO_LOGO_BOX.y}
          width={TERMO_LOGO_BOX.width}
          height={TERMO_LOGO_BOX.height}
          preserveAspectRatio="xMidYMid meet"
          role="img"
          aria-label={values.razao_social ? `Logo de ${values.razao_social}` : "Logo do emitente"}
          data-branch-logo=""
        />
      ) : null}
      {TERMO_FIELD_ORDER.map((field, index) => {
        const { size, bold } = TERMO_FONT[index];
        const twoLines = field === "razao_social" ? splitName(values[field]) : null;
        const fontSize = twoLines ? Math.min(...twoLines.map((line) => fitSize(line, 12, bold))) : fitSize(values[field], size, bold);
        return (
          <text
            key={field}
            x={TERMO_TEXT_X}
            y={TERMO_BASELINES[index]}
            fontSize={fontSize}
            fontWeight={bold ? "bold" : "normal"}
            fill={TERMO_TEXT_FILL}
            data-campo={field}
          >
            {twoLines ? (
              <>
                <tspan x={TERMO_TEXT_X} y={TERMO_BASELINES[index] - 14}>{`${twoLines[0]} `}</tspan>
                <tspan x={TERMO_TEXT_X} y={TERMO_BASELINES[index]}>
                  {twoLines[1]}
                </tspan>
              </>
            ) : (
              values[field]
            )}
          </text>
        );
      })}
    </svg>
  );
}

export function BranchLetterhead({
  state,
  letterhead,
  fallbackName,
  variant = "padrao",
  issuer,
  resolved,
  printLogo,
}: {
  readonly state: IssuingBranchState;
  /** Leitura estreita do processo; quando presente, substitui somente as linhas cadastrais. */
  readonly letterhead?: IssuingLetterhead | null;
  /** Nome da organização, usado só quando a filial emissora não pôde ser resolvida (variante "padrao"). */
  readonly fallbackName?: string | null;
  /** "termo" = timbre no molde do termo do sistema velho (F1); "padrao" = o cabeçalho de hoje. */
  readonly variant?: "padrao" | "termo";
  /** Razão social e CNPJ do emitente — só na variante "termo". */
  readonly issuer?: LetterheadIssuer | null;
  /** Linhas do timbre já resolvidas pelo servidor (termo da F2b) — só na variante "termo". */
  readonly resolved?: TermoResolvedLetterhead | null;
  /**
   * Logo carregado à parte do cadastro (variante "padrao"). Fornecido, é a ÚNICA fonte da imagem, inclusive enquanto
   * não está pronto (nunca volta para o logo do cadastro). Omitido, vale o logo do cadastro.
   */
  readonly printLogo?: IssuingLogoState;
}) {
  if (variant === "termo") return <TermoLetterhead state={state} issuer={issuer} resolved={resolved} />;
  const printedLogoUrl = printLogo?.status === "ready" ? printLogo.logoUrl : null;
  const cadastralBranch = state.status === "ready" ? state.branch : null;
  const source: PadraoLetterheadSource | null = letterhead
    ? { displayName: letterhead.displayName, cnpj: letterhead.cnpj, phone: letterhead.phone, companyEmail: letterhead.companyEmail, ...letterhead.address }
    : cadastralBranch
      ? { ...cadastralBranch, displayName: branchDisplayName(cadastralBranch) }
      : null;
  if (!source) {
    if (printedLogoUrl) {
      return (
        <div style={wrap} data-doc-letterhead="organizacao">
          <img src={printedLogoUrl} alt="Logo do emitente" width={120} height={48} style={{ objectFit: "contain", maxHeight: 48 }} data-branch-logo="" />
          {fallbackName ? <p style={nameStyle}>{fallbackName}</p> : null}
        </div>
      );
    }
    if (!fallbackName) return null;
    return (
      <div style={wrap} data-doc-letterhead="organizacao">
        <p style={nameStyle}>{fallbackName}</p>
      </div>
    );
  }
  const logoUrl = printLogo ? printedLogoUrl : state.status === "ready" ? state.logoUrl : null;
  const { name, cnpj, address, contact } = padraoLetterheadLines(source);
  return (
    <div style={wrap} data-doc-letterhead="filial">
      {logoUrl ? (
        <img src={logoUrl} alt={`Logo de ${name}`} width={120} height={48} style={{ objectFit: "contain", maxHeight: 48 }} data-branch-logo="" />
      ) : null}
      <div>
        <p style={nameStyle}>{name}</p>
        {cnpj ? <p style={metaStyle}>CNPJ {cnpj}</p> : null}
        {address ? <p style={metaStyle}>{address}</p> : null}
        {contact ? <p style={metaStyle}>{contact}</p> : null}
      </div>
    </div>
  );
}

export default BranchLetterhead;
