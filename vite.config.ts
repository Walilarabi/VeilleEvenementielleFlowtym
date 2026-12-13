import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {defineConfig} from 'vite';

const projectRoot = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig(() => {
  return {
    plugins: [react(), tailwindcss()],
    // Contexte de déploiement figé au build (variables système Vercel, vides en local).
    // Sert au bandeau d'environnement : une préversion ne doit jamais passer pour la production.
    define: {
      __FLOWTYM_DEPLOY_ENV__: JSON.stringify(process.env.VERCEL_ENV || 'local'),
      __FLOWTYM_GIT_REF__: JSON.stringify(process.env.VERCEL_GIT_COMMIT_REF || ''),
      __FLOWTYM_GIT_SHA__: JSON.stringify((process.env.VERCEL_GIT_COMMIT_SHA || '').slice(0, 7)),
    },
    resolve: {
      alias: {
        '@': path.resolve(projectRoot, '.'),
      },
    },
    server: {
      host: '0.0.0.0',
      port: 3000,
      allowedHosts: true as const,
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
