/** Shared space and hit targets for header controls, measured from the right edge. */
export function headerIndicators(width: number, compact: boolean, sorted: boolean, filtered: boolean) {
  const full = !compact || width >= 96;
  const sortWidth = full || sorted ? 14 : 0;
  const filterWidth = full || filtered ? 14 : 0;
  return { sortWidth, filterWidth, total: sortWidth + filterWidth };
}
