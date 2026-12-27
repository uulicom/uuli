<script lang="ts">
  // A scaled rendering of the real document, without scripts, navigation or network.
  // The outer application never receives page markup as its own DOM.
  let { load }: { load: () => Promise<string> } = $props();
  let root: HTMLDivElement;
  let width = $state(0),
    visible = $state(false),
    doc = $state('');
  function snapshot(source: string) {
    const t = document.createElement('template');
    t.innerHTML = source;
    for (const el of t.content.querySelectorAll(
      'script,base,link,meta,iframe,frame,object,embed,template,audio,video,source,track,portal,noscript,foreignObject,animate,animateMotion,animateTransform,set,math'
    ))
      el.remove();
    for (const el of t.content.querySelectorAll('*')) {
      for (const attr of [...el.attributes]) {
        const name = attr.localName.toLowerCase();
        if (
          /^on|^(srcdoc|action|formaction|ping|target|download|autofocus|contenteditable|srcset|poster|background|manifest|data|nonce|integrity|is|base|autoplay)$/.test(
            name
          ) ||
          (/^(href|src)$/.test(name) &&
            !(el.localName === 'use' && /^#[\w-]+$/.test(attr.value)) &&
            !(
              ['img', 'image'].includes(el.localName) &&
              /^data:image\/(png|gif|jpeg|webp);base64,/i.test(attr.value)
            ))
        )
          el.removeAttributeNode(attr);
      }
    }
    return (
      `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'"><meta name="referrer" content="no-referrer"><style>html{color-scheme:light;overflow:hidden;background:white}body{overflow-wrap:anywhere}img,svg{max-inline-size:100%}*{animation:none!important;transition:none!important;pointer-events:none!important}</style>` +
      t.innerHTML
    );
  }
  $effect(() => {
    const observer = new IntersectionObserver(
      ([entry]) => {
        visible = entry.isIntersecting;
      },
      { rootMargin: '120px' }
    );
    observer.observe(root);
    return () => observer.disconnect();
  });
  $effect(() => {
    if (!visible) return;
    let current = true;
    load()
      .then((html) => {
        if (current) doc = snapshot(html);
      })
      .catch(() => {});
    return () => {
      current = false;
      doc = '';
    };
  });
</script>

<div class="mini" bind:this={root} bind:clientWidth={width} aria-hidden="true" inert>
  {#if doc && width}<iframe
      title="Page thumbnail"
      sandbox=""
      referrerpolicy="no-referrer"
      srcdoc={doc}
      tabindex="-1"
      style:transform={'scale(' + width / 480 + ')'}
    ></iframe>{/if}
</div>

<style>
  .mini {
    position: relative;
    overflow: hidden;
    inline-size: 100%;
    aspect-ratio: 16/9;
    background: var(--color-surface-inset);
    border-radius: 12px;
    pointer-events: none;
    isolation: isolate;
  }
  .mini iframe {
    position: absolute;
    inset-block-start: 0;
    inset-inline-start: 0;
    inline-size: 480px;
    block-size: 270px;
    max-inline-size: none;
    border: 0;
    transform-origin: top left;
    pointer-events: none;
  }
</style>
