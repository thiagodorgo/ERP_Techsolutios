import { useState } from "react";

import { Alert, Button, Modal } from "../../../../components/ui";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { closeLegalRestriction, ImpoundActionError } from "../processes.service";
import type { ProcessDetail, ProcessesApiContext } from "../processes.types";
import { activeRestrictions } from "./aparencias/processoDossie.shared";

// P-RENAJUD-BAIXA-SEM-TELA — encerrar uma restrição legal da ficha (PATCH, `impound:update`), com data e motivo. O
// servidor decide se pode; a tela só esconde o botão de quem não tem a permissão.
const footerStyle = { display: "flex", justifyContent: "flex-end", gap: "var(--space-8)", marginTop: "var(--space-16)" } as const;

/** `AAAA-MM-DD` no calendário de quem está usando. */
function localDay(value: Date): string {
  return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(value.getDate()).padStart(2, "0")}`;
}

export function EncerrarRestricao({
  process,
  context,
  onClosed,
}: {
  readonly process: ProcessDetail;
  readonly context: ProcessesApiContext;
  readonly onClosed: () => void;
}) {
  const { can } = usePermissions();
  const [open, setOpen] = useState(false);
  const [chosen, setChosen] = useState("");
  const [day, setDay] = useState("");
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const active = activeRestrictions(process, new Date());
  if (!can("impound:update") || active.length === 0) return null;
  const restriction = active.find((item) => item.id === chosen) ?? active[0]!;
  const today = localDay(new Date());

  function start(): void {
    setChosen("");
    setDay(localDay(new Date()));
    setReason("");
    setError(null);
    setOpen(true);
  }

  async function confirm(): Promise<void> {
    setError(null);
    setSaving(true);
    try {
      // Hoje vale a partir de agora; um dia passado vale até o fim dele.
      const validTo = day === today ? new Date() : new Date(`${day}T23:59:59`);
      await closeLegalRestriction(context, process.id, restriction.id, { validTo: validTo.toISOString(), closureReason: reason });
      setOpen(false);
      onClosed();
    } catch (err) {
      setError(err instanceof ImpoundActionError ? err.message : "Não foi possível encerrar a restrição.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div style={{ marginTop: "var(--space-12)" }}>
      <Button type="button" size="sm" variant="secondary" onClick={start} aria-label="Encerrar restrição">
        Encerrar restrição
      </Button>
      <Modal title="Encerrar restrição" open={open} size="lg" onClose={() => setOpen(false)}>
        {error ? (
          <div role="alert">
            <Alert title="Não foi possível encerrar" tone="danger">
              {error}
            </Alert>
          </div>
        ) : null}
        {/* Lado a lado quando cabe; em janela estreita a data desce para a linha de baixo, sem cortar. */}
        <div style={{ display: "flex", flexWrap: "wrap", gap: "var(--space-12)" }}>
          <label className="ui-field" style={{ flex: "2 1 260px", minWidth: 0 }}>
            <span>Restrição</span>
            <select className="ui-input" value={restriction.id} onChange={(event) => setChosen(event.target.value)}>
              {active.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.typeLabel} · {item.reason}
                </option>
              ))}
            </select>
          </label>
          <label className="ui-field" style={{ flex: "1 1 180px", minWidth: 0 }}>
            <span>Data do encerramento</span>
            <input className="ui-input" type="date" value={day} min={localDay(new Date(restriction.validFrom))} max={today} onChange={(event) => setDay(event.target.value)} />
          </label>
        </div>
        <label className="ui-field">
          <span>Motivo do encerramento (obrigatório)</span>
          <textarea className="ui-input" rows={3} maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} />
        </label>
        <footer style={footerStyle}>
          <Button type="button" variant="ghost" onClick={() => setOpen(false)} disabled={saving}>
            Cancelar
          </Button>
          <Button type="button" onClick={() => void confirm()} disabled={saving || !day || !reason.trim()} aria-label="Confirmar encerramento">
            {saving ? "Encerrando…" : "Encerrar restrição"}
          </Button>
        </footer>
      </Modal>
    </div>
  );
}

export default EncerrarRestricao;
