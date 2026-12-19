// Build this only from the values used for this invocation. Never cache it on a turn or a profile.
export function credentialOutput(values: readonly string[]) {
  const forms = new Set<string>();
  for (const value of values) {
    if (!value) continue;
    const bytes = Buffer.from(value);
    const url = encodeURIComponent(value);
    const form = new URLSearchParams({ v: value }).toString().slice(2);
    const base64 = bytes.toString('base64');
    const hex = bytes.toString('hex');
    for (const escaped of [url, form]) {
      forms.add(escaped);
      forms.add(escaped.replace(/%[A-F0-9]{2}/g, (pair) => pair.toLowerCase()));
    }
    forms.add(value);
    forms.add(JSON.stringify(value).slice(1, -1));
    forms.add(base64);
    forms.add(base64.replace(/=+$/, ''));
    forms.add(bytes.toString('base64url'));
    forms.add(hex);
    forms.add(hex.toUpperCase());
  }
  const longestFirst = [...forms].sort((a, b) => b.length - a.length);
  const contains = (text: string) => longestFirst.some((value) => text.includes(value));
  const mask = (text: string) => {
    if (!contains(text)) return text;
    if (contains('[private]')) return '[private]';
    return longestFirst.reduce((s, value) => s.replaceAll(value, '[private]'), text);
  };
  return { contains, mask };
}
