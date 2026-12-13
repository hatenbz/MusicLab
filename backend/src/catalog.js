/**
 * catalog.js — Apple Music catalog proxy routes for search, URL resolution,
 * album/playlist tracklists (with pagination), and artist discographies.
 */

import { Router } from 'express';
import {
  searchCatalog,
  fetchAlbumDetails,
  fetchPlaylistDetails,
  fetchArtistDetails,
  resolveCatalogUrl,
} from './appleMusic.js';

export const catalogRouter = Router();

function sendCatalogError(res, err, fallbackMessage = 'Apple Music catalog lookup failed.') {
  if (err?.code === 'INVALID_URL') {
    return res.status(400).json({ error: { code: 'INVALID_URL', message: err.message } });
  }
  const status = Number.isInteger(err?.status) && err.status >= 400 && err.status < 600
    ? err.status
    : 500;
  return res.status(status).json({
    error: {
      code: status === 404 ? 'NOT_FOUND' : 'UPSTREAM_ERROR',
      message: err?.message || fallbackMessage,
    }
  });
}

catalogRouter.get('/search', async (req, res) => {
  const { term, types = 'albums,songs,playlists,artists', storefront = 'us', limit = '20' } = req.query;

  if (!term || typeof term !== 'string' || !term.trim()) {
    return res.status(400).json({
      error: {
        code: 'INVALID_REQUEST',
        message: 'Search parameter "term" is required.'
      }
    });
  }

  const parsedLimit = Math.min(Math.max(parseInt(limit, 10) || 20, 1), 50);

  try {
    const results = await searchCatalog({
      term,
      types: String(types),
      storefront: String(storefront),
      limit: parsedLimit,
    });
    return res.json({ results });
  } catch (err) {
    return sendCatalogError(res, err, 'Apple Music search failed.');
  }
});

catalogRouter.get('/resolve', async (req, res) => {
  const { url } = req.query;
  if (!url || typeof url !== 'string' || !url.trim()) {
    return res.status(400).json({
      error: { code: 'INVALID_REQUEST', message: 'Query parameter "url" is required.' }
    });
  }

  try {
    const resolved = await resolveCatalogUrl(url);
    if (!resolved) {
      return res.status(404).json({
        error: { code: 'NOT_FOUND', message: 'Item not found in Apple Music catalog.' }
      });
    }
    return res.json(resolved);
  } catch (err) {
    return sendCatalogError(res, err, 'Could not resolve Apple Music URL.');
  }
});

catalogRouter.get('/albums/:id', async (req, res) => {
  const storefront = typeof req.query.storefront === 'string' ? req.query.storefront : 'us';
  try {
    const item = await fetchAlbumDetails(storefront, req.params.id);
    if (!item) {
      return res.status(404).json({
        error: { code: 'NOT_FOUND', message: 'Album not found in Apple Music catalog.' }
      });
    }
    return res.json({ item });
  } catch (err) {
    return sendCatalogError(res, err, 'Could not load album tracks.');
  }
});

catalogRouter.get('/playlists/:id', async (req, res) => {
  const storefront = typeof req.query.storefront === 'string' ? req.query.storefront : 'us';
  try {
    const item = await fetchPlaylistDetails(storefront, req.params.id);
    if (!item) {
      return res.status(404).json({
        error: { code: 'NOT_FOUND', message: 'Playlist not found in Apple Music catalog.' }
      });
    }
    return res.json({ item });
  } catch (err) {
    return sendCatalogError(res, err, 'Could not load playlist tracks.');
  }
});

catalogRouter.get('/artists/:id', async (req, res) => {
  const storefront = typeof req.query.storefront === 'string' ? req.query.storefront : 'us';
  try {
    const details = await fetchArtistDetails(storefront, req.params.id);
    if (!details) {
      return res.status(404).json({
        error: { code: 'NOT_FOUND', message: 'Artist not found in Apple Music catalog.' }
      });
    }
    return res.json(details);
  } catch (err) {
    return sendCatalogError(res, err, 'Could not load artist discography.');
  }
});
