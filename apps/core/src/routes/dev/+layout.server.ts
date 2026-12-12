// The /dev pages show fixtures and this Mac's memory for development only: a built app answers
// 404 for every one of them. The app turns server-side rendering off, and with it off the server
// sends the page's shell without running any load, so a built app would answer 200. Here it is on
// outside development, so this load runs on the first request and its 404 is the answer's status.
import { error } from '@sveltejs/kit';

export const ssr = !import.meta.env.DEV;

export function load() {
  if (!import.meta.env.DEV) error(404);
}
