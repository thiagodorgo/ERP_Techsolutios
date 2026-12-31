import { Files } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";

import { Button, Input, Modal, Select, Skeleton } from "../../../components/ui";
import { StatePanel, StatePanelAction } from "../../../components/patterns";
import { adaptLegacyMedia, type LegacyMediaCounter } from "../../patios/processes/legacy-media.logic";
import { legacySourceLabel } from "../legacy-archive.labels";
import { getLegacyArchiveOriginCounters, legacySummaryFailureSource } from "../legacy-archive.service";
import type { LegacyArchiveApiContext } from "../legacy-archive.types";
import { legacyCounterText } from "./LegacyArchiveCounters";

// B-LEG-M02-15 15d — "o sistema antigo declarava N; foram achadas M" sem depender de um registro aberto: a vistoria antiga
// que ficou sem vínculo é achada pelo tipo e pelo código antigo, num diálogo aberto pelo cabeçalho (nada de busca no meio
// da página). O servidor conta e decide o alcance; aqui nada é somado.

const SOURCES = ["vistoriacarro", "vistoriamoto", "vistoriacaminhao", "vistoriareboque", "vistoria", "vistoria1"] as const;
const REQUIRED = ["legacy_archive:read", "legacy_archive:read_yard"] as const;

type State =
  | { readonly status: "idle" }
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly counters: readonly LegacyMediaCounter[] }
  | { readonly status: "denied" }
  | { readonly status: "error" };

export function LegacyOriginCountersButton({ context }: { readonly context: LegacyArchiveApiContext }) {
  const [open, setOpen] = useState(false);
  if (!REQUIRED.every((permission) => context.permissions?.includes(permission))) return null;
  return (
    <>
      <button type="button" className="pat-btn" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <Files size={14} aria-hidden="true" />
        Conferir arquivos antigos
      </button>
      {/* A janela desmonta ao fechar (e ao trocar de organização): a consulta anterior não fica na tela. */}
      {open ? <LegacyOriginCountersDialog key={context.tenantId ?? ""} context={context} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

export function LegacyOriginCountersDialog({ context, onClose }: { readonly context: LegacyArchiveApiContext; readonly onClose: () => void }) {
  const [source, setSource] = useState<string>(SOURCES[0]);
  const [code, setCode] = useState("");
  const [state, setState] = useState<State>({ status: "idle" });
  // Só a última consulta vale: trocar o tipo ou o código descarta a resposta que ainda está a caminho.
  const asked = useRef(0);
  useEffect(() => () => void (asked.current += 1), []);

  const reset = () => {
    asked.current += 1;
    setState({ status: "idle" });
  };

  const consult = async () => {
    const key = code.trim();
    if (!key) return;
    const ticket = (asked.current += 1);
    setState({ status: "loading" });
    try {
      const rows = await getLegacyArchiveOriginCounters(context, source, key);
      if (ticket === asked.current) setState({ status: "ready", counters: adaptLegacyMedia({ pieces: [], media_counters: rows }).counters });
    } catch (error) {
      if (ticket === asked.current) setState({ status: legacySummaryFailureSource(error) === "forbidden" ? "denied" : "error" });
    }
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void consult();
  };

  return (
    <Modal title="Arquivos declarados no sistema antigo" open onClose={onClose} size="lg">
      <form className="pat-ab-detail-content" onSubmit={submit}>
        <p className="pat-ab-detail-note">Para vistorias antigas que não aparecem em nenhum registro: informe o tipo e o código que ela tinha no sistema antigo.</p>
        <div className="pat-ab-detail-grid">
          <Select label="Tipo de vistoria" value={source} onChange={(event) => { setSource(event.target.value); reset(); }}>
            {SOURCES.map((value) => <option key={value} value={value}>{legacySourceLabel(value)}</option>)}
          </Select>
          <Input label="Código no sistema antigo" value={code} autoComplete="off" onChange={(event) => { setCode(event.target.value); reset(); }} />
        </div>
        <div className="pat-ab-detail-actions">
          <Button type="submit" size="sm" disabled={!code.trim() || state.status === "loading"}>Consultar</Button>
        </div>
        <div aria-live="polite">
          {state.status === "loading" ? <div role="status" aria-label="Consultando o sistema antigo"><Skeleton lines={2} /></div> : null}
          {state.status === "denied" ? <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não pode consultar esta contagem." /> : null}
          {state.status === "error" ? (
            <StatePanel tone="error" title="Não foi possível consultar" detail="Verifique a conexão e tente de novo." actions={<StatePanelAction label="Tentar de novo" onClick={() => void consult()} />} />
          ) : null}
          {state.status === "ready" && state.counters.length === 0 ? <p className="pat-ab-detail-note">Nenhuma contagem de arquivos para este código.</p> : null}
          {state.status === "ready" && state.counters.length > 0 ? (
            <div className="pat-ab-detail-col" role="list" aria-label="Arquivos declarados e achados">
              {state.counters.map((counter, index) => <div key={index} role="listitem" className="pat-ab-detail-field"><span className="pat-ab-detail-val">{legacyCounterText(counter)}</span></div>)}
            </div>
          ) : null}
        </div>
      </form>
    </Modal>
  );
}
