import { faceImage } from '#lib/server/people.ts';

/** A person's face, cropped on this Mac from the Photos library's local preview. */
export async function GET({ url }) {
  const image = await faceImage(url.searchParams.get('id') ?? '');
  if (!image) return new Response('none', { status: 404 });
  return new Response(new Uint8Array(image), {
    headers: { 'content-type': 'image/jpeg', 'cache-control': 'private, no-store' }
  });
}
