// D-DONO-2712-FOTOS-LEGENDA-E-DESENHO — a legenda da foto é a posição, curta: a etapa já aparece ao lado.

/** "Frente do veículo" → "Frente"; "Lateral esquerda na saída" → "Lateral esquerda". */
export function shortPositionLabel(label: string): string {
  return label.replace(/ na saída$/, "").replace(/^(Frente|Traseira) do veículo$/, "$1");
}

/** Várias fotos na mesma posição ganham número ("Frente 1", "Frente 2"); a única fica sem número. */
export function numberRepeatedLabels(labels: readonly string[]): string[] {
  const seen = new Map<string, number>();
  return labels.map((label) => {
    if (labels.filter((other) => other === label).length === 1) return label;
    const number = (seen.get(label) ?? 0) + 1;
    seen.set(label, number);
    return `${label} ${number}`;
  });
}
