import { Plus } from "lucide-react";
import type { FormEvent } from "react";
import { useCallback, useEffect, useState, useMemo } from "react";

import { DenseTable, type DenseColumn } from "../../../../components/dense-list";
import { DetailProp, StatePanel, StatePanelAction } from "../../../../components/patterns";
import { Alert, Button, Card, Chip, Input, Modal, Skeleton } from "../../../../components/ui";
import { ApiError } from "../../../../services/api/client";
import { formatPayoutDay } from "../payout-rules.service";
import type { YardsApiContext } from "../yards.types";
import { createYardTaxDraft, listYardTaxProfile, taxDraftErrorText, type YardTaxRule } from "../yard-tax-profile.service";

// B-LEG-M05-01 — "Perfil fiscal do repasse" do pátio: o que o servidor devolve (regras do pátio e as herdadas do
// grupo) e o rascunho novo ou revisado. Aprovar e dar vigência não é aqui. Sem `payouts:manage_rules` não há ação.

const STATUS_LABEL = { DRAFT: "Rascunho", ACTIVE: "Em vigor", RETIRED: "Aposentada" } as const;
const STATUS_TONE = { DRAFT: "warning", ACTIVE: "success", RETIRED: "default" } as const;
const rate = (value: string) => `${value.includes(".") ? value.replace(/0+$/, "").replace(/\.$/, "").replace(".", ",") : value}%`;

type Load = { readonly status: "loading" } | { readonly status: "forbidden" } | { readonly status: "error" } | { readonly status: "ready"; readonly items: readonly YardTaxRule[]; readonly stale: boolean };

export function YardTaxProfilePanel({ yardId, timezone, context, canReadRules, canManageRules }: {
  readonly yardId: string;
  readonly timezone: string;
  readonly context: YardsApiContext;
  readonly canReadRules: boolean;
  readonly canManageRules: boolean;
}) {
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [expanded, setExpanded] = useState<string | null>(null);
  const [draft, setDraft] = useState<{ readonly base: YardTaxRule | null } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const read = useCallback(async () => {
    try {
      const items = await listYardTaxProfile(context, yardId);
      setLoad({ status: "ready", items, stale: false });
    } catch (error) {
      if (error instanceof ApiError && error.status === 403) setLoad({ status: "forbidden" });
      // Releitura que falha mantém o que já estava, com aviso; a primeira leitura vira erro, nunca "sem regra".
      else setLoad((current) => (current.status === "ready" ? { ...current, stale: true } : { status: "error" }));
    }
  }, [context, yardId]);
  useEffect(() => { if (canReadRules) void read(); }, [canReadRules, read]);

  const rules = useMemo(() => (load.status === "ready" ? load.items : []), [load]);

  if (!canReadRules) return null;

  const columns: DenseColumn<YardTaxRule>[] = [
    { key: "tax", header: "Imposto", render: (rule) => <strong>{rule.taxCode}</strong> },
    { key: "rate", header: "Alíquota", width: "14%", tabular: true, render: (rule) => rate(rule.ratePercent) },
    { key: "regime", header: "Regime", width: "24%", render: (rule) => rule.regime },
    { key: "origin", header: "Origem", width: "18%", render: (rule) => (rule.inherited ? "Herdada do grupo" : "Do pátio") },
    { key: "status", header: "Situação", width: "16%", render: (rule) => <Chip tone={STATUS_TONE[rule.status]}>{STATUS_LABEL[rule.status]}</Chip> },
  ];

  return (
    <Card
      title="Perfil fiscal do repasse"
      action={canManageRules && load.status === "ready" ? (
        <span className="acao-pagina">
          <Button type="button" size="sm" onClick={() => { setNotice(null); setDraft({ base: null }); }}>
            <Plus size={14} aria-hidden /> Novo rascunho
          </Button>
        </span>
      ) : undefined}
    >
      <div className="rp-corpo">
        {notice ? <p role="status" className="rp-aviso">{notice}</p> : null}
        {load.status === "loading" ? <Skeleton lines={3} /> : null}
        {load.status === "forbidden" ? <StatePanel tone="forbidden" embedded title="Acesso não permitido" detail="O seu acesso não inclui o perfil fiscal deste pátio." /> : null}
        {load.status === "error" ? <StatePanel tone="error" embedded title="Não foi possível carregar o perfil fiscal" detail="Nada foi alterado. Tente de novo em instantes." actions={<StatePanelAction label="Tentar de novo" onClick={() => { setLoad({ status: "loading" }); void read(); }} />} /> : null}
        {load.status === "ready" && load.stale ? (
          <div role="alert">
            <Alert title="Os dados podem estar desatualizados" tone="warning">
              Não foi possível atualizar o perfil fiscal.{" "}
              <Button type="button" size="sm" variant="secondary" onClick={() => void read()}>Tentar de novo</Button>
            </Alert>
          </div>
        ) : null}
        {load.status === "ready" && load.items.length === 0 ? <StatePanel tone="empty" embedded title="Nenhuma regra fiscal" detail="O imposto deste pátio ainda não tem rascunho nem regra em vigor." /> : null}
        {rules.length > 0 ? (
          <div className="rp-lista">
            <DenseTable
              rows={rules}
              keyForRow={(rule) => rule.id}
              columns={columns}
              sort={null}
              onSort={() => undefined}
              expandedKey={expanded}
              onRowClick={(rule) => setExpanded((current) => (current === rule.id ? null : rule.id))}
              cellTitle={(rule, column) => (column === "regime" ? rule.regime : column === "tax" ? rule.taxCode : undefined)}
              renderDetail={(rule) => (
                <div className="pat-ab-detail-content">
                  <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
                    <div className="pat-ab-detail-col">
                      <DetailProp label="Fonte">{rule.source ?? "Não informada"}</DetailProp>
                      <DetailProp label="Município de incidência">{rule.municipalityCode ?? "Não informado"}</DetailProp>
                    </div>
                    <div className="pat-ab-detail-col">
                      <DetailProp label="Vale desde">{formatPayoutDay(rule.effectiveFrom, timezone)}</DetailProp>
                      <DetailProp label="Vale até">{formatPayoutDay(rule.effectiveTo, timezone)}</DetailProp>
                      {rule.needsCompletion ? <DetailProp label="Cadastro">Incompleto</DetailProp> : null}
                    </div>
                  </div>
                  <p className="rp-nota">Aprovação e vigência são feitas no fluxo fiscal.</p>
                  {canManageRules && rule.status === "DRAFT" && !rule.inherited ? (
                    <div className="pat-ab-detail-actions acao-pagina">
                      <Button type="button" size="sm" onClick={() => { setNotice(null); setDraft({ base: rule }); }}>Revisar rascunho</Button>
                    </div>
                  ) : null}
                </div>
              )}
            />
          </div>
        ) : null}
      </div>
      {draft && canManageRules ? (
        <YardTaxDraftModal
          key={draft.base?.id ?? "novo"}
          yardId={yardId}
          context={context}
          base={draft.base}
          onClose={() => setDraft(null)}
          onSaved={() => { setDraft(null); setNotice("Rascunho gravado."); void read(); }}
        />
      ) : null}
    </Card>
  );
}

function YardTaxDraftModal({ yardId, context, base, onClose, onSaved }: {
  readonly yardId: string;
  readonly context: YardsApiContext;
  readonly base: YardTaxRule | null;
  readonly onClose: () => void;
  readonly onSaved: () => void;
}) {
  const [taxCode, setTaxCode] = useState(base?.taxCode ?? "");
  const [ratePercent, setRatePercent] = useState(base ? rate(base.ratePercent).replace("%", "") : "");
  const [regime, setRegime] = useState(base?.regime ?? "");
  const [source, setSource] = useState(base?.source ?? "");
  const [municipality, setMunicipality] = useState(base?.municipalityCode ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const municipalityOk = municipality.trim() === "" || /^\d{7}$/.test(municipality.trim());
  const ready = Boolean(taxCode.trim() && ratePercent.trim() && regime.trim() && source.trim() && municipalityOk) && !busy;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!ready) return;
    setBusy(true);
    setError(null);
    try {
      await createYardTaxDraft(context, yardId, {
        taxCode: taxCode.trim(),
        ratePercent: ratePercent.trim().replace(",", "."),
        regime: regime.trim(),
        source: source.trim(),
        ...(municipality.trim() ? { incidenceMunicipalityCode: municipality.trim() } : {}),
        ...(base ? { supersedesRuleId: base.id } : {}),
      });
      onSaved();
    } catch (caught) {
      setError(taxDraftErrorText(caught));
      setBusy(false);
    }
  }

  return (
    <Modal title={base ? "Revisar rascunho fiscal" : "Novo rascunho fiscal"} open onClose={busy ? () => undefined : onClose} size="lg">
      <form noValidate data-rascunho-fiscal="" className="pat-ab-detail-content" onSubmit={(event) => void submit(event)}>
        <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
          <div className="pat-ab-detail-col">
            <label className="ui-field"><span>Imposto</span><Input value={taxCode} maxLength={40} onChange={(event) => setTaxCode(event.target.value)} autoFocus /></label>
            <label className="ui-field"><span>Alíquota (%)</span><Input value={ratePercent} inputMode="decimal" onChange={(event) => setRatePercent(event.target.value)} /></label>
            <label className="ui-field"><span>Regime</span><Input value={regime} maxLength={40} onChange={(event) => setRegime(event.target.value)} /></label>
          </div>
          <div className="pat-ab-detail-col">
            <label className="ui-field"><span>Fonte (lei, contrato ou consulta)</span><Input value={source} maxLength={240} onChange={(event) => setSource(event.target.value)} /></label>
            <label className="ui-field"><span>Código do município (7 dígitos, opcional)</span><Input value={municipality} inputMode="numeric" maxLength={7} onChange={(event) => setMunicipality(event.target.value)} /></label>
          </div>
        </div>
        <p className="pat-ab-detail-note">O rascunho não tem vigência: aprovação e vigência são feitas no fluxo fiscal.</p>
        {error ? <div role="alert"><Alert title="Não gravado" tone="danger">{error}</Alert></div> : null}
        <div className="pat-ab-detail-actions acao-pagina">
          <Button type="submit" disabled={!ready} aria-busy={busy || undefined}>Gravar rascunho</Button>
          <button type="button" className="pat-btn" disabled={busy} onClick={onClose}>Cancelar</button>
        </div>
      </form>
    </Modal>
  );
}
