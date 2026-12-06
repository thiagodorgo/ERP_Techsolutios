import type { CSSProperties } from "react";

import { formatBranchAddress, formatCnpj } from "../branches.adapter";
import type { BranchItem } from "../branches.types";
import type { IssuingBranchState } from "../useIssuingBranch";

// B-LEG-M12-11b (emenda E-M12-11b-A2-A3, item 1) — cabeçalho de documento impresso com a MARCA DA FILIAL emissora
// (padrão do BranchLogoPreview: o binário já chegou autenticado como object URL). Com logo → a imagem; sem logo →
// o nome da filial. Abaixo, os dados da empresa que a filial cadastrou (CNPJ, endereço, telefone, e-mail).
// Componente PURO (SSR-testável): quem chama resolve a filial com `useIssuingBranch`.
// Filial indisponível (403, sem pátio, falha) → o nome da organização, quando houver; nunca a marca de outra filial.

const wrap: CSSProperties = { display: "flex", alignItems: "center", gap: 12, paddingBottom: 10, marginBottom: 12, borderBottom: "1px solid #E2E8F0" };
const nameStyle: CSSProperties = { fontSize: 15, fontWeight: 800, color: "#0F172A", margin: 0 };
const metaStyle: CSSProperties = { fontSize: 11, color: "#475569", margin: "1px 0 0" };

export function branchDisplayName(branch: BranchItem): string {
  return branch.tradeName?.trim() || branch.name;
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

function TermoLetterhead({ state, issuer }: { readonly state: IssuingBranchState; readonly issuer?: LetterheadIssuer | null }) {
  const values = termoLetterheadValues(state, issuer);
  const logoUrl = state.status === "ready" ? state.logoUrl : null;
  const status = state.status === "ready" ? "filial" : "indisponivel";
  return (
    <svg
      viewBox={`0 0 ${TERMO_PAGE_WIDTH_PT} ${TERMO_BAND_HEIGHT_PT}`}
      width="100%"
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
      {TERMO_FIELD_ORDER.map((field, index) => (
        <text
          key={field}
          x={TERMO_TEXT_X}
          y={TERMO_BASELINES[index]}
          fontSize={TERMO_FONT[index].size}
          fontWeight={TERMO_FONT[index].bold ? "bold" : "normal"}
          fill={TERMO_TEXT_FILL}
          data-campo={field}
        >
          {values[field]}
        </text>
      ))}
    </svg>
  );
}

export function BranchLetterhead({
  state,
  fallbackName,
  variant = "padrao",
  issuer,
}: {
  readonly state: IssuingBranchState;
  /** Nome da organização, usado só quando a filial emissora não pôde ser resolvida (variante "padrao"). */
  readonly fallbackName?: string | null;
  /** "termo" = timbre no molde do termo do sistema velho (F1); "padrao" = o cabeçalho de hoje. */
  readonly variant?: "padrao" | "termo";
  /** Razão social e CNPJ do emitente — só na variante "termo". */
  readonly issuer?: LetterheadIssuer | null;
}) {
  if (variant === "termo") return <TermoLetterhead state={state} issuer={issuer} />;
  if (state.status !== "ready") {
    if (!fallbackName) return null;
    return (
      <div style={wrap} data-doc-letterhead="organizacao">
        <p style={nameStyle}>{fallbackName}</p>
      </div>
    );
  }
  const { branch, logoUrl } = state;
  const name = branchDisplayName(branch);
  const cnpj = formatCnpj(branch.cnpj);
  const address = formatBranchAddress(branch);
  const contact = [branch.phone ? `Tel. ${branch.phone}` : null, branch.companyEmail].filter(Boolean).join(" · ");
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
