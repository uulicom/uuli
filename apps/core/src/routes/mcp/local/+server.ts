import { handleLocalMcp } from '#lib/server/live/server.ts';

// Uuli's own read tools for a chat's AI, only while that chat's call runs. See lib/server/live/.
export const GET = ({ request }) => handleLocalMcp(request);
export const POST = ({ request }) => handleLocalMcp(request, true);
export const DELETE = ({ request }) => handleLocalMcp(request);
