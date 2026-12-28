import { useEffect, useState } from "react";

import { Alert, Button, Skeleton } from "../../../components/ui";
import { adaptLegacyMedia, type LegacyMediaCounter } from "../../patios/processes/legacy-media.logic";
import { getLegacyArchiveMediaCounters, legacySummaryFailureSource } from "../legacy-archive.service";
import type { LegacyArchiveApiContext, LegacyArchiveRecord } from "../legacy-archive.types";

// B-LEG-M02-15 15c-b — "o sistema antigo declarava N; foram achadas M" no detalhe do acervo. O servidor conta e decide quem
// vê; aqui nada é somado e o nome da coluna de origem nunca chega à tela (vira o rótulo da ficha do veículo).

// As seis fontes de vistoria antiga; espelho de `isLegacyM02InspectionSource` no servidor.
const INSPECTION_SOURCES: readonly string[] = ["vistoria", "vistoria1", "vistoriacarro", "vistoriamoto", "vistoriacaminhao", "vistoriareboque"];
const REQUIRED = ["legacy_archive:read", "legacy_archive:read_yard"] as const;

type State =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly counters: readonly LegacyMediaCounter[] }
  | { readonly status: "denied" }
  | { readonly status: "error" };

export function hasMediaCounters(record: LegacyArchiveRecord, context: LegacyArchiveApiContext): boolean {
  return INSPECTION_SOURCES.includes(record.sourceTable) && REQUIRED.every((permission) => context.permissions?.includes(permission));
}

export function legacyCounterText({ label, declared, found }: LegacyMediaCounter): string {
  return `${label}: o sistema antigo declarava ${declared}; ${found === 1 ? "foi achado 1 arquivo" : `foram achados ${found} arquivos`}.`;
}

export function LegacyArchiveCounters({ record, context }: { readonly record: LegacyArchiveRecord; readonly context: LegacyArchiveApiContext }) {
  const [attempt, setAttempt] = useState(0);
  // A resposta só vale para o registro e a organização que a pediram.
  const [result, setResult] = useState<{ readonly recordId: string; readonly tenantId: string | undefined; readonly state: State } | null>(null);
  const { tenantId } = context;

  useEffect(() => {
    let active = true;
    const done = (state: State) => { if (active) setResult({ recordId: record.id, tenantId, state }); };
    done({ status: "loading" });
    void getLegacyArchiveMediaCounters(context, record)
      .then((counters) => done({ status: "ready", counters: adaptLegacyMedia({ pieces: [], media_counters: counters }).counters }))
      .catch((error: unknown) => done({ status: legacySummaryFailureSource(error) === "forbidden" ? "denied" : "error" }));
    return () => { active = false; };
  }, [record, context, tenantId, attempt]);

  const state: State = result?.recordId === record.id && result.tenantId === tenantId ? result.state : { status: "loading" };

  if (state.status === "loading") return <div role="status" aria-label="Carregando a contagem de arquivos do sistema antigo"><Skeleton lines={2} /></div>;
  if (state.status === "denied") return <p className="pat-ab-detail-note">Seu perfil não tem permissão para consultar a contagem de arquivos deste registro.</p>;
  if (state.status === "error") {
    return (
      <Alert title="Não foi possível carregar a contagem de arquivos do sistema antigo" tone="danger">
        <Button type="button" size="sm" variant="secondary" onClick={() => setAttempt((value) => value + 1)}>Tentar de novo</Button>
      </Alert>
    );
  }
  if (state.counters.length === 0) return <p className="pat-ab-detail-note">Sem contagem de arquivos do sistema antigo para este registro.</p>;
  return (
    <div className="pat-ab-detail-grid">
      <div className="pat-ab-detail-col" role="list" aria-label="Arquivos declarados e achados">
        {state.counters.map((counter, index) => <div key={index} role="listitem" className="pat-ab-detail-field"><span className="pat-ab-detail-val">{legacyCounterText(counter)}</span></div>)}
      </div>
    </div>
  );
}
