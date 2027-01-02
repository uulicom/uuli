// Stands in for SvelteKit's $app modules, so the real team panel runs without the app around it.
const nothing = () => {};
export const beforeNavigate = nothing;
export const afterNavigate = nothing;
export const replaceState = nothing;
export const pushState = nothing;
export const goto = async () => {};
export const page = { url: new URL(location.href), params: {}, state: {}, data: {} };
