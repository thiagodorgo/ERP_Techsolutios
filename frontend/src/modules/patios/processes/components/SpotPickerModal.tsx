import type { FormEvent } from "react";
import { useEffect, useState } from "react";

import { Alert, Button, Modal, Select } from "../../../../components/ui";
import { ApiError } from "../../../../services/api/client";
import { getSpotOptions, type EntryOption } from "../entry-options.service";
import { allocateSpot, moveSpot } from "../processes.service";
import { YARD_TRANSFER_IN_TRANSIT_MESSAGE } from "../yard-transfer.messages";
import type { ProcessesApiContext, YardTransferOption } from "../processes.types";

// Movimentação de vaga (impound:allocate) a partir do DOSSIÊ (process-centric): escolhe pátio + vaga LIVRE.
// mode="allocate" → POST /:id/spot; mode="move" → POST /:id/spot/move (backend classifica intra vs cross-pátio).
// A UI só molda/valida a escolha; a atomicidade (I1) e as regras (409/422) vivem no backend.
const footerStyle = { display: "flex", justifyContent: "flex-end", gap: "var(--space-8)", marginTop: "var(--space-16)" } as const;

export function SpotPickerSelectors({
  yards,
  yardId,
  spots,
  spotId,
  loadingYards,
  loadingSpots,
  yardsError,
  spotsError,
  onYardChange,
  onSpotChange,
  onRetryYards,
  onRetrySpots,
}: {
  readonly yards: readonly EntryOption[];
  readonly yardId: string;
  readonly spots: YardTransferOption["spots"];
  readonly spotId: string;
  readonly loadingYards: boolean;
  readonly loadingSpots: boolean;
  readonly yardsError: string | null;
  readonly spotsError: string | null;
  readonly onYardChange: (yardId: string) => void;
  readonly onSpotChange: (spotId: string) => void;
  readonly onRetryYards?: () => void;
  readonly onRetrySpots?: () => void;
}) {
  return (
    <>
      <Select
        label="Pátio de destino *"
        value={yardId}
        onChange={(event) => onYardChange(event.target.value)}
        required
        disabled={loadingYards || Boolean(yardsError)}
      >
        <option value="">{loadingYards ? "Carregando pátios…" : "Selecione o pátio…"}</option>
        {yards.map((yard) => (
          <option key={yard.id} value={yard.id}>
            {yard.name}
          </option>
        ))}
      </Select>

      {yardsError ? (
        <div role="alert">
          <Alert title="Não foi possível carregar os pátios" tone="warning">
            {yardsError}{" "}
            {onRetryYards ? (
              <Button type="button" size="sm" variant="secondary" onClick={onRetryYards}>
                Tentar de novo
              </Button>
            ) : null}
          </Alert>
        </div>
      ) : null}

      <Select
        label="Vaga livre *"
        value={spotId}
        onChange={(event) => onSpotChange(event.target.value)}
        required
        disabled={!yardId || loadingSpots || Boolean(spotsError)}
      >
        <option value="">{loadingSpots ? "Carregando vagas…" : "Selecione a vaga…"}</option>
        {spots.map((spot) => (
          <option key={spot.id} value={spot.id}>
            {spot.code} · {spot.vehicleClassLabel}
            {spot.covered ? " · Coberta" : ""}
          </option>
        ))}
      </Select>

      {spotsError ? (
        <div role="alert">
          <Alert title="Não foi possível carregar as vagas" tone="warning">
            {spotsError}{" "}
            {onRetrySpots ? (
              <Button type="button" size="sm" variant="secondary" onClick={onRetrySpots}>
                Tentar de novo
              </Button>
            ) : null}
          </Alert>
        </div>
      ) : null}
    </>
  );
}

type OptionsError = { readonly message: string; readonly retryable: boolean };

function optionsError(error: unknown, retryMessage: string): OptionsError {
  if (error instanceof ApiError && error.status === 403) {
    return { message: "Seu perfil não permite escolher vagas.", retryable: false };
  }
  if (error instanceof ApiError && error.status === 404) {
    return { message: "Este pátio não está disponível para escolher vagas.", retryable: false };
  }
  return { message: retryMessage, retryable: true };
}

export function SpotPickerModal({
  processId,
  mode,
  fromSpotId,
  currentYardId,
  context,
  onClose,
  onDone,
}: {
  readonly processId: string;
  readonly mode: "allocate" | "move";
  readonly fromSpotId?: string | null;
  /** Pátio em que o veículo já está: só ele é oferecido. Vazio enquanto está em remoção ou sem pátio. */
  readonly currentYardId?: string | null;
  readonly context: ProcessesApiContext;
  readonly onClose: () => void;
  readonly onDone: () => void;
}) {
  const [yards, setYards] = useState<readonly EntryOption[]>([]);
  const [yardId, setYardId] = useState("");
  const [spots, setSpots] = useState<YardTransferOption["spots"]>([]);
  const [spotId, setSpotId] = useState("");
  const [loadingYards, setLoadingYards] = useState(true);
  const [loadingSpots, setLoadingSpots] = useState(false);
  const [yardsError, setYardsError] = useState<OptionsError | null>(null);
  const [spotsError, setSpotsError] = useState<OptionsError | null>(null);
  const [yardsReload, setYardsReload] = useState(0);
  const [spotsReload, setSpotsReload] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoadingYards(true);
    setYardsError(null);
    void getSpotOptions(context)
      .then((data) => {
        if (!active) return;
        const available = currentYardId ? data.yards.filter((yard) => yard.id === currentYardId) : data.yards;
        setYards(available);
        if (currentYardId) setYardId(available[0]?.id ?? "");
      })
      .catch((error: unknown) => {
        if (!active) return;
        setYards([]);
        setYardsError(optionsError(error, "Tente novamente para consultar os pátios disponíveis."));
      })
      .finally(() => {
        if (active) setLoadingYards(false);
      });
    return () => {
      active = false;
    };
  }, [context, currentYardId, yardsReload]);

  useEffect(() => {
    if (!yardId) {
      setSpots([]);
      setSpotId("");
      setSpotsError(null);
      return;
    }
    let active = true;
    setLoadingSpots(true);
    setSpotsError(null);
    void getSpotOptions(context, yardId)
      .then((data) => {
        if (!active) return;
        // Só vagas LIVRES são destino válido (a vaga de origem não aparece).
        const available = data.spots.filter((spot) => spot.id !== fromSpotId);
        setSpots(available);
        setSpotId((selected) => available.some((spot) => spot.id === selected) ? selected : "");
      })
      .catch((error: unknown) => {
        if (!active) return;
        setSpots([]);
        setSpotsError(optionsError(error, "Tente novamente para consultar as vagas livres."));
      })
      .finally(() => {
        if (active) setLoadingSpots(false);
      });
    return () => {
      active = false;
    };
  }, [yardId, context, fromSpotId, spotsReload]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    if (saving || loadingYards || loadingSpots || yardsError || spotsError) return;
    if (!spots.some((spot) => spot.id === spotId)) {
      setError("Selecione a vaga de destino.");
      return;
    }
    setSaving(true);
    try {
      if (mode === "move") {
        if (!fromSpotId) {
          setError("Vaga de origem não identificada. Recarregue o processo.");
          setSaving(false);
          return;
        }
        await moveSpot(context, processId, fromSpotId, spotId);
      } else {
        await allocateSpot(context, processId, spotId);
      }
      onDone();
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setSaving(false);
    }
  }

  const title = mode === "move" ? "Mover o processo de vaga" : "Alocar o processo em uma vaga";

  return (
    <Modal title={title} open onClose={onClose} size="lg">
      <form onSubmit={handleSubmit} noValidate>
        {error ? (
          <Alert title="Não foi possível concluir" tone="danger">
            {error}
          </Alert>
        ) : null}

        <div className="pat-spot-picker-grid">
          <SpotPickerSelectors
            yards={yards}
            yardId={yardId}
            spots={spots}
            spotId={spotId}
            loadingYards={loadingYards}
            loadingSpots={loadingSpots}
            yardsError={yardsError?.message ?? null}
            spotsError={spotsError?.message ?? null}
            onYardChange={(nextYardId) => {
              // Já no mesmo quadro: sem vagas antigas e sem "Nenhuma vaga livre" antes de a consulta começar.
              setYardId(nextYardId);
              setSpotId("");
              setSpots([]);
              setSpotsError(null);
              setLoadingSpots(Boolean(nextYardId));
            }}
            onSpotChange={setSpotId}
            onRetryYards={yardsError?.retryable ? () => setYardsReload((value) => value + 1) : undefined}
            onRetrySpots={spotsError?.retryable ? () => setSpotsReload((value) => value + 1) : undefined}
          />
        </div>

        {!loadingYards && !yardsError && yards.length === 0 ? (
          <p>Nenhum pátio disponível para alocar o veículo.</p>
        ) : null}
        {yardId && !loadingSpots && !spotsError && spots.length === 0 ? (
          <p style={{ fontSize: 13, color: "var(--tela-texto-3)", marginTop: 8 }}>Nenhuma vaga livre neste pátio. Escolha outro pátio ou libere uma vaga.</p>
        ) : null}

        <footer style={footerStyle}>
          <Button type="button" variant="ghost" onClick={onClose} disabled={saving}>
            Cancelar
          </Button>
          <Button type="submit" disabled={saving || loadingYards || loadingSpots || Boolean(yardsError || spotsError) || !spotId}>
            {saving ? "Salvando…" : mode === "move" ? "Mover" : "Alocar"}
          </Button>
        </footer>
      </form>
    </Modal>
  );
}

export function messageFor(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.reason === "exit_blocked_by_renajud") return "Veículo com Renajud ativo não pode mudar de pátio. Escolha uma vaga neste mesmo pátio.";
    if (err.reason === "spot_process_mismatch") return "Esta vaga está ocupada por outro veículo. Atualize a tela e tente de novo.";
    if (err.reason === "yard_transfer_unavailable") return "O veículo continua neste pátio. Para mudar de pátio, use Registrar saída, Outro pátio da empresa.";
    if (err.reason === "yard_transfer_in_transit") return YARD_TRANSFER_IN_TRANSIT_MESSAGE;
    if (err.reason === "process_already_parked") return "Este veículo já ocupa uma vaga. Confira a vaga na ficha antes de movê-lo.";
    if (err.reason === "process_left_yard") return "O veículo já saiu do pátio e não ocupa vaga. Atualize a tela.";
    if (err.status === 403) return "Seu perfil não permite escolher vagas.";
    if (err.status === 404) return "O veículo ou a vaga não está mais disponível. Volte à ficha e atualize a consulta.";
    if (err.status === 409) return "A vaga não está mais livre ou o processo já está estacionado. Recarregue e tente novamente.";
    if (err.status === 422) return "Movimentação não permitida para o estado atual do processo.";
    return err.safeMessage;
  }
  return err instanceof Error ? err.message : "Não foi possível concluir a movimentação.";
}

export default SpotPickerModal;
