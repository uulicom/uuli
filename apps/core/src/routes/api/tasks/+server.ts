import { error, json } from '@sveltejs/kit';
import { changeTask, contacts, taskIndex, taskMessages, taskSpace } from '#lib/server/tasks.ts';

export async function GET({ url }) {
  const id = url.searchParams.get('id');
  const query = url.searchParams.get('contact');
  if (query !== null) return json(await contacts(query.slice(0, 100)));
  if (!id) return json(await taskIndex());
  if (url.searchParams.has('messages')) return json(await taskMessages(id));
  const data = await taskSpace(id);
  if (!data) error(404, 'Task no longer available');
  return json(data);
}

export async function POST({ request }) {
  const body = await request.json().catch(() => null);
  const result = body && typeof body === 'object' && (await changeTask(body));
  if (!result) error(400, 'Could not save this task change');
  return json(result);
}
