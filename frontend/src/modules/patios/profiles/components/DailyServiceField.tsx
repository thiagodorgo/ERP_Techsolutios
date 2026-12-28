import type { CSSProperties } from "react";

import { Button, Select } from "../../../../components/ui";
import { ASK_REGISTRY_KEEPER } from "../daily-service";
import type { DailyRegistryLink } from "../useDailyRegistryLinks";
import type { DailyServicesState } from "../useDailyServices";

const line: CSSProperties = { display: "flex", flexWrap: "wrap", alignItems: "center", gap: "var(--space-4) var(--space-10)", marginTop: "var(--space-4)", fontSize: "var(--text-sm)" };

/** O campo "Serviço de diária", igual nas duas janelas. Sem serviço para escolher, diz o que falta e leva até lá. */
export function DailyServiceField({
  id,
  daily,
  value,
  stored,
  error,
  links,
  onChange,
}: {
  readonly id: string;
  readonly daily: DailyServicesState;
  readonly value: string;
  /** O serviço já gravado no perfil: continua na lista mesmo quando não serve mais. */
  readonly stored: { readonly id: string; readonly name: string | null } | null;
  readonly error: string | null;
  readonly links: readonly DailyRegistryLink[];
  readonly onChange: (id: string) => void;
}) {
  const { options, loading, reload } = daily;
  const nothing = options?.length === 0;
  const outOfList = stored && !options?.some((option) => option.id === stored.id) ? stored : null;
  const placeholder = loading ? "Consultando os serviços…" : nothing ? "Nenhum serviço com preço por diária" : "Escolha o serviço";

  return (
    <div>
      <Select id={id} label="Serviço de diária *" value={value} aria-required aria-invalid={error ? true : undefined} aria-describedby={`${id}-ajuda`} disabled={!options?.length && !outOfList} onChange={(event) => onChange(event.target.value)}>
        {stored ? null : <option value="">{placeholder}</option>}
        {(options ?? []).map((option) => <option key={option.id} value={option.id}>{option.name}</option>)}
        {outOfList ? <option value={outOfList.id}>{`${outOfList.name ?? "Serviço atual"}${options ? " (inativo ou sem preço)" : ""}`}</option> : null}
      </Select>
      <div id={`${id}-ajuda`}>
        {error ? <small className="form-error" role="alert">{error}</small> : null}
        {!loading && options === null ? (
          <div style={line}>
            <span>Não foi possível consultar os serviços de diária.</span>
            <Button type="button" size="sm" variant="secondary" onClick={reload}>Buscar de novo</Button>
          </div>
        ) : null}
        {nothing ? (
          <div style={line}>
            <span>Falta um serviço ativo com tarifa por diária em tabela publicada.{links.length ? "" : ` ${ASK_REGISTRY_KEEPER}`}</span>
            {/* Em outra aba: o que já foi preenchido aqui não se perde. */}
            {links.map((link) => <a key={link.to} className="pat-link" href={link.to} target="_blank" rel="noopener noreferrer">{link.label}</a>)}
            {links.length ? <Button type="button" size="sm" variant="secondary" onClick={reload}>Já cadastrei</Button> : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
