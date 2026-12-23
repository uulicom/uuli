// WebKitGTK can ignore print() while the app is still loading. Give it a finished
// document with just the saved page, no chat history or surrounding controls.
const sheet = `<!doctype html>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy"
  content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<style>
  body { font: 11pt/1.5 sans-serif; color: CanvasText; background: Canvas; overflow-wrap: anywhere }
  h1 { font-size: 18pt }
  h2 { font-size: 15pt }
  h3 { font-size: 13pt }
  h1, h2, h3 { break-after: avoid }
  .text-caption { font-size: 9pt }
  pre { white-space: pre-wrap }
  a { color: inherit }
  table { border-collapse: collapse; max-inline-size: 100% }
  tr { break-inside: avoid }
  th, td { padding: 0.35em; text-align: start; border: 1px solid currentColor }
</style>
<body></body>`;

export async function printLinuxDraft(source: HTMLElement) {
  const host = source.ownerDocument;
  const frame = host.createElement('iframe');
  frame.setAttribute('sandbox', 'allow-same-origin allow-modals');
  frame.setAttribute('aria-hidden', 'true');
  frame.tabIndex = -1;
  frame.style.cssText =
    'position:fixed;inset-block-start:0;inset-inline-start:-2000px;inline-size:800px;block-size:1000px;pointer-events:none;border:0';
  try {
    await new Promise<void>((resolve, reject) => {
      frame.onload = () => resolve();
      frame.onerror = () => reject(new Error('Could not load the print page.'));
      frame.srcdoc = sheet;
      host.body.appendChild(frame);
    });

    const page = frame.contentDocument;
    const view = frame.contentWindow;
    if (!page?.body || !view) throw new Error('Missing print page.');
    if (!source.isConnected) return;
    page.title = source.querySelector('h1')?.textContent ?? '';
    page.body.appendChild(page.importNode(source, true));
    // Let WebKit finish the load event before opening its synchronous print dialog.
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    if (source.isConnected) view.print();
  } finally {
    frame.remove();
  }
}
