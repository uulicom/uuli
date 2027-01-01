import { Refused } from '../api.ts';

export const imageTypes = ['image/png', 'image/jpeg', 'image/webp'];
export const imageProblem = 'Choose a PNG, JPEG or WebP image up to 20 MB.';
export const artStyles = [
  { id: 'uuli', label: 'Uuli style' },
  { id: 'custom', label: 'My style' }
];

export async function openAvatar(file: Blob) {
  if (!imageTypes.includes(file.type) || file.size > 20 * 1024 * 1024) throw Error();
  return createImageBitmap(file);
}

// Crop on the device. The source image never enters the request.
export function cropAvatar(image: ImageBitmap, zoom = 100) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 256;
  const context = canvas.getContext('2d');
  if (!context) throw Error();
  const side = Math.min(image.width, image.height) * (100 / zoom);
  context.drawImage(
    image,
    (image.width - side) / 2,
    (image.height - side) / 2,
    side,
    side,
    0,
    0,
    256,
    256
  );
  return canvas.toDataURL('image/png');
}

// Fit the full reference inside the same bounded PNG as a saved portrait.
export async function referencePreview(file: Blob) {
  const image = await openAvatar(file);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 256;
    const context = canvas.getContext('2d');
    if (!context) throw Error();
    const scale = 256 / Math.max(image.width, image.height);
    const w = image.width * scale,
      h = image.height * scale;
    context.drawImage(image, (256 - w) / 2, (256 - h) / 2, w, h);
    return canvas.toDataURL('image/png');
  } finally {
    image.close();
  }
}

export async function generateAvatar(
  profile: string,
  description: string,
  style: string,
  signal: AbortSignal,
  subject: { project: true } | { name: string; role: string; reference?: string }
) {
  const endpoint = '/api/agents/identity';
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      action: 'portrait',
      profile,
      description,
      style,
      ...('project' in subject
        ? { project: true }
        : {
            name: subject.name.trim() || undefined,
            role: subject.role.trim() || undefined,
            reference: subject.reference
          })
    }),
    signal
  });
  if (!response.ok) throw new Refused(endpoint, response.status);
  return response.blob();
}
