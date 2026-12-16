export const MAX_FILES = 8;
export const MAX_BYTES = 20 * 1024 * 1024;

export type Attachment = { file: File; marker: string; image: boolean };

export function insertFiles(
  text: string,
  existing: Attachment[],
  files: File[],
  start: number,
  end: number
) {
  if (
    files.length + existing.length > MAX_FILES ||
    [...existing.map((a) => a.file), ...files].reduce((n, f) => n + f.size, 0) > MAX_BYTES
  )
    throw new Error('Attach up to 8 files, 20 MB in total.');
  if (
    files.some((f) =>
      /^(?:\.env(?:\..*)?|id_(?:rsa|ed25519|dsa)|credentials(?:\.json)?|\.npmrc)$|\.(?:pem|p12|pfx|key|kdbx)$/i.test(
        f.name
      )
    )
  )
    throw new Error('Keep credentials and private key files out of chat.');
  if (files.some((f) => !f.size)) throw new Error('One of those files is empty.');
  const added: Attachment[] = [];
  for (const file of files) {
    const image =
      file.type.startsWith('image/') ||
      /\.(png|jpe?g|webp|gif|heic|avif|bmp|tiff?)$/i.test(file.name);
    if (image && /svg/i.test(file.type)) throw new Error('Use a PNG or JPEG copy of this image.');
    const kind = image ? 'Image' : 'File';
    let i = 1;
    while (
      text.includes('[#' + kind + ' ' + i + ']') ||
      [...existing, ...added].some((a) => a.marker === '[#' + kind + ' ' + i + ']')
    )
      i++;
    added.push({ file, image, marker: '[#' + kind + ' ' + i + ']' });
  }
  const before = text.slice(0, start),
    after = text.slice(end);
  const prefix =
    before +
    (/\S$/.test(before) ? ' ' : '') +
    added.map((a) => a.marker).join(' ') +
    (/^\s/.test(after) ? '' : ' ');
  return { text: prefix + after, caret: prefix.length, files: [...existing, ...added] };
}

// Removing the chip detaches the file. A missing inline reference still needs a label.
export function withMarkers(text: string, files: Attachment[]) {
  return [text.trim(), ...files.filter((f) => !text.includes(f.marker)).map((f) => f.marker)]
    .filter(Boolean)
    .join(' ');
}

export function withoutMarkers(text: string, files: Attachment[]) {
  for (const { marker } of files) text = text.replaceAll(marker + ' ', '').replaceAll(marker, '');
  return text;
}

// Browser decoding also handles screenshots and WebKit's clipboard image formats.
async function imagePng(file: File) {
  const src = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = src;
    await image.decode();
    const factor = Math.min(1, 2048 / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.naturalWidth * factor));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * factor));
    canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject()), 'image/png')
    );
  } finally {
    URL.revokeObjectURL(src);
  }
}

export class AttachmentError extends Error {}
export async function attachmentForm(text: string, now: boolean, files: Attachment[]) {
  const form = new FormData();
  form.set('text', text);
  form.set('now', String(now));
  let bytes = 0;
  for (const { file, marker, image } of files) {
    const blob = image
      ? await imagePng(file).catch(() => {
          throw new AttachmentError('Couldn’t open ' + marker + '. Try a PNG or JPEG copy.');
        })
      : file;
    bytes += blob.size;
    if (bytes > MAX_BYTES)
      throw new AttachmentError(
        'These files exceed 20 MB after image conversion. Try fewer files.'
      );
    // Only the file type travels with the bytes. The display name stays in the editor.
    const ext = image
      ? 'png'
      : (file.name.match(/\.([a-z0-9]{1,12})$/i)?.[1]?.toLowerCase() ?? 'txt');
    form.append(marker, blob, 'item.' + ext);
  }
  return form;
}

export function attachmentWarning(status: number) {
  switch (status) {
    case 403:
      return 'Attachments need a connected AI with full text enabled. Check your AI settings.';
    case 413:
      return 'Try fewer or smaller attachments. Use up to 8 files and 20 MB total. Keep each image under 5 MB and each Office document or PDF under 20,480 characters.';
    case 415:
      return 'Uuli couldn’t read one of these files. Try an image, text, PDF or Office document.';
    case 422:
      return 'An attachment may contain a password, key or access code. Check the files before sending.';
    case 424:
      return 'Uuli couldn’t check the image for sensitive text. Try another image.';
    case 409:
      return 'Choose Claude or Codex to send images.';
    default:
      return 'Uuli couldn’t send the attachments. Try again.';
  }
}
