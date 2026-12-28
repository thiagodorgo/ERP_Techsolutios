export function formatQrVehicleLabel(plate: string | null | undefined, code: string): string {
  const displayPlate = plate?.trim().toUpperCase();
  if (displayPlate) return displayPlate;

  // Mantém a convenção da etiqueta: acumula todo o código opaco e usa dois dígitos.
  let suffix = 0;
  for (let index = 0; index < code.length; index++) {
    suffix = (suffix * 31 + code.charCodeAt(index)) % 100;
  }
  return `S/PL ${String(suffix).padStart(2, "0")}`;
}
