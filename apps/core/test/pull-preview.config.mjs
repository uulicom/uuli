// Standalone fixture for offline visual checks. No app session or GitHub access.
import { svelte } from '@sveltejs/vite-plugin-svelte';
import tailwindcss from '@tailwindcss/vite';
export default { plugins: [svelte({ configFile: false }), tailwindcss()] };
