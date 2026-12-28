import { Bell, BellOff } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Button } from "../../../components/ui";
import { getAlarmSound, saveAlarmSound } from "../../patios/requests/requests.service";
import type { RequestsApiContext } from "../../patios/requests/requests.types";
import type { createAlarmSound } from "../alarm-sound";

/**
 * Preferência pessoal (desligada por padrão). `onActive(true)` só quando a preferência está ligada E a pessoa já clicou
 * neste navegador: sem gesto não há som.
 */
export function AlarmSoundToggle({
  context,
  sound,
  onActive,
}: {
  readonly context: RequestsApiContext;
  readonly sound: ReturnType<typeof createAlarmSound>;
  readonly onActive: (active: boolean) => void;
}) {
  const [wanted, setWanted] = useState<boolean | null>(null);
  const [unlocked, setUnlocked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const touched = useRef(false);

  useEffect(() => {
    let alive = true;
    getAlarmSound(context)
      .then((value) => {
        if (alive && !touched.current) setWanted(value);
      })
      .catch(() => {
        if (alive) setMessage("Não foi possível ler a preferência de som.");
      });
    return () => {
      alive = false;
    };
  }, [context]);

  const active = wanted === true && unlocked;
  useEffect(() => {
    onActive(active);
  }, [active, onActive]);

  async function toggle() {
    touched.current = true;
    setBusy(true);
    setMessage(null);
    // O gesto vem antes de qualquer espera: é ele que libera o áudio no navegador.
    const released = active ? true : await sound.unlock();
    if (!released) {
      setMessage("Este navegador não permite tocar o som.");
      setBusy(false);
      return;
    }
    const next = !active;
    try {
      if (wanted !== next) await saveAlarmSound(context, next);
      setWanted(next);
      setUnlocked(true);
    } catch {
      setMessage("Não foi possível gravar a preferência de som. Tente de novo.");
    }
    setBusy(false);
  }

  const label = active ? "Som ligado" : wanted ? "Ativar o som neste navegador" : "Ligar o som";
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
      {message ? <span role="alert" style={{ fontSize: "var(--text-xs)", color: "var(--color-status-warning)" }}>{message}</span> : null}
      <Button type="button" size="sm" variant="secondary" aria-pressed={active} disabled={busy} onClick={() => void toggle()}>
        {active ? <Bell size={14} aria-hidden /> : <BellOff size={14} aria-hidden />} {label}
      </Button>
    </span>
  );
}
