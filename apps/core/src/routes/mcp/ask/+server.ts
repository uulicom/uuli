import { handlePermitMcp } from '#lib/server/ai/permit-server.ts';

// Claude Code's permission prompt for the user's own tools, only while that call runs, under its
// own per-call token. See lib/server/ai/permits.ts.
export const GET = ({ request }) => handlePermitMcp(request);
export const POST = ({ request }) => handlePermitMcp(request);
export const DELETE = ({ request }) => handlePermitMcp(request);
