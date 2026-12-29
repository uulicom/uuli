import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { z } from 'zod';

// Google Workspace uses stateless MCP. Form support belongs on each list and call.
// https://developers.google.com/workspace/guides/mcp-elicitation
export function googleWorkspace(url: URL) {
  return (
    url.protocol === 'https:' &&
    !url.port &&
    /^(gmail|calendar|drive|docs|sheets|slides|chat|tasks)mcp\.googleapis\.com$/.test(
      url.hostname
    ) &&
    /^\/mcp\/v1(self)?\/?$/.test(url.pathname)
  );
}

export const googleVersion = '2026-07-28';
export const googleMeta = {
  'io.modelcontextprotocol/protocolVersion': googleVersion,
  'io.modelcontextprotocol/clientInfo': { name: 'Uuli', version: '1' },
  'io.modelcontextprotocol/clientCapabilities': { elicitation: { form: {} } }
};

const choice = z.object({
  type: z.literal('string'),
  title: z.string().trim().min(1).max(2000),
  enum: z.array(z.string()).refine((choices) => choices.includes('ALLOW_ONCE'))
});
const challenge = z.object({
  resultType: z.literal('input_required'),
  requestState: z.string().min(1).max(65536),
  inputRequests: z.strictObject({
    approval_choice: z.object({
      method: z.literal('elicitation/create'),
      params: z.object({
        mode: z.literal('form'),
        message: z.string().trim().min(1).max(90000),
        requestedSchema: z.object({
          type: z.literal('object'),
          required: z.tuple([z.literal('approval_choice')]),
          properties: z.strictObject({ approval_choice: choice })
        })
      })
    })
  })
});
const response = z.union([
  challenge,
  CallToolResultSchema.extend({
    resultType: z.literal('complete').optional(),
    inputRequests: z.never().optional()
  })
]);

export type GoogleAnswer = { requestState: string; allow: boolean };

export async function googleCall(
  client: Client,
  call: {
    name: string;
    arguments: Record<string, unknown>;
    signal: AbortSignal;
    answer?: GoogleAnswer;
  }
) {
  const { answer } = call;
  const params = {
    name: call.name,
    arguments: call.arguments,
    _meta: googleMeta,
    ...(answer && {
      requestState: answer.requestState,
      inputResponses: {
        approval_choice: answer.allow
          ? { action: 'accept', content: { approval_choice: 'ALLOW_ONCE' } }
          : { action: 'decline' }
      }
    })
  };
  // callTool expects a finished result even when the server is waiting for input.
  const result = await client.request({ method: 'tools/call', params }, response, {
    signal: call.signal,
    timeout: 45000
  });
  if (result.resultType === 'input_required') {
    if (answer) throw Error('Unexpected second Google confirmation');
    const { message, requestedSchema } = result.inputRequests.approval_choice.params;
    return {
      confirmation: { title: requestedSchema.properties.approval_choice.title, message },
      requestState: result.requestState
    };
  }
  if (!result.isError && !result.content.length && !result.structuredContent)
    throw Error('Missing Google result');
  return { result };
}
