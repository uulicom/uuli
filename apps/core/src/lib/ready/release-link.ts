// A missing link in an AI draft must be resolved before Messages can send it.
// Leave ordinary bracketed text and Markdown links alone.
const slot =
  /\[(?:[^\[\]\r\n]{1,75}\s+)?(?:link|url)(?:\s+(?:here|to [^\[\]\r\n]{1,60}))?\](?!\()/i;
export const missingLink = (text: string) => slot.test(text);
export function fillLink(text: string, url: string) {
  return text.replace(slot, () => url);
}
export const releasePage = (text: string) =>
  /https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/releases\b/i.test(text);
