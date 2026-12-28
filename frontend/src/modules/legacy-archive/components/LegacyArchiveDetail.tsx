import type { ReactNode } from "react";

import { formatErpInstant, formatLegacyBusinessDate, legacyPeriodStateLabel, legacyRecordClassLabel, legacySourceLabel } from "../legacy-archive.labels";
import type { LegacyArchiveApiContext, LegacyArchiveRecord } from "../legacy-archive.types";
import { hasMediaCounters, LegacyArchiveCounters } from "./LegacyArchiveCounters";
import { LegacyPeopleDetail } from "./LegacyPeopleDetail";

/** O valor que o servidor põe no lugar de toda credencial (`LEGACY_CREDENTIAL_REMOVED`); a tela nunca o mostra cru. */
const CREDENTIAL_REMOVED = "credencial removida";

function formatPayloadValue(value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  if (value === CREDENTIAL_REMOVED) return "Removida na migração";
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function Field({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="pat-ab-detail-field">
      <span className="pat-ab-detail-label">{label}</span>
      <span className="pat-ab-detail-val">{children}</span>
    </div>
  );
}

// B-LEG-M14-08 — detalhe da linha no padrão D-PADRAO-BLOCOS-CLICAVEIS. Mostra SOMENTE o payload já
// sanitizado pelo backend (`toLegacyArchiveRecordDto`); nunca chave externa, base64, storage key ou payload cru.
// B-LEG-M11-08b: a origem sai pelo rótulo da fonte ("Origem: <fonte> do sistema velho"), sem o nome cru da tabela nem a
// versão do formato; usuário e perfil antigos abrem o detalhe próprio (`LegacyPeopleDetail`), sem nome cru de campo. Os
// rótulos dos campos dos outros recortes ficam para `P-08B-ROTULOS-CAMPOS-OUTROS-RECORTES`.
export function LegacyArchiveDetail({ record, context }: { readonly record: LegacyArchiveRecord; readonly context?: LegacyArchiveApiContext }) {
  if (record.sourceTable === "usuarios" || record.sourceTable === "perfil") return <LegacyPeopleDetail record={record} />;
  const entries = Object.entries(record.payload);
  // B-GRV-CARGA-EXCLUIDOS F5 — o rótulo de excluído vem do SERVIDOR: `deletedInSource` do DTO
  // (`legacy-archive.dto.ts`, sempre presente na resposta real). A leitura do payload só sobrevive como recurso de
  // registros antigos de teste que não trazem o campo; com o campo presente, o fato do servidor é quem decide.
  const excludedInSource = record.deletedInSource ?? (record.sourceTable === "veiculos" && record.payload.ve_apagado === "S");
  return (
    <div className="pat-ab-detail-content">
      <div className="pat-ab-detail-grid">
        <div className="pat-ab-detail-col">
          <Field label="Origem">{`${legacySourceLabel(record.sourceTable)} do sistema velho`}</Field>
          <Field label="Situação do registro">{excludedInSource ? "Excluído no sistema antigo" : legacyRecordClassLabel(record.recordClass)}</Field>
          <Field label="Período">{legacyPeriodStateLabel(record.periodState)}</Field>
          <Field label="Data do fato">{formatLegacyBusinessDate(record.businessDate)}</Field>
        </div>
        <div className="pat-ab-detail-col">
          <Field label="Importado em">{formatErpInstant(record.importedAt)}</Field>
        </div>
      </div>
      <div className="pat-ab-detail-grid">
        {entries.slice(0, 12).map(([key, value]) => (
          <div className="pat-ab-detail-col" key={key}>
            <Field label={key}>{formatPayloadValue(value)}</Field>
          </div>
        ))}
      </div>
      {context && hasMediaCounters(record, context) ? <LegacyArchiveCounters record={record} context={context} /> : null}
      {entries.length > 12 ? <p className="pat-ab-detail-note">Mostrando os primeiros 12 campos. Abra o acervo verificado para o registro completo.</p> : null}
    </div>
  );
}
