import { readChatImage, readChatUpload } from '#lib/server/chat-media.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ params, url }) => {
  const upload = params.image.startsWith('upload-');
  const image = await (upload ? readChatUpload : readChatImage)(params.id, params.image);
  if (!image) return new Response(null, { status: 404 });
  const headers = new Headers({
    'content-type': image.mime,
    'x-content-type-options': 'nosniff',
    'content-security-policy': "default-src 'none'",
    'cache-control': upload || 'live' in image ? 'private, no-store' : 'private, max-age=3600'
  });
  if (url.searchParams.get('download') === '1')
    headers.set(
      'content-disposition',
      'attachment; filename="uuli-image-' +
        (upload ? params.image.slice(-8) : params.image.slice(0, 8)) +
        '.' +
        image.ext +
        '"'
    );
  return new Response(image.bytes, { headers });
};
