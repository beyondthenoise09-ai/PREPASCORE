import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(({ mode }) => {
  // Load env file based on `mode` in the current working directory.
  // The third parameter '' tells Vite to load all env vars, regardless of the `VITE_` prefix.
  // Cast process to any to avoid "Property 'cwd' does not exist on type 'Process'" error if types are missing.
  const env = loadEnv(mode, (process as any).cwd(), '');

  return {
    plugins: [react()],
    define: {
      // Logic: Use the build-time variable if present (e.g. Netlify/Local .env).
      // If empty, fall back to checking `window.env.API_KEY` (Tiny.host/static config).
      'process.env.API_KEY': `("${env.API_KEY || process.env.API_KEY || ''}" || (window.env && window.env.API_KEY) || "")`,
    }
  };
});