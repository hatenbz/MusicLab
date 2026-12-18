/**
 * server.js — Main express entry point for musiclab-backend.
 */

import dns from 'node:dns';
import express from 'express';

// Prefer IPv4 when upstream hosts (e.g. ListenBrainz) advertise IPv6 records
// that reset or stall on networks without reliable IPv6 routing.
dns.setDefaultResultOrder('ipv4first');
import { dirname, join } from 'path';
import { existsSync } from 'fs';
import { fileURLToPath } from 'url';
import { config } from './config.js';
import { requireAuth, authRouter } from './auth.js';
import { healthRouter } from './health.js';
import { jobsRouter } from './jobs.js';
import { logsRouter } from './logs.js';
import { destinationsRouter } from './destinations.js';
import { catalogRouter } from './catalog.js';
import { discoveryRouter } from './discovery/routes.js';
import { initializeDiscoveryKey } from './discovery/secrets.js';
import { startDiscoverySyncScheduler } from './discovery/sync.js';
import { recoverActiveJobs } from './jobRunner.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = join(__dirname, '..', 'public');

export function createApp() {
  // Fail fast on a malformed discovery master key (generates one if absent).
  initializeDiscoveryKey();

  const app = express();

  app.use(express.json({ limit: '4mb' }));

  // Public unauthenticated health check, static Web UI assets, and login/session endpoints
  app.use('/', healthRouter);
  if (existsSync(PUBLIC_DIR)) {
    app.use(express.static(PUBLIC_DIR, {
      index: 'index.html',
      redirect: false,
      setHeaders: (res, filePath) => {
        if (filePath.endsWith('index.html')) {
          res.setHeader('Cache-Control', 'no-cache');
        }
      }
    }));
  }
  app.use('/auth', authRouter);

  // Authenticated routes
  app.use('/catalog', requireAuth, catalogRouter);
  app.use('/jobs', requireAuth, jobsRouter);
  app.use('/logs', requireAuth, logsRouter);
  app.use('/destinations', requireAuth, destinationsRouter);
  app.use('/discovery', requireAuth, discoveryRouter);

  // Fallback 404 handler
  app.use((req, res) => {
    res.status(404).json({
      error: {
        code: 'NOT_FOUND',
        message: `Endpoint ${req.method} ${req.url} does not exist.`
      }
    });
  });

  return app;
}

// Start standalone server if directly invoked
if (process.argv[1]?.endsWith('server.js')) {
  recoverActiveJobs();
  const app = createApp();
  app.listen(config.port, config.host, () => {
    console.log(`[musiclab-backend] listening on ${config.host}:${config.port}`);
    startDiscoverySyncScheduler();
  });
}
