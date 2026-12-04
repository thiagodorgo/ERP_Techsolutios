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

export function BranchLetterhead({
  state,
  fallbackName,
}: {
  readonly state: IssuingBranchState;
  /** Nome da organização, usado só quando a filial emissora não pôde ser resolvida. */
  readonly fallbackName?: string | null;
}) {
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
