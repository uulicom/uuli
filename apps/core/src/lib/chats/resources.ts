export type LinkedPull = {
  repo: string;
  number: number;
  sha: string;
  kind: 'checkout' | 'published';
};
export type Preview = {
  chat: string;
  session: string;
  port: number;
  token: string;
  configuration?: string;
  service?: string;
  browser?: string;
  primary?: boolean;
  dynamic?: boolean;
  ready: boolean;
  httpStatus?: number;
};
export type ChatResources = { links: Record<string, LinkedPull[]>; servers: Preview[] };
