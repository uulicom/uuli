// Offer a whole, short preference the person just typed. Never infer a note from a reply,
// an old chat, a pasted document or a fragment of a longer sentence.
export function suggestedPreference(text: string) {
  return /^I (?:prefer|like|love) (?:(?:early |late )?(?:morning|afternoon|evening) (?:meetings|calls|appointments)|(?:short|brief|concise|detailed|casual|formal|direct) (?:answers|replies|messages|emails|updates)|(?:bullet points|numbered lists|plain language|short paragraphs))[.!]?$/i.test(
    text.trim()
  );
}
