import { error, json, isHttpError } from '@sveltejs/kit';
import { projectChange, changeProject, library } from '#lib/server/projects.ts';
import { record } from '#lib/server/diagnostics.ts';
export async function GET() {
  return json(await library(), { headers: { 'cache-control': 'no-store' } });
}
export async function POST({ request }) {
  const body = projectChange.safeParse(await request.json().catch(() => null));
  if (!body.success) error(400, 'Check the project name or folder.');
  try {
    const result = await changeProject(body.data);
    record('project.change', { action: body.data.action, ok: true });
    return json(result);
  } catch (e) {
    record('project.change', { action: body.data.action, ok: false });
    if (isHttpError(e)) throw e;
    error(409, 'Could not save this project. Check folder access and try again.');
  }
}
