export function statusLabel(t: (key: string) => string, status: string): string {
  const key = `status.${status}`;
  const translated = t(key);
  return translated === key ? status : translated;
}
