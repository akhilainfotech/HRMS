export const businessTimeZone = "Asia/Kolkata";

export function businessDate(value: Date | string = new Date()) {
  const date = typeof value === "string" ? new Date(value) : value;
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: businessTimeZone, year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(date);
  const part = (type: string) => parts.find((p) => p.type === type)!.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}

export function formatBusinessDate(value: string) {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: businessTimeZone, year: "numeric", month: "short", day: "2-digit",
  }).format(new Date(value));
}

export function formatBusinessTime(value: string) {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: businessTimeZone, hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
  }).format(new Date(value)) + " IST";
}

export function formatBusinessDateTime(value: string) {
  return `${formatBusinessDate(value)}, ${formatBusinessTime(value)}`;
}

export function monthRange(month: string) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || Number(month.slice(0, 4)) < 1) {
    throw new Error("Select a valid attendance month.");
  }
  const year = Number(month.slice(0, 4));
  const number = Number(month.slice(5));
  const nextYear = number === 12 ? year + 1 : year;
  const nextMonth = number === 12 ? 1 : number + 1;
  return { start: `${month}-01`, end: `${String(nextYear).padStart(4, "0")}-${String(nextMonth).padStart(2, "0")}-01` };
}

export function csvCell(value: unknown) {
  let text = String(value ?? "");
  if (/^[\s\uFEFF]*[=+\-@]/.test(text) || /^[\t\r\n]/.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}
