// Decode only as an image. No generated nodes, clickable links, script,
// embedded documents or SVG URLs enter the live view or expanded tab.
export async function drawingPng(source: string) {
  if (
    source.length > 1_000_000 ||
    /<!DOCTYPE|<!ENTITY|<\?xml-stylesheet|<(?:[\w.-]+:)?(?:script|foreignObject|animate\w*|set)\b|\son\w+\s*=|@import|(?:href|src)\s*=\s*["'](?!#)|url\((?!\s*["']?#)/i.test(
      source
    )
  )
    throw Error();
  const image = new Image();
  image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(source);
  await image.decode();
  const size = Math.max(image.naturalWidth, image.naturalHeight);
  if (!size || size > 16384) throw Error();
  const scale = Math.min(3, 2400 / size);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height);
  return new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject()), 'image/png')
  );
}
