/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import express from 'express';
import { createServer as createViteServer } from 'vite';
import dotenv from 'dotenv';

dotenv.config();

const app = express();
app.use(express.json());

const port = Number(process.env.PORT) || 3000;

// L'ancien point /api/agent/search (Gemini + recherche web) a été retiré le 11/12/2026 :
// aucun écran ne l'appelait, il engageait une API payante et produisait des événements
// sans preuve vérifiable. La veille passe par des propositions sourcées (docs/EVENT_INTELLIGENCE.md).

// 1. Health check
app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    service: 'Flowtym RMS dev server',
    time: new Date().toISOString(),
  });
});

async function startServer() {
  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static('dist'));
    app.get('*', (req, res) => {
      res.sendFile('dist/index.html', { root: '.' });
    });
  }

  const server = app.listen(port, '0.0.0.0', () => {
    console.log(`[Flowtym] Server running on http://0.0.0.0:${port}`);
  });

  server.on('error', (err: any) => {
    console.error('[Flowtym Server Error]', err);
  });
}

startServer();
