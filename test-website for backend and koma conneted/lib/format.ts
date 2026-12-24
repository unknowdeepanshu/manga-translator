/**
 * Deterministic UTC date/time formatting.
 *
 * `toLocale*` methods depend on the runtime locale and timezone, so the same
 * timestamp renders differently on the server and in the browser and causes
 * hydration mismatches. These helpers use UTC getters only and therefore
 * produce identical output on server and client.
 */

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

export function formatDateUtc(timestamp: string): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "—";
  return `${pad(date.getUTCMonth() + 1)}/${pad(date.getUTCDate())}/${date.getUTCFullYear()}`;
}

export function formatTimeUtc(timestamp: string): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "—";
  return `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}`;
}

export function formatDateTimeUtc(timestamp: string): string {
  return `${formatDateUtc(timestamp)} ${formatTimeUtc(timestamp)} UTC`;
}
