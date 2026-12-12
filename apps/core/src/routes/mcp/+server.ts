import { handleMcp } from '#lib/server/mcp.ts';

// Uuli's MCP server, for the user's own AI. See lib/server/mcp.ts.
export const GET = ({ request }) => handleMcp(request);
export const POST = ({ request }) => handleMcp(request);
export const DELETE = ({ request }) => handleMcp(request);
