/**
 * Compute a deterministic UTC Date N days in the future at a fixed UTC hour/minute.
 */
export function futureDate(daysFromNow: number, hourUtc = 10, minuteUtc = 0): Date {
  const d = new Date(Date.now() + daysFromNow * 86_400_000);
  d.setUTCHours(hourUtc, minuteUtc, 0, 0);
  return d;
}

export function futureIso(daysFromNow: number, hourUtc = 10, minuteUtc = 0): string {
  return futureDate(daysFromNow, hourUtc, minuteUtc).toISOString();
}
