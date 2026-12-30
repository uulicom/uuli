// Parse into an inert template. Keep static drawings, styles and embedded pictures only.
export function staticPage(source: string) {
  const t = document.createElement('template');
  t.innerHTML = source;
  for (const el of t.content.querySelectorAll(
    'script,base,link,meta,iframe,frame,object,embed,template,audio,video,source,track,portal,noscript,foreignObject,animate,animateMotion,animateTransform,set,form,input,textarea,select'
  ))
    el.remove();
  for (const el of t.content.querySelectorAll('*')) {
    for (const a of [...el.attributes]) {
      if (
        /^on|^(srcdoc|action|formaction|ping|target|download|autofocus|contenteditable|srcset|poster|background|manifest)$/i.test(
          a.name
        )
      )
        el.removeAttribute(a.name);
      if (
        /^(src|href|xlink:href)$/i.test(a.name) &&
        !(
          (el.localName === 'img' || el.localName === 'image') &&
          /^data:image\/(png|gif|jpeg|webp);base64,/i.test(a.value)
        ) &&
        !(el.localName === 'use' && a.value.startsWith('#'))
      )
        el.removeAttribute(a.name);
    }
  }
  return (
    `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><meta name="referrer" content="no-referrer"><style>html{color-scheme:light}</style>` +
    t.innerHTML
  );
}
