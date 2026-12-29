// Som de chamado novo, sintetizado no navegador (sem arquivo externo). O navegador só libera áudio depois de um gesto
// da pessoa: `unlock` é chamado no clique e nada toca antes dele.

const MAX_BEEPS_PER_CYCLE = 3;

export function createAlarmSound() {
  let context: AudioContext | null = null;
  return {
    async unlock(): Promise<boolean> {
      const Ctor = typeof window === "undefined" ? undefined : window.AudioContext;
      if (!Ctor) return false;
      try {
        context ??= new Ctor();
        await context.resume();
        return true;
      } catch {
        return false;
      }
    },
    /** Um bipe por chamado novo, até o teto por ciclo. */
    play(times: number): void {
      if (!context) return;
      for (let index = 0; index < Math.min(times, MAX_BEEPS_PER_CYCLE); index += 1) {
        const oscillator = context.createOscillator();
        const gain = context.createGain();
        oscillator.frequency.value = 880;
        gain.gain.value = 0.2;
        oscillator.connect(gain);
        gain.connect(context.destination);
        const start = context.currentTime + index * 0.6;
        oscillator.start(start);
        oscillator.stop(start + 0.35);
      }
    },
    close(): void {
      void context?.close();
      context = null;
    },
  };
}
