/**
 * health.js — Health probe router.
 */

import { Router } from 'express';
import { existsSync, readFileSync } from 'fs';
import { config } from './config.js';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

export const healthRouter = Router();

healthRouter.get('/health', async (req, res) => {
  // Check amdl executable
  const amdlAvailable = existsSync(config.amdl.bin) || existsSync(`${config.amdl.cwd}/${config.amdl.bin}`);

  // Check wrapper-lite
  let wrapperLiteHealthy = false;
  let regions = [];
  try {
    const wlRes = await fetch(`${config.wrapperLite.url}/status`, { signal: AbortSignal.timeout(2000) });
    if (wlRes.ok) {
      const data = await wlRes.json();
      wrapperLiteHealthy = true;
      regions = data.regions || ['us'];
    }
  } catch {}

  return res.json({
    status: 'ok',
    version: pkg.version,
    timestamp: new Date().toISOString(),
    services: {
      amdl: {
        path: `${config.amdl.cwd}/${config.amdl.bin}`,
        available: amdlAvailable
      },
      wrapperLite: {
        endpoint: config.wrapperLite.url,
        healthy: wrapperLiteHealthy,
        regions
      }
    }
  });
});
