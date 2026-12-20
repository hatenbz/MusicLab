/* MusicLab Web UI — client logic for the Apple-style redesign. */

const TOKEN_KEY = 'musiclab.token';
const DEST_KEY = 'musiclab.dest';
const ACCENT_KEY = 'musiclab.accent';
const THEME_KEY = 'musiclab.theme';

const ACTIVE_STATES = new Set([
  'queued', 'resolving', 'downloading', 'processing',
  'waiting_for_navidrome', 'verifying'
]);

const state = {
  token: localStorage.getItem(TOKEN_KEY) || '',
  auth: null,
  entered: false,
  destinations: [],
  defaultDestination: '',
  destinationId: localStorage.getItem(DEST_KEY) || '',
  searchResults: { albums: [], songs: [], playlists: [], artists: [] },
  searchCategory: 'all',
  searchAbort: null,
  searchTimer: null,
  previewTimer: null,
  previewSeq: 0,
  queuedUrls: new Set(),
  jobs: [],
  jobsSig: '',
  filter: 'all',
  queueSearch: '',
  jobsTimer: null,
  destTimer: null,
  healthTimer: null,
  health: null,
  healthOpen: false,
  activeTab: 'add',
  preview: { audio: null, item: null, btn: null },
  avatarUrl: '',
  previewItem: null,
  adding: false,
  jobModalId: null,
  jobModalSig: '',
  activeModal: '',
  authMode: 'login',
  discoverySettings: null,
  discoverySettingsLoaded: false,
  discoveryRecommendations: null,
  discoveryRecommendationsError: '',
  discoveryReleases: null,
  discoveryReleasesError: '',
  discoveryStats: null,
  discoveryStatsError: '',
  discoveryStatsRange: '30d',
  discoveryTab: 'for-you',
  discoverySelected: new Set(),
  discoveryLoadingRecommendations: false,
  discoveryLoadingReleases: false,
  discoveryLoadingStats: false,
  discoverySyncing: false,
  libraryIndex: null,
  libraryLoading: false
};

const $ = (id) => document.getElementById(id);

const els = {
  app: $('app'),
  topbar: $('topbar'),
  overlay: $('connect-overlay'),
  connectError: $('connect-error'),
  authServerStatus: $('auth-server-status'),
  loginForm: $('login-form'),
  loginUsername: $('login-username'),
  loginPassword: $('login-password'),
  loginPasswordToggle: $('login-password-toggle'),
  loginSubmit: $('login-submit-btn'),
  tokenForm: $('token-form'),
  tokenInput: $('token-input'),
  tokenToggle: $('token-toggle'),
  tokenSubmit: $('token-submit-btn'),
  authModeToggle: $('auth-mode-toggle'),
  discoverBtn: $('discover-btn'),
  healthPill: $('health-pill'),
  healthPopover: $('health-popover'),
  healthPopoverBody: $('health-popover-body'),
  healthPopoverClose: $('health-popover-close'),
  healthRefreshBtn: $('health-refresh-btn'),
  accountBtn: $('account-btn'),
  topbarAvatar: $('topbar-avatar'),
  topbarAvatarImg: $('topbar-avatar-img'),
  topbarAvatarInitials: $('topbar-avatar-initials'),
  topbarUsername: $('topbar-username'),
  destinationControlWrap: $('destination-control-wrap'),
  destinationSegment: $('destination-segment'),
  headerDestWrap: $('header-dest-wrap'),
  readonlyDestPill: $('readonly-dest-pill'),
  customNameToggle: $('custom-name-toggle'),
  searchCustomNameToggle: $('search-custom-name-toggle'),
  customNameWrap: $('custom-name-wrap'),
  nameInput: $('name-input'),
  urlInput: $('url-input'),
  urlClear: $('url-clear'),
  urlSubmit: $('url-submit'),
  linkPreview: $('link-preview'),
  searchMetaBar: $('search-meta-bar'),
  searchCategoryTabs: $('search-category-tabs'),
  countAll: $('count-all'),
  countAlbums: $('count-albums'),
  countSongs: $('count-songs'),
  countPlaylists: $('count-playlists'),
  countArtists: $('count-artists'),
  searchHint: $('search-hint'),
  results: $('results'),
  searchPlaceholder: $('search-placeholder'),
  jobs: $('jobs'),
  jobFilters: $('job-filters'),
  queueFilterInput: $('queue-filter-input'),
  queueFilterClear: $('queue-filter-clear'),
  clearDoneBtn: $('clear-done-btn'),
  queueSubtitle: $('queue-subtitle'),
  toasts: $('toasts'),
  miniPlayerWrap: $('mini-player-wrap'),
  miniArt: $('mini-player-art'),
  miniTitle: $('mini-player-title'),
  miniArtist: $('mini-player-artist'),
  miniTime: $('mini-player-time'),
  miniToggle: $('mini-player-toggle'),
  miniStop: $('mini-player-stop'),
  miniProgress: $('mini-player-progress'),
  bottomTabs: $('bottom-tabs'),
  tabBadge: $('tab-badge'),
  panelAdd: $('panel-add'),
  panelQueue: $('panel-queue'),
  detailModal: $('detail-modal'),
  detailModalTitle: $('detail-modal-title'),
  detailModalBody: $('detail-modal-body'),
  detailModalClose: $('detail-modal-close'),
  discoverModal: $('discover-modal'),
  discoverModalTitle: $('discover-modal-title'),
  discoverModalBody: $('discover-modal-body'),
  discoverModalClose: $('discover-modal-close'),
  jobModal: $('job-modal'),
  jobModalTitle: $('job-modal-title'),
  jobModalBody: $('job-modal-body'),
  jobModalClose: $('job-modal-close'),
  settingsModal: $('settings-modal'),
  settingsModalTitle: $('settings-modal-title'),
  settingsModalBody: $('settings-modal-body'),
  settingsModalClose: $('settings-modal-close'),
  avatarFileInput: $('avatar-file-input')
};

/* ------------------------------------------------------------------ */
/* Small helpers                                                       */
/* ------------------------------------------------------------------ */

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value == null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key === 'html') node.innerHTML = value;
    else if (key === 'dataset') Object.assign(node.dataset, value);
    else if (key === 'style') node.setAttribute('style', value);
    else if (key.startsWith('on') && typeof value === 'function') {
      node.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (key in node) node[key] = value;
    else node.setAttribute(key, value);
  }
  for (const child of children.flat()) {
    if (child == null || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

const ICONS = {
  play: '<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M8 5.5v13l11-6.5z"/></svg>',
  pause: '<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/></svg>',
  download: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 21h14"/></svg>',
  check: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12 5 5L20 7"/></svg>',
  close: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>',
  retry: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>',
  music: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>'
};

function toast(message, kind = 'info') {
  const node = el('div', { class: `toast ${kind}`, text: message, role: 'status' });
  els.toasts.append(node);
  setTimeout(() => {
    node.style.opacity = '0';
    node.style.transition = 'opacity 200ms ease, transform 200ms ease';
    node.style.transform = 'translateY(10px) scale(0.95)';
    setTimeout(() => node.remove(), 200);
  }, kind === 'err' ? 6000 : 3000);
}

async function api(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (state.token) headers.Authorization = `Bearer ${state.token}`;
  if (options.body != null && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
  const res = await fetch(path.replace(/^\/+/, ''), { ...options, headers });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) {
    const err = new Error(data?.error?.message || `Request failed (HTTP ${res.status})`);
    err.status = res.status;
    err.code = data?.error?.code;
    err.details = data?.error?.details;
    throw err;
  }
  return data;
}

function relativeTime(iso) {
  if (!iso) return '';
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return '';
  const diff = Math.round((Date.now() - then) / 1000);
  if (diff < 45) return 'just now';
  if (diff < 3600) return `${Math.round(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.round(diff / 3600)}h ago`;
  return `${Math.round(diff / 86400)}d ago`;
}

function fmtDuration(ms) {
  if (!ms || ms < 0) return '';
  const total = Math.round(ms / 1000);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${s < 10 ? '0' : ''}${s}`;
}

function activeLike(job) {
  return ACTIVE_STATES.has(job.state);
}

function stateLabel(value) {
  return String(value || '')
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function initials(name) {
  const parts = String(name || '?').trim().split(/\s+/).filter(Boolean);
  return parts.slice(0, 2).map((p) => p[0]).join('').toUpperCase() || '?';
}

function isAppleMusicUrl(value) {
  try {
    return new URL(value).hostname === 'music.apple.com';
  } catch {
    return false;
  }
}

function artworkBox(item, size = 44, round = false) {
  const box = el('div', {
    class: `artwork-box${round ? ' round' : ''}`,
    style: `width:${size}px;height:${size}px;`
  });
  if (item?.artworkUrl) {
    box.append(el('img', {
      src: item.artworkUrl,
      alt: '',
      loading: 'lazy',
      onerror: (event) => {
        event.target.remove();
        box.append(el('span', { style: `font-size:${Math.round(size * 0.4)}px`, text: '♪' }));
      }
    }));
  } else {
    box.append(el('span', { style: `font-size:${Math.round(size * 0.4)}px`, text: '♪' }));
  }
  return box;
}

function statusBadge(value) {
  return el('span', { class: `status-badge ${value}`, text: stateLabel(value) });
}

function libraryBadge() {
  return el('span', { class: 'library-badge', title: 'Already in your Navidrome library', text: 'In Library' });
}

function normalizeLibraryText(value) {
  return String(value ?? '')
    .toLowerCase()
    .replace(/\s*[\(\[][^)\]]*[\)\]]\s*/g, ' ')
    .replace(/\s*-\s*(single|ep)\s*$/i, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function libraryKey(artist, title) {
  const a = normalizeLibraryText(artist);
  const t = normalizeLibraryText(title);
  return a && t ? `${a}|${t}` : '';
}

function itemInLibrary(item) {
  const index = state.libraryIndex;
  if (!index || !item) return false;
  const key = libraryKey(item.artistName, item.title);
  if (!key) return false;
  if (item.type === 'song') return index.songKeys?.has(key) || false;
  if (item.type === 'album') {
    return index.albumKeys?.has(key) || (item.isSingle && index.songKeys?.has(key)) || false;
  }
  return false;
}

function discoveryVisible() {
  return state.auth?.type === 'user' && Boolean(state.discoverySettings?.configured && state.discoverySettings?.syncEnabled);
}

function applyDiscoveryVisibility() {
  const visible = discoveryVisible();
  els.discoverBtn.hidden = !visible;
  const mobileBtn = els.bottomTabs.querySelector('.mobile-tab[data-tab="discover"]');
  if (mobileBtn) mobileBtn.hidden = !visible;
  els.bottomTabs.classList.toggle('with-discover', visible);
  if (!visible && state.activeModal === 'discover-modal') closeModal('discover-modal');
}

function resetDiscoveryState() {
  state.discoverySettings = null;
  state.discoverySettingsLoaded = false;
  state.discoveryRecommendations = null;
  state.discoveryRecommendationsError = '';
  state.discoveryReleases = null;
  state.discoveryReleasesError = '';
  state.discoveryStats = null;
  state.discoveryStatsError = '';
  state.discoveryStatsRange = '30d';
  state.discoveryTab = 'for-you';
  state.discoverySelected = new Set();
  state.libraryIndex = null;
  applyDiscoveryVisibility();
}

/* ------------------------------------------------------------------ */
/* Theme + account                                                     */
/* ------------------------------------------------------------------ */

function applyStoredTheme() {
  const accent = localStorage.getItem(ACCENT_KEY) || 'musicRed';
  const theme = localStorage.getItem(THEME_KEY) || 'system';
  document.documentElement.dataset.accent = accent;
  document.documentElement.dataset.theme = theme;
}

function setAccent(value) {
  localStorage.setItem(ACCENT_KEY, value);
  document.documentElement.dataset.accent = value;
}

function setTheme(value) {
  localStorage.setItem(THEME_KEY, value);
  document.documentElement.dataset.theme = value;
}

function isAdmin() {
  return state.auth?.type === 'admin' || state.auth?.user?.role === 'admin';
}

function currentUser() {
  return state.auth?.user || null;
}

function currentUserName() {
  const user = currentUser();
  return user?.displayName || user?.username || (isAdmin() ? 'Admin' : 'Account');
}

function currentUserSub() {
  const user = currentUser();
  if (!user) return 'Server admin token';
  const username = user.username ? `@${user.username}` : '';
  const dest = user.defaultDestinationId
    ? `Library: ${destLabel(user.defaultDestinationId)}`
    : 'No library assigned';
  return [username, dest].filter(Boolean).join(' · ');
}

function destLabel(id) {
  return String(id || '').replace(/\b\w/g, (c) => c.toUpperCase());
}

function renderTopbarAccount() {
  const name = currentUserName();
  els.topbarUsername.textContent = name;
  els.topbarAvatarInitials.textContent = initials(name);
  if (state.avatarUrl) {
    els.topbarAvatarImg.src = state.avatarUrl;
    els.topbarAvatarImg.hidden = false;
    els.topbarAvatarInitials.hidden = true;
  } else {
    els.topbarAvatarImg.hidden = true;
    els.topbarAvatarImg.removeAttribute('src');
    els.topbarAvatarInitials.hidden = false;
  }
}

async function loadAvatar() {
  const user = currentUser();
  if (state.avatarUrl) {
    URL.revokeObjectURL(state.avatarUrl);
    state.avatarUrl = '';
  }
  if (!user?.avatarUpdatedAt) {
    renderTopbarAccount();
    return;
  }
  try {
    const res = await fetch('auth/avatar', { headers: { Authorization: `Bearer ${state.token}` } });
    if (!res.ok) throw new Error('avatar');
    const blob = await res.blob();
    state.avatarUrl = URL.createObjectURL(blob);
  } catch {}
  renderTopbarAccount();
  if (state.activeModal === 'settings') renderSettings();
}

/* ------------------------------------------------------------------ */
/* Auth / connect                                                      */
/* ------------------------------------------------------------------ */

function setConnectError(message = '') {
  els.connectError.hidden = !message;
  els.connectError.textContent = message;
}

function showConnect(message = '') {
  els.overlay.hidden = false;
  els.app.hidden = true;
  els.topbar.hidden = true;
  els.bottomTabs.hidden = true;
  setConnectError(message);
  setAuthMode(state.authMode || 'login');
  setTimeout(() => {
    const target = state.authMode === 'token' ? els.tokenInput : els.loginUsername;
    target?.focus();
  }, 60);
}

function showApp() {
  els.overlay.hidden = true;
  els.app.hidden = false;
  els.topbar.hidden = false;
  els.bottomTabs.hidden = false;
  handleLayoutChange();
}

function setAuthMode(mode) {
  state.authMode = mode;
  const isToken = mode === 'token';
  els.loginForm.hidden = isToken;
  els.tokenForm.hidden = !isToken;
  els.authModeToggle.textContent = isToken
    ? 'Use username & password instead'
    : 'Use admin bearer token instead';
  els.authServerStatus.textContent = isToken
    ? 'Connect with your server token'
    : 'Sign in to access your music library & downloads';
  setConnectError('');
}

function clearSessionLocal() {
  state.token = '';
  state.auth = null;
  resetDiscoveryState();
  localStorage.removeItem(TOKEN_KEY);
  stopPolling();
  if (state.avatarUrl) {
    URL.revokeObjectURL(state.avatarUrl);
    state.avatarUrl = '';
  }
}

async function loadSession() {
  const data = await api('auth/me');
  state.auth = {
    type: data.authType,
    user: data.user || null
  };
}

async function enterApp() {
  state.entered = true;
  showApp();
  renderTopbarAccount();
  await loadAvatar();
  await loadDestinations();
  await loadDiscoverySettings();
  if (discoveryVisible()) loadLibraryIndex();
  await refreshJobs();
  checkHealth();
  startTimers();
}

async function connectWithToken(token) {
  resetDiscoveryState();
  state.token = token.trim();
  await loadSession();
  localStorage.setItem(TOKEN_KEY, state.token);
  await enterApp();
}

async function loginWithPassword(username, password) {
  const data = await api('auth/login', {
    method: 'POST',
    body: JSON.stringify({ username, password })
  });
  resetDiscoveryState();
  state.token = data.token;
  state.auth = { type: 'user', user: data.user };
  localStorage.setItem(TOKEN_KEY, state.token);
  await enterApp();
}

async function logout() {
  try {
    if (state.auth?.type === 'user') await api('auth/logout', { method: 'POST' });
  } catch {}
  clearSessionLocal();
  state.entered = false;
  closeAllModals();
  showConnect();
}

function startTimers() {
  stopPolling();
  state.jobsTimer = setInterval(() => {
    if (!document.hidden) refreshJobs();
  }, 2500);
  state.destTimer = setInterval(() => {
    if (!document.hidden && state.entered) loadDestinations();
  }, 15000);
  state.healthTimer = setInterval(() => {
    if (!document.hidden && state.entered) checkHealth();
  }, 30000);
}

function stopPolling() {
  if (state.jobsTimer) clearInterval(state.jobsTimer);
  if (state.destTimer) clearInterval(state.destTimer);
  if (state.healthTimer) clearInterval(state.healthTimer);
  state.jobsTimer = null;
  state.destTimer = null;
  state.healthTimer = null;
}

els.loginForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const username = els.loginUsername.value.trim();
  const password = els.loginPassword.value;
  if (!username || !password) {
    setConnectError('Enter your username and password.');
    return;
  }
  els.loginSubmit.disabled = true;
  els.loginSubmit.textContent = 'Signing In…';
  try {
    await loginWithPassword(username, password);
    els.loginPassword.value = '';
    setConnectError('');
  } catch (err) {
    setConnectError(err.status === 401 ? 'Invalid username or password.' : err.message);
  } finally {
    els.loginSubmit.disabled = false;
    els.loginSubmit.textContent = 'Sign In';
  }
});

els.tokenForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const token = els.tokenInput.value.trim();
  if (!token) return;
  els.tokenSubmit.disabled = true;
  els.tokenSubmit.textContent = 'Connecting…';
  try {
    await connectWithToken(token);
    els.tokenInput.value = '';
    setConnectError('');
  } catch (err) {
    clearSessionLocal();
    setConnectError(err.status === 401 ? 'Invalid token.' : err.message);
  } finally {
    els.tokenSubmit.disabled = false;
    els.tokenSubmit.textContent = 'Connect with Token';
  }
});

els.loginPasswordToggle.addEventListener('click', () => {
  const show = els.loginPassword.type === 'password';
  els.loginPassword.type = show ? 'text' : 'password';
  els.loginPasswordToggle.textContent = show ? 'Hide' : 'Show';
});

els.tokenToggle.addEventListener('click', () => {
  const show = els.tokenInput.type === 'password';
  els.tokenInput.type = show ? 'text' : 'password';
  els.tokenToggle.textContent = show ? 'Hide' : 'Show';
});

els.authModeToggle.addEventListener('click', () => {
  setAuthMode(state.authMode === 'login' ? 'token' : 'login');
});

els.accountBtn.addEventListener('click', openSettings);

/* ------------------------------------------------------------------ */
/* Health                                                              */
/* ------------------------------------------------------------------ */

function setHealthPill(status) {
  const pill = els.healthPill;
  pill.classList.remove('ok', 'bad');
  const label = pill.querySelector('.status-label');
  if (!label) return;
  if (status === 'ok') {
    pill.classList.add('ok');
    label.textContent = 'Online';
  } else if (status === 'bad') {
    pill.classList.add('bad');
    label.textContent = 'Degraded';
  } else {
    label.textContent = 'Offline';
  }
}

async function checkHealth() {
  try {
    const data = await fetch('health').then((r) => {
      if (!r.ok) throw new Error('health');
      return r.json();
    });
    state.health = data;
    const services = data.services || {};
    const ok = services.amdl?.available && services.wrapperLite?.healthy;
    setHealthPill(ok ? 'ok' : 'bad');
  } catch {
    state.health = null;
    setHealthPill('bad');
  }
  if (state.healthOpen) renderHealth();
}

function renderHealth() {
  const body = els.healthPopoverBody;
  body.replaceChildren();
  const data = state.health;
  if (!data) {
    body.append(el('p', { class: 'empty-sub', text: 'Health information is unavailable.' }));
    return;
  }
  const services = data.services || {};
  const rows = [
    ['Version', data.version || '—'],
    ['Status', data.status || '—'],
    ['AMDL', services.amdl?.available ? 'Available' : 'Missing'],
    ['AMDL path', services.amdl?.path || '—'],
    ['Wrapper', services.wrapperLite?.healthy ? 'Healthy' : 'Unreachable'],
    ['Wrapper endpoint', services.wrapperLite?.endpoint || '—'],
    ['Regions', (services.wrapperLite?.regions || []).join(', ') || '—'],
    ['Checked', relativeTime(data.timestamp) || 'just now']
  ];
  const card = el('div', { class: 'inset-card' });
  for (const [label, value] of rows) {
    card.append(el('div', { class: 'kv-row' },
      el('span', { class: 'kv-label', text: label }),
      el('span', { class: 'kv-val', text: String(value) })
    ));
  }
  body.append(card);
}

els.healthPill.addEventListener('click', () => {
  state.healthOpen = true;
  openModal('health-popover');
  renderHealth();
  checkHealth();
});

els.healthPopoverClose.addEventListener('click', () => {
  state.healthOpen = false;
  closeModal('health-popover');
});

els.healthRefreshBtn.addEventListener('click', async () => {
  els.healthRefreshBtn.disabled = true;
  await checkHealth();
  setTimeout(() => { els.healthRefreshBtn.disabled = false; }, 400);
});

/* ------------------------------------------------------------------ */
/* Destinations                                                        */
/* ------------------------------------------------------------------ */

async function loadDestinations() {
  if (!state.token) return;
  try {
    const data = await api('destinations');
    applyDestinations(data);
  } catch (err) {
    if (err.status === 401) handleExpired();
  }
}

function applyDestinations(data) {
  state.destinations = data?.destinations || [];
  state.defaultDestination = data?.defaultId || state.destinations[0]?.id || '';
  const canSelect = Boolean(data?.canSelectDestination);

  els.destinationControlWrap.hidden = !canSelect || state.destinations.length === 0;
  els.headerDestWrap.hidden = canSelect || state.destinations.length === 0;
  els.searchCustomNameToggle.hidden = canSelect;

  if (!canSelect) {
    const assigned = state.destinations[0]?.id || state.defaultDestination;
    els.readonlyDestPill.textContent = assigned
      ? `Library: ${destLabel(assigned)}`
      : 'No library assigned';
  }

  const segment = els.destinationSegment;
  segment.replaceChildren();
  if (canSelect) {
    for (const dest of state.destinations) {
      const btn = el('button', {
        class: 'dest-chip',
        type: 'button',
        text: destLabel(dest.id),
        dataset: { id: dest.id },
        onclick: () => {
          state.destinationId = dest.id;
          localStorage.setItem(DEST_KEY, dest.id);
          for (const child of segment.children) {
            child.classList.toggle('active', child === btn);
          }
          toast(`Destination: ${destLabel(dest.id)}`, 'ok');
        }
      });
      segment.append(btn);
    }
  }

  const chosen = state.destinations.some((d) => d.id === state.destinationId)
    ? state.destinationId
    : state.defaultDestination;
  state.destinationId = chosen || '';
  if (chosen) localStorage.setItem(DEST_KEY, chosen);
  for (const child of segment.children) {
    child.classList.toggle('active', child.dataset.id === chosen);
  }
}

function currentDestination() {
  const active = els.destinationSegment.querySelector('.dest-chip.active');
  return active?.dataset.id || state.destinationId || state.defaultDestination || '';
}

function toggleCustomName(force) {
  const expanded = typeof force === 'boolean'
    ? force
    : els.customNameWrap.hidden;
  els.customNameWrap.hidden = !expanded;
  els.customNameToggle.setAttribute('aria-expanded', String(expanded));
  els.customNameToggle.textContent = expanded ? '− Custom folder name' : '+ Custom folder name';
  els.searchCustomNameToggle.textContent = expanded ? '− Custom folder name' : '+ Custom folder name';
  if (expanded) els.nameInput.focus();
}

els.customNameToggle.addEventListener('click', () => toggleCustomName());
els.searchCustomNameToggle.addEventListener('click', () => toggleCustomName());

/* ------------------------------------------------------------------ */
/* Link preview + search                                               */
/* ------------------------------------------------------------------ */

function hideLinkPreview() {
  state.previewItem = null;
  els.linkPreview.hidden = true;
  els.linkPreview.replaceChildren();
}

function scheduleLinkPreview(url) {
  clearTimeout(state.previewTimer);
  state.previewTimer = setTimeout(() => showLinkPreview(url), 360);
}

function slugInfo(url) {
  try {
    const parts = new URL(url).pathname.split('/').filter(Boolean);
    const kind = parts.find((p) => ['album', 'song', 'playlist', 'artist', 'station'].includes(p));
    const slug = kind ? parts[parts.indexOf(kind) + 1] : '';
    const title = slug && !/^(pl\.|\d+$)/.test(slug)
      ? decodeURIComponent(slug).replace(/-/g, ' ')
      : 'Apple Music link';
    return { title, meta: kind ? stateLabel(kind) : 'Catalog item' };
  } catch {
    return { title: 'Apple Music link', meta: 'Catalog item' };
  }
}

async function showLinkPreview(url) {
  const seq = ++state.previewSeq;
  els.linkPreview.hidden = false;
  els.linkPreview.replaceChildren(
    el('div', { class: 'link-preview-card' },
      el('div', { class: 'artwork-box', style: 'width:56px;height:56px;' }, el('span', { text: '♪' })),
      el('div', { class: 'media-row-info' },
        el('div', { class: 'media-title', text: 'Resolving Apple Music link…' }),
        el('div', { class: 'media-sub', text: 'Fetching title, artist, and artwork' })
      ),
      el('span', { class: 'spinner' })
    )
  );

  let item = null;
  try {
    const data = await api(`catalog/resolve?url=${encodeURIComponent(url)}`);
    if (seq !== state.previewSeq) return;
    item = data?.item || null;
  } catch {
    if (seq !== state.previewSeq) return;
  }

  if (!item) {
    const info = slugInfo(url);
    state.previewItem = { url, name: info.title !== 'Apple Music link' ? info.title : '' };
    els.linkPreview.replaceChildren(
      el('div', { class: 'link-preview-card' },
        el('div', { class: 'artwork-box', style: 'width:56px;height:56px;' }, el('span', { text: '♪' })),
        el('div', { class: 'media-row-info' },
          el('div', { class: 'media-title', text: info.title }),
          el('div', { class: 'media-sub', text: info.meta })
        ),
        el('button', {
          class: 'primary-btn',
          type: 'button',
          text: 'Add to Queue',
          onclick: () => submitFromInput()
        })
      )
    );
    return;
  }

  state.previewItem = { url, name: `${item.artistName} — ${item.title}` };
  const metaParts = [];
  if (item.artistName) metaParts.push(item.artistName);
  if (item.type) metaParts.push(stateLabel(item.type));
  if (item.releaseDate) metaParts.push(item.releaseDate.slice(0, 4));
  if (item.trackCount) metaParts.push(`${item.trackCount} track${item.trackCount === 1 ? '' : 's'}`);
  if (item.genre) metaParts.push(item.genre);

  els.linkPreview.replaceChildren(
    el('div', { class: 'link-preview-card' },
      artworkBox(item, 56, item.type === 'artist'),
      el('div', { class: 'media-row-info' },
        el('div', { class: 'media-title', text: item.title }),
        el('div', { class: 'media-sub', text: metaParts.join(' · ') })
      ),
      el('button', {
        class: 'primary-btn',
        type: 'button',
        text: 'Add to Queue',
        onclick: () => submitJob(item.appleMusicUrl || url, `${item.artistName} — ${item.title}`, {
          artistName: item.artistName,
          artworkUrl: item.artworkUrl
        })
      })
    )
  );
}

function submitFromInput() {
  const url = els.urlInput.value.trim();
  if (!url) return;
  const name = els.nameInput.value.trim() ||
    (state.previewItem?.url === url ? state.previewItem.name : '');
  submitJob(url, name);
}

function runSearchLive(term) {
  clearTimeout(state.searchTimer);
  if (state.searchAbort) state.searchAbort.abort();
  if (term.trim().length < 2) {
    showSearchPlaceholder();
    els.searchMetaBar.hidden = true;
    return;
  }
  els.searchMetaBar.hidden = false;
  els.searchHint.textContent = 'Searching…';
  els.searchPlaceholder.hidden = true;
  els.results.replaceChildren(
    el('div', { class: 'empty-card compact' },
      el('span', { class: 'spinner' }),
      el('p', { class: 'empty-sub', text: 'Searching Apple Music…' })
    )
  );
  state.searchTimer = setTimeout(() => runSearchNow(term.trim()), 320);
}

async function runSearchNow(term) {
  if (state.searchAbort) state.searchAbort.abort();
  const controller = new AbortController();
  state.searchAbort = controller;

  els.searchMetaBar.hidden = false;
  els.searchHint.textContent = 'Searching catalog…';
  els.searchPlaceholder.hidden = true;
  els.results.replaceChildren(
    el('div', { class: 'empty-card compact' },
      el('span', { class: 'spinner' }),
      el('p', { class: 'empty-sub', text: 'Searching Apple Music…' })
    )
  );

  try {
    const data = await api(
      `catalog/search?term=${encodeURIComponent(term)}&types=albums,songs,playlists,artists&limit=25`,
      { signal: controller.signal }
    );
    if (controller.signal.aborted) return;
    state.searchResults = {
      albums: data.results?.albums || [],
      songs: data.results?.songs || [],
      playlists: data.results?.playlists || [],
      artists: data.results?.artists || []
    };
    updateSearchCounts();
    renderSearchResults();
  } catch (err) {
    if (err.name === 'AbortError') return;
    showSearchPlaceholder();
    els.searchMetaBar.hidden = true;
    toast(err.message || 'Catalog search failed', 'err');
  } finally {
    if (state.searchAbort === controller) state.searchAbort = null;
  }
}

function updateSearchCounts() {
  const r = state.searchResults;
  const counts = {
    all: r.albums.length + r.songs.length + r.playlists.length + r.artists.length,
    albums: r.albums.length,
    songs: r.songs.length,
    playlists: r.playlists.length,
    artists: r.artists.length
  };
  els.countAll.textContent = String(counts.all);
  els.countAlbums.textContent = String(counts.albums);
  els.countSongs.textContent = String(counts.songs);
  els.countPlaylists.textContent = String(counts.playlists);
  els.countArtists.textContent = String(counts.artists);
  els.searchHint.textContent = counts.all ? `${counts.all} result${counts.all === 1 ? '' : 's'}` : 'No matches found';
}

function showSearchPlaceholder() {
  els.results.replaceChildren(els.searchPlaceholder);
  els.searchPlaceholder.hidden = false;
}

function renderSearchResults() {
  const r = state.searchResults;
  let items;
  if (state.searchCategory === 'albums') items = r.albums;
  else if (state.searchCategory === 'songs') items = r.songs;
  else if (state.searchCategory === 'playlists') items = r.playlists;
  else if (state.searchCategory === 'artists') items = r.artists;
  else items = [...r.albums, ...r.songs, ...r.playlists, ...r.artists];

  if (!items.length) {
    els.results.replaceChildren(
      el('div', { class: 'empty-card compact' },
        el('p', { class: 'empty-title', text: 'No items in this category' }),
        el('p', { class: 'empty-sub', text: 'Try selecting a different filter above.' })
      )
    );
    return;
  }
  els.results.replaceChildren(...items.map(renderSearchItem));
}

function renderSearchItem(item) {
  const queued = state.queuedUrls.has(item.appleMusicUrl);
  const meta = [];
  if (item.type === 'album') {
    if (item.releaseDate) meta.push(item.releaseDate.slice(0, 4));
    if (item.trackCount) meta.push(`${item.trackCount} tracks`);
    if (item.genre) meta.push(item.genre);
  } else if (item.type === 'song') {
    if (item.albumName) meta.push(item.albumName);
    if (item.durationInMillis) meta.push(fmtDuration(item.durationInMillis));
  } else if (item.type === 'playlist') {
    if (item.trackCount) meta.push(`${item.trackCount} tracks`);
    if (item.genre) meta.push(item.genre);
  } else if (item.type === 'artist') {
    if (item.genre) meta.push(item.genre);
  }

  const actions = el('div', { class: 'media-row-actions' });
  if (item.previewUrl) actions.append(previewButton(item));
  actions.append(downloadButton(item, queued));

  return el('article', {
    class: 'media-row clickable',
    dataset: { url: item.appleMusicUrl || '' },
    onclick: (event) => {
      if (event.target.closest('button')) return;
      openDetail(item);
    }
  },
    artworkBox(item, 46, item.type === 'artist'),
    el('div', { class: 'media-row-info' },
      el('div', { class: 'media-title-row' },
        el('span', { class: 'media-title', text: item.title || 'Untitled', title: item.title || '' }),
        item.isExplicit ? el('span', { class: 'explicit-badge', text: 'E' }) : null,
        itemInLibrary(item) ? libraryBadge() : null
      ),
      el('div', { class: 'media-sub', text: [item.artistName, stateLabel(item.type)].filter(Boolean).join(' · ') }),
      meta.length ? el('div', { class: 'media-meta', text: meta.join(' · ') }) : null
    ),
    actions
  );
}

function downloadButton(item, queued) {
  const btn = el('button', {
    class: `row-dl-btn${queued ? ' done' : ''}`,
    type: 'button',
    title: queued ? 'Already in queue' : `Download ${item.type}`,
    dataset: { url: item.appleMusicUrl || '' },
    disabled: queued,
    html: queued ? ICONS.check : ICONS.download,
    onclick: async (event) => {
      event.stopPropagation();
      const button = event.currentTarget;
      button.disabled = true;
      button.classList.add('busy');
      const ok = await submitJob(item.appleMusicUrl, `${item.artistName} — ${item.title}`, {
        artistName: item.artistName,
        artworkUrl: item.artworkUrl,
        keep: true
      });
      if (!ok && !state.queuedUrls.has(item.appleMusicUrl)) {
        button.disabled = false;
        button.classList.remove('busy');
        button.innerHTML = ICONS.download;
      }
    }
  });
  return btn;
}

function updateResultButtons() {
  for (const btn of document.querySelectorAll('[data-url]')) {
    if (!btn.classList.contains('row-dl-btn')) continue;
    const queued = state.queuedUrls.has(btn.dataset.url);
    btn.disabled = queued;
    btn.classList.toggle('done', queued);
    btn.classList.toggle('busy', false);
    btn.innerHTML = queued ? ICONS.check : ICONS.download;
  }
}

els.urlInput.addEventListener('input', () => {
  const value = els.urlInput.value.trim();
  els.urlClear.hidden = !value;
  if (isAppleMusicUrl(value)) {
    clearTimeout(state.searchTimer);
    if (state.searchAbort) state.searchAbort.abort();
    clearResults();
    els.searchMetaBar.hidden = true;
    scheduleLinkPreview(value);
    return;
  }
  state.previewSeq += 1;
  hideLinkPreview();
  runSearchLive(value);
});

function clearResults() {
  els.results.replaceChildren(els.searchPlaceholder);
  els.searchPlaceholder.hidden = false;
}

els.urlClear.addEventListener('click', () => {
  els.urlInput.value = '';
  els.urlClear.hidden = true;
  state.previewSeq += 1;
  hideLinkPreview();
  clearTimeout(state.searchTimer);
  if (state.searchAbort) state.searchAbort.abort();
  clearResults();
  els.searchMetaBar.hidden = true;
  els.urlInput.focus();
});

els.urlSubmit.addEventListener('click', () => {
  const value = els.urlInput.value.trim();
  if (!value) return;
  if (isAppleMusicUrl(value)) submitFromInput();
  else if (value.length >= 2) runSearchNow(value);
});

els.urlInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') {
    event.preventDefault();
    els.urlSubmit.click();
  }
});

els.searchCategoryTabs.addEventListener('click', (event) => {
  const btn = event.target.closest('.seg-btn');
  if (!btn) return;
  state.searchCategory = btn.dataset.type;
  for (const node of els.searchCategoryTabs.querySelectorAll('.seg-btn')) {
    const active = node === btn;
    node.classList.toggle('active', active);
    node.setAttribute('aria-selected', String(active));
  }
  renderSearchResults();
});

async function submitJob(url, name = '', opts = {}) {
  if (!url || state.adding) return false;
  const cleanUrl = String(url).trim();
  if (!cleanUrl) return false;
  state.adding = true;
  els.urlSubmit.disabled = true;
  try {
    const job = await api('jobs', {
      method: 'POST',
      body: JSON.stringify({
        url: cleanUrl,
        name: name?.trim() || undefined,
        artistName: opts.artistName || undefined,
        artworkUrl: opts.artworkUrl || undefined,
        destinationId: currentDestination() || undefined
      })
    });
    state.queuedUrls.add(cleanUrl);
    updateResultButtons();
    if (!opts.quiet) toast(`Queued “${job.name || name || 'item'}”`, 'ok');
    if (!opts.keep) {
      els.urlInput.value = '';
      els.urlClear.hidden = true;
      els.nameInput.value = '';
      toggleCustomName(false);
      state.previewSeq += 1;
      hideLinkPreview();
    }
    if (!opts.skipRefresh) await refreshJobs();
    return true;
  } catch (err) {
    if (err.code === 'JOB_ALREADY_ACTIVE') {
      state.queuedUrls.add(cleanUrl);
      updateResultButtons();
      toast('That item is already in the queue', 'info');
    } else {
      toast(err.message, 'err');
    }
    return false;
  } finally {
    state.adding = false;
    els.urlSubmit.disabled = false;
  }
}

/* ------------------------------------------------------------------ */
/* 30-second preview player                                            */
/* ------------------------------------------------------------------ */

function previewButton(item) {
  const btn = el('button', {
    class: 'preview-btn',
    type: 'button',
    title: 'Play 30-second preview',
    dataset: {
      previewId: item.id || '',
      previewUrl: item.previewUrl || '',
      previewTitle: item.title || '',
      previewArtist: item.artistName || '',
      previewArt: item.artworkUrl || ''
    },
    html: `
      <svg class="preview-ring" viewBox="0 0 36 36" aria-hidden="true">
        <circle class="preview-ring-track" cx="18" cy="18" r="15.5"></circle>
        <circle class="preview-ring-fill" cx="18" cy="18" r="15.5" stroke-dasharray="97.4" stroke-dashoffset="97.4"></circle>
      </svg>
      <span class="preview-icon">${ICONS.play}</span>`,
    onclick: (event) => {
      event.stopPropagation();
      togglePreview(item, event.currentTarget);
    }
  });
  if (isPreviewing(item)) btn.classList.add('active');
  return btn;
}

function isPreviewing(item) {
  return Boolean(state.preview.item && state.preview.audio && item && state.preview.item.id === item.id);
}

async function togglePreview(item, btn) {
  if (!item?.previewUrl) {
    toast('No preview is available for this item', 'info');
    return;
  }
  if (isPreviewing(item)) {
    if (state.preview.audio.paused) {
      try { await state.preview.audio.play(); } catch { toast('Preview could not play', 'err'); }
    } else {
      state.preview.audio.pause();
    }
    updatePreviewUI();
    return;
  }
  stopPreview();
  const artworkUrl = item.artworkUrl || btn?.dataset?.previewArt || '';
  if (artworkUrl && !item.artworkUrl) item = { ...item, artworkUrl };
  const audio = new Audio(item.previewUrl);
  const onError = () => {
    toast('Preview could not load', 'err');
    stopPreview();
  };
  state.preview = { audio, item, btn, onError };
  audio.addEventListener('timeupdate', updatePreviewProgress);
  audio.addEventListener('ended', stopPreview);
  audio.addEventListener('error', onError);
  fillMiniPlayer(item);
  els.miniPlayerWrap.hidden = false;
  try {
    await audio.play();
  } catch {
    toast('Preview could not play', 'err');
    stopPreview();
    return;
  }
  updatePreviewUI();
}

function fillMiniPlayer(item) {
  els.miniArt.replaceChildren(artworkBox(item, 40, item.type === 'artist'));
  els.miniTitle.textContent = item.title || 'Preview';
  els.miniArtist.textContent = item.artistName || '';
  els.miniTime.textContent = 'Preview 0:00 / 0:30';
  els.miniProgress.style.width = '0%';
}

function updatePreviewProgress() {
  const { audio, btn } = state.preview;
  if (!audio) return;
  const duration = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 30;
  const pct = Math.min(1, Math.max(0, audio.currentTime / duration));
  els.miniProgress.style.width = `${(pct * 100).toFixed(2)}%`;
  els.miniTime.textContent = `Preview ${fmtDuration(audio.currentTime * 1000)} / ${fmtDuration(duration * 1000)}`;
  const ring = btn?.querySelector('.preview-ring-fill');
  if (ring) ring.style.strokeDashoffset = String(97.4 * (1 - pct));
}

function updatePreviewUI() {
  const playing = Boolean(state.preview.audio && !state.preview.audio.paused);
  const id = state.preview.item?.id;
  for (const btn of document.querySelectorAll('.preview-btn')) {
    const active = btn.dataset.previewId === id;
    btn.classList.toggle('active', active);
    const icon = btn.querySelector('.preview-icon');
    if (icon) icon.innerHTML = active && playing ? ICONS.pause : ICONS.play;
    const ring = btn.querySelector('.preview-ring-fill');
    if (ring && (!active || !playing)) ring.style.strokeDashoffset = '97.4';
  }
  els.miniToggle.innerHTML = playing ? ICONS.pause : ICONS.play;
}

function stopPreview() {
  const { audio, onError } = state.preview;
  if (audio) {
    // Detach first: clearing src emits an `error` event, which would falsely
    // toast "Preview could not load" when the user closes the preview.
    if (onError) audio.removeEventListener('error', onError);
    audio.removeEventListener('timeupdate', updatePreviewProgress);
    audio.removeEventListener('ended', stopPreview);
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
  }
  state.preview = { audio: null, item: null, btn: null, onError: null };
  els.miniPlayerWrap.hidden = true;
  els.miniProgress.style.width = '0%';
  updatePreviewUI();
}

els.miniToggle.addEventListener('click', async () => {
  const { audio } = state.preview;
  if (!audio) return;
  if (audio.paused) {
    try { await audio.play(); } catch {}
  } else {
    audio.pause();
  }
  updatePreviewUI();
});

els.miniStop.addEventListener('click', stopPreview);

/* ------------------------------------------------------------------ */
/* Detail modal                                                        */
/* ------------------------------------------------------------------ */

async function openDetail(item) {
  state.detailItem = item;
  els.detailModalTitle.textContent = stateLabel(item.type || 'Details');
  openModal('detail-modal');
  els.detailModalBody.replaceChildren(
    el('div', { class: 'empty-card compact' },
      el('span', { class: 'spinner' }),
      el('p', { class: 'empty-sub', text: 'Loading details…' })
    )
  );

  try {
    let full = item;
    if (item.type === 'album' && item.id) {
      const data = await api(`catalog/albums/${encodeURIComponent(item.id)}`);
      full = data.item;
    } else if (item.type === 'playlist' && item.id) {
      const data = await api(`catalog/playlists/${encodeURIComponent(item.id)}`);
      full = data.item;
    } else if (item.type === 'artist' && item.id) {
      const data = await api(`catalog/artists/${encodeURIComponent(item.id)}`);
      full = data.artist || item;
      full._albums = data.albums || [];
    }
    state.detailItem = full;
    renderDetail(full);
  } catch (err) {
    els.detailModalBody.replaceChildren(
      el('div', { class: 'empty-card compact' },
        el('p', { class: 'empty-title', text: 'Could not load details' }),
        el('p', { class: 'empty-sub', text: err.message })
      )
    );
  }
}

function renderDetail(item) {
  const body = els.detailModalBody;
  body.replaceChildren();

  const meta = [];
  if (item.type === 'artist') {
    if (item.genre) meta.push(item.genre);
    if (item._albums?.length) meta.push(`${item._albums.length} albums`);
  } else {
    if (item.releaseDate) meta.push(item.releaseDate.slice(0, 4));
    if (item.trackCount) meta.push(`${item.trackCount} track${item.trackCount === 1 ? '' : 's'}`);
    if (item.genre) meta.push(item.genre);
  }

  const hero = el('div', { class: 'detail-hero' },
    artworkBox(item, 112, item.type === 'artist'),
    el('div', { class: 'detail-hero-meta' },
      el('div', { class: 'detail-type-label', text: stateLabel(item.type || 'item') }),
      el('div', { class: 'detail-title', text: item.title || 'Untitled' }),
      el('div', { class: 'detail-artist', text: item.artistName || '' }),
      meta.length ? el('div', { class: 'detail-sub', text: meta.join(' · ') }) : null,
      itemInLibrary(item) ? libraryBadge() : null,
      el('div', { class: 'detail-actions-stack', style: 'margin-top:10px;' },
        el('div', { class: 'detail-action-row' },
          item.previewUrl ? previewButton(item) : null,
          el('button', {
            class: 'primary-btn',
            type: 'button',
            html: `${ICONS.download}<span>Download ${item.type === 'artist' ? 'Artist' : stateLabel(item.type)}</span>`,
            onclick: () => submitJob(item.appleMusicUrl, `${item.artistName} — ${item.title}`, {
              artistName: item.artistName,
              artworkUrl: item.artworkUrl,
              keep: true
            })
          })
        )
      )
    )
  );
  body.append(hero);

  if (item.type === 'artist') {
    const albums = item._albums || [];
    body.append(el('div', { class: 'inset-section-title', text: 'Albums' }));
    if (!albums.length) {
      body.append(el('div', { class: 'empty-card compact' }, el('p', { class: 'empty-sub', text: 'No albums found.' })));
    } else {
      const card = el('div', { class: 'inset-card' });
      for (const album of albums) {
        const queued = state.queuedUrls.has(album.appleMusicUrl);
        card.append(el('div', {
          class: 'media-row clickable',
          onclick: (event) => {
            if (event.target.closest('button')) return;
            openDetail(album);
          }
        },
          artworkBox(album, 42),
          el('div', { class: 'media-row-info' },
            el('div', { class: 'media-title-row' },
              el('span', { class: 'media-title', text: album.title }),
              itemInLibrary(album) ? libraryBadge() : null
            ),
            el('div', { class: 'media-sub', text: [album.releaseDate?.slice(0, 4), album.trackCount ? `${album.trackCount} tracks` : ''].filter(Boolean).join(' · ') })
          ),
          el('div', { class: 'media-row-actions' }, downloadButton(album, queued))
        ));
      }
      body.append(card);
    }
    return;
  }

  const tracks = item.tracks || [];
  if (tracks.length) {
    body.append(el('div', { class: 'inset-section-title', text: 'Tracks' }));
    const card = el('div', { class: 'inset-card' });
    for (const track of tracks) {
      const queued = state.queuedUrls.has(track.appleMusicUrl);
      const actions = el('div', { class: 'media-row-actions' });
      if (track.previewUrl) actions.append(previewButton({
        ...track,
        type: 'song',
        artworkUrl: track.artworkUrl || item.artworkUrl
      }));
      actions.append(downloadButton({ ...track, type: 'song', artworkUrl: item.artworkUrl }, queued));
      card.append(el('div', { class: 'track-list-row' },
        el('span', { class: 'track-num', text: String(track.trackNumber || '') }),
        el('div', { class: 'media-row-info' },
          el('div', { class: 'media-title-row' },
            el('span', { class: 'media-title', text: track.title || 'Untitled' }),
            track.isExplicit ? el('span', { class: 'explicit-badge', text: 'E' }) : null,
            itemInLibrary({ ...track, type: 'song', artistName: track.artistName || item.artistName }) ? libraryBadge() : null
          ),
          el('div', { class: 'media-sub', text: [track.artistName, track.albumName, fmtDuration(track.durationInMillis)].filter(Boolean).join(' · ') })
        ),
        actions
      ));
    }
    body.append(card);
  } else {
    body.append(el('div', { class: 'empty-card compact' },
      el('p', { class: 'empty-sub', text: 'No track list available for this item.' })
    ));
  }
}

els.detailModalClose.addEventListener('click', () => closeModal('detail-modal'));

/* ------------------------------------------------------------------ */
/* Queue                                                               */
/* ------------------------------------------------------------------ */

async function refreshJobs() {
  if (!state.token || !state.entered) return;
  try {
    const data = await api('jobs?status=all&limit=100');
    const next = data.jobs || [];
    state.queuedUrls = new Set(next.filter(activeLike).map((j) => j.url).filter(Boolean));
    updateResultButtons();

    const sig = JSON.stringify(next.map((j) => [
      j.id, j.state, j.stage, j.progressPercent, j.progressHint, j.etaSeconds, j.speedText, j.updatedAt
    ]));
    const changed = sig !== state.jobsSig;
    state.jobsSig = sig;
    state.jobs = next;
    if (changed) {
      renderJobs();
      if (state.jobModalId) refreshJobModalIfChanged();
    }
  } catch (err) {
    if (err.status === 401) handleExpired();
  }
}

function handleExpired() {
  clearSessionLocal();
  state.entered = false;
  closeAllModals();
  showConnect('Session expired. Please sign in again.');
}

function renderJobs() {
  updateJobCounts();
  let jobs = state.jobs;
  if (state.filter === 'active') jobs = jobs.filter(activeLike);
  else if (state.filter === 'completed') jobs = jobs.filter((j) => j.state === 'completed');
  else if (state.filter === 'failed') jobs = jobs.filter((j) => j.state === 'failed' || j.state === 'cancelled');

  if (state.queueSearch.trim()) {
    const q = state.queueSearch.toLowerCase();
    jobs = jobs.filter((j) =>
      (j.name || '').toLowerCase().includes(q) ||
      (j.artistName || '').toLowerCase().includes(q) ||
      (j.url || '').toLowerCase().includes(q)
    );
  }

  if (!jobs.length) {
    const filtered = state.filter !== 'all' || state.queueSearch.trim();
    els.jobs.replaceChildren(
      el('div', { class: 'empty-card compact' },
        el('p', { class: 'empty-title', text: filtered ? 'No matching jobs' : 'No Jobs in Queue' }),
        el('p', { class: 'empty-sub', text: filtered ? 'Try clearing your filter or search query.' : 'Search Apple Music or paste a link to queue your first import.' })
      )
    );
    updateTabBadge();
    return;
  }
  els.jobs.replaceChildren(...jobs.map(renderJob));
  updateTabBadge();
}

function updateJobCounts() {
  const counts = { all: state.jobs.length, active: 0, completed: 0, failed: 0 };
  for (const job of state.jobs) {
    if (activeLike(job)) counts.active += 1;
    else if (job.state === 'completed') counts.completed += 1;
    else if (job.state === 'failed' || job.state === 'cancelled') counts.failed += 1;
  }
  for (const node of els.jobFilters.querySelectorAll('.seg-count[data-count]')) {
    node.textContent = String(counts[node.dataset.count] ?? 0);
  }
  els.queueSubtitle.textContent = `${counts.active} active · ${counts.completed} completed · ${counts.failed} failed`;
}

function updateTabBadge() {
  const active = state.jobs.filter(activeLike).length;
  els.tabBadge.hidden = active === 0;
  els.tabBadge.textContent = String(active);
}

function stageIndex(job) {
  if (job.state === 'completed') return 4;
  const map = {
    queued: 0,
    resolving: 1,
    downloading: 2,
    processing: 3,
    waiting_for_navidrome: 3,
    verifying: 3,
    done: 4
  };
  return map[job.stage] ?? (activeLike(job) ? 2 : 0);
}

function stageLadder(job) {
  const labels = ['Queued', 'Resolve', 'Download', 'Finalize', 'Done'];
  const idx = stageIndex(job);
  const bad = job.state === 'failed' || job.state === 'cancelled';
  const done = job.state === 'completed';
  const ladder = el('div', { class: 'stage-ladder' });
  labels.forEach((label, i) => {
    let cls = 'stage-step';
    if (done || i < idx) cls += ' done';
    else if (i === idx) cls += bad ? ' error' : ' current';
    ladder.append(el('div', { class: cls },
      el('div', { class: 'stage-bar' }),
      el('div', { class: 'stage-label', text: label })
    ));
  });
  return ladder;
}

function progressStrip(job) {
  const total = job.progressTotal || 0;
  const completed = job.progressCompleted || 0;
  let pct = job.progressPercent;
  if (pct == null && total > 0) pct = (completed / total) * 100;
  pct = Math.min(100, Math.max(0, Number(pct || 0)));
  const details = [
    job.speedText,
    job.etaSeconds ? `${Math.ceil(job.etaSeconds)}s left` : ''
  ].filter(Boolean).join(' · ');
  return el('div', { class: 'progress-strip' },
    el('div', { class: 'progress-bar-track' },
      el('div', { class: 'progress-bar-fill', style: `width:${pct}%` })
    ),
    el('div', { class: 'progress-meta-row' },
      el('span', { class: 'tabular', text: `${Math.round(pct)}%` }),
      el('span', { text: details || job.progressHint || 'Working…' })
    )
  );
}

function renderJob(job) {
  const active = activeLike(job);
  const counts = job.addedTracksCount ?? job.addedTracks?.length ?? 0;
  const meta = [
    job.artistName,
    job.destinationId ? destLabel(job.destinationId) : '',
    counts ? `${counts} track${counts === 1 ? '' : 's'}` : ''
  ].filter(Boolean);

  const card = el('article', {
    class: 'job-card',
    dataset: { id: job.id },
    onclick: (event) => {
      if (event.target.closest('button')) return;
      openJobModal(job.id);
    }
  },
    el('div', { class: 'job-card-top' },
      artworkBox(job, 48),
      el('div', { class: 'job-card-info' },
        el('div', { class: 'job-title', text: job.name || 'Import job', title: job.name || '' }),
        el('div', { class: 'job-subtitle', text: meta.join(' · ') || stateLabel(job.type) })
      ),
      el('div', { class: 'job-card-right' },
        statusBadge(job.state),
        el('span', { class: 'job-time', text: relativeTime(job.createdAt) })
      )
    ),
    active || job.state === 'failed' || job.state === 'cancelled' ? stageLadder(job) : null,
    active ? progressStrip(job) : null,
    job.progressHint && !active ? el('div', {
      class: `job-hint${job.state === 'failed' ? ' error' : ''}`,
      text: job.progressHint
    }) : null,
    el('div', { class: 'job-card-actions' }, ...jobActions(job))
  );
  return card;
}

function jobActions(job) {
  const actions = [];
  if (activeLike(job)) {
    actions.push(el('button', {
      class: 'micro-action-btn danger',
      type: 'button',
      text: 'Cancel',
      onclick: async (event) => {
        event.stopPropagation();
        event.currentTarget.disabled = true;
        try {
          await api(`jobs/${encodeURIComponent(job.id)}/cancel`, { method: 'POST' });
          toast('Job cancelled', 'info');
          await refreshJobs();
        } catch (err) {
          toast(err.message, 'err');
          event.currentTarget.disabled = false;
        }
      }
    }));
  } else {
    actions.push(el('button', {
      class: 'micro-action-btn accent',
      type: 'button',
      html: `${ICONS.retry}<span>Retry</span>`,
      onclick: async (event) => {
        event.stopPropagation();
        event.currentTarget.disabled = true;
        try {
          await api('jobs', {
            method: 'POST',
            body: JSON.stringify({
              url: job.url,
              name: job.name || undefined,
              artistName: job.artistName || undefined,
              artworkUrl: job.artworkUrl || undefined,
              destinationId: job.destinationId || undefined
            })
          });
          toast('Re-queued job', 'ok');
          await refreshJobs();
        } catch (err) {
          toast(err.message, 'err');
          event.currentTarget.disabled = false;
        }
      }
    }));
    actions.push(el('button', {
      class: 'micro-action-btn danger',
      type: 'button',
      text: 'Delete',
      onclick: async (event) => {
        event.stopPropagation();
        event.currentTarget.disabled = true;
        try {
          await api(`jobs/${encodeURIComponent(job.id)}`, { method: 'DELETE' });
          toast('Job removed', 'info');
          await refreshJobs();
        } catch (err) {
          toast(err.message, 'err');
          event.currentTarget.disabled = false;
        }
      }
    }));
  }
  return actions;
}

els.jobFilters.addEventListener('click', (event) => {
  const btn = event.target.closest('.seg-btn');
  if (!btn) return;
  state.filter = btn.dataset.filter;
  for (const node of els.jobFilters.querySelectorAll('.seg-btn')) {
    const active = node === btn;
    node.classList.toggle('active', active);
    node.setAttribute('aria-pressed', String(active));
  }
  renderJobs();
});

els.queueFilterInput.addEventListener('input', () => {
  state.queueSearch = els.queueFilterInput.value;
  els.queueFilterClear.hidden = !state.queueSearch;
  renderJobs();
});

els.queueFilterClear.addEventListener('click', () => {
  state.queueSearch = '';
  els.queueFilterInput.value = '';
  els.queueFilterClear.hidden = true;
  renderJobs();
  els.queueFilterInput.focus();
});

els.clearDoneBtn.addEventListener('click', async () => {
  if (!confirm('Clear all completed and cancelled jobs from the queue?')) return;
  els.clearDoneBtn.disabled = true;
  try {
    const data = await api('jobs/done', { method: 'DELETE' });
    toast(data.deleted ? `Cleared ${data.deleted} finished job${data.deleted === 1 ? '' : 's'}` : 'No finished jobs to clear', data.deleted ? 'ok' : 'info');
    await refreshJobs();
  } catch (err) {
    toast(err.message, 'err');
  } finally {
    els.clearDoneBtn.disabled = false;
  }
});

/* ------------------------------------------------------------------ */
/* Job modal                                                           */
/* ------------------------------------------------------------------ */

async function openJobModal(id, silent = false) {
  state.jobModalId = id;
  els.jobModalTitle.textContent = 'Job Details';
  if (!silent) openModal('job-modal');
  if (!silent) {
    els.jobModalBody.replaceChildren(
      el('div', { class: 'empty-card compact' },
        el('span', { class: 'spinner' }),
        el('p', { class: 'empty-sub', text: 'Loading job…' })
      )
    );
  }
  try {
    const job = await api(`jobs/${encodeURIComponent(id)}`);
    if (state.jobModalId !== id) return;
    state.jobModalSig = job.updatedAt || '';
    renderJobModal(job);
    loadJobLogs(job.id);
  } catch (err) {
    if (err.status === 404) {
      state.jobModalId = null;
      closeModal('job-modal');
      return;
    }
    if (!silent) {
      els.jobModalBody.replaceChildren(
        el('div', { class: 'empty-card compact' },
          el('p', { class: 'empty-title', text: 'Could not load job' }),
          el('p', { class: 'empty-sub', text: err.message })
        )
      );
    }
  }
}

function refreshJobModalIfChanged() {
  const job = state.jobs.find((j) => j.id === state.jobModalId);
  if (job && job.updatedAt !== state.jobModalSig) {
    openJobModal(job.id, true);
  }
}

function renderJobModal(job) {
  const body = els.jobModalBody;
  body.replaceChildren();
  const counts = job.addedTracksCount ?? job.addedTracks?.length ?? 0;

  body.append(el('div', { class: 'detail-hero' },
    artworkBox(job, 64),
    el('div', { class: 'detail-hero-meta' },
      el('div', { class: 'detail-type-label', text: stateLabel(job.type || 'job') }),
      el('div', { class: 'detail-title', text: job.name || 'Import job' }),
      el('div', { class: 'detail-artist', text: job.artistName || '' }),
      el('div', { class: 'detail-sub', text: [stateLabel(job.state), job.destinationId ? destLabel(job.destinationId) : '', relativeTime(job.createdAt)].filter(Boolean).join(' · ') })
    )
  ));

  if (activeLike(job) || job.state === 'failed' || job.state === 'cancelled') {
    body.append(stageLadder(job));
  }
  if (activeLike(job)) body.append(progressStrip(job));
  if (job.progressHint) {
    body.append(el('div', { class: `job-hint${job.state === 'failed' ? ' error' : ''}`, text: job.progressHint }));
  }

  body.append(el('div', { class: 'inset-section-title', text: 'Details' }));
  const details = el('div', { class: 'inset-card' });
  const rows = [
    ['State', stateLabel(job.state)],
    ['Destination', job.destinationId ? destLabel(job.destinationId) : '—'],
    ['Created', job.createdAt ? new Date(job.createdAt).toLocaleString() : '—'],
    ['Started', job.startedAt ? new Date(job.startedAt).toLocaleString() : '—'],
    ['Finished', job.finishedAt ? new Date(job.finishedAt).toLocaleString() : '—'],
    ['Tracks added', String(counts)],
    ['Tracks failed', String(job.failedTracks?.length ?? job.failedTracksCount ?? 0)],
    ['Navidrome', job.navidrome?.verified ? 'Verified' : (job.navidrome?.checkedAt ? 'Not verified' : 'Pending')],
    ['Exit code', job.exitCode == null ? '—' : String(job.exitCode)]
  ];
  if (job.speedText) rows.push(['Speed', job.speedText]);
  for (const [label, value] of rows) {
    details.append(el('div', { class: 'kv-row' },
      el('span', { class: 'kv-label', text: label }),
      el('span', { class: 'kv-val', text: value })
    ));
  }
  body.append(details);

  if (job.failedTracks?.length) {
    body.append(el('div', { class: 'inset-section-title', text: `Failed Tracks (${job.failedTracks.length})` }));
    const failCard = el('div', { class: 'inset-card' });
    for (const track of job.failedTracks) {
      failCard.append(el('div', { class: 'track-list-row' },
        el('span', { class: 'track-num', style: 'color:var(--red, #ff453a);', text: '✕' }),
        el('div', { class: 'media-row-info' },
          el('div', { class: 'media-title', text: track.title || 'Untitled' }),
          el('div', { class: 'media-sub', text: [track.artist, track.album, track.reason].filter(Boolean).join(' · ') })
        )
      ));
    }
    body.append(failCard);
  }

  if (job.addedTracks?.length) {
    body.append(el('div', { class: 'inset-section-title', text: `Added Tracks (${job.addedTracks.length})` }));
    const card = el('div', { class: 'inset-card' });
    for (const track of job.addedTracks) {
      card.append(el('div', { class: 'track-list-row' },
        el('span', { class: 'track-num', text: '♪' }),
        el('div', { class: 'media-row-info' },
          el('div', { class: 'media-title', text: track.title || 'Untitled' }),
          el('div', { class: 'media-sub', text: [track.artist, track.album].filter(Boolean).join(' · ') })
        )
      ));
    }
    body.append(card);
  }

  body.append(el('div', { class: 'inset-section-title', text: 'Logs' }),
    el('div', { class: 'job-card-actions', style: 'justify-content:flex-start;' },
      el('button', {
        class: 'micro-action-btn',
        type: 'button',
        text: 'Refresh logs',
        onclick: () => loadJobLogs(job.id)
      })
    ),
    el('div', { id: 'job-logs-container' },
      el('div', { class: 'empty-card compact' },
        el('span', { class: 'spinner sm' }),
        el('span', { class: 'empty-sub', text: 'Loading logs…' })
      )
    )
  );

  body.append(el('div', { class: 'job-card-actions', style: 'justify-content:flex-start;margin-top:4px;' },
    ...jobActions(job)
  ));
}

async function loadJobLogs(jobId) {
  const container = $('job-logs-container');
  if (!container) return;
  container.replaceChildren(el('div', { class: 'empty-card compact' },
    el('span', { class: 'spinner sm' }),
    el('span', { class: 'empty-sub', text: 'Loading logs…' })
  ));
  try {
    const data = await api(`logs?jobId=${encodeURIComponent(jobId)}&limit=250`);
    if (state.jobModalId !== jobId) return;
    const logs = data.logs || [];
    if (!logs.length) {
      container.replaceChildren(el('div', { class: 'empty-card compact' },
        el('p', { class: 'empty-sub', text: 'No logs recorded for this job.' })
      ));
      return;
    }
    const box = el('div', { class: 'logs-box' });
    for (const entry of logs) {
      box.append(el('div', { class: 'log-line-row' },
        el('span', { class: `log-src${entry.stream === 'stderr' ? ' stderr' : ''}`, text: entry.stream || entry.source || 'log' }),
        el('span', { text: entry.line })
      ));
    }
    container.replaceChildren(box);
  } catch (err) {
    container.replaceChildren(el('div', { class: 'empty-card compact' },
      el('p', { class: 'empty-sub', text: `Could not load logs: ${err.message}` })
    ));
  }
}

els.jobModalClose.addEventListener('click', () => {
  state.jobModalId = null;
  closeModal('job-modal');
});

/* ------------------------------------------------------------------ */
/* Discovery                                                           */
/* ------------------------------------------------------------------ */

function discoveryLoadingCard(message) {
  return el('div', { class: 'empty-card compact' },
    el('span', { class: 'spinner' }),
    el('p', { class: 'empty-sub', text: message })
  );
}

function discoveryErrorCard(message, action) {
  return el('div', { class: 'empty-card compact' },
    el('p', { class: 'empty-title', text: 'Discovery is unavailable' }),
    el('p', { class: 'empty-sub', text: message }),
    action || null
  );
}

function applyLibraryIndex(data) {
  state.libraryIndex = {
    source: data?.source || 'none',
    songKeys: new Set(data?.songKeys || []),
    albumKeys: new Set(data?.albumKeys || [])
  };
}

function clearDiscoveryContent() {
  state.discoveryRecommendations = null;
  state.discoveryRecommendationsError = '';
  state.discoveryReleases = null;
  state.discoveryReleasesError = '';
  state.discoveryStats = null;
  state.discoveryStatsError = '';
  state.discoverySelected = new Set();
  state.libraryIndex = null;
}

async function loadDiscoverySettings({ silent = true, render = false } = {}) {
  if (!state.token || state.auth?.type !== 'user') {
    state.discoverySettings = null;
    state.discoverySettingsLoaded = true;
    applyDiscoveryVisibility();
    return null;
  }
  try {
    const data = await api('discovery/settings');
    state.discoverySettings = data;
    state.discoverySettingsLoaded = true;
    applyDiscoveryVisibility();
    if (render && state.activeModal === 'settings-modal') renderSettings();
    return data;
  } catch (err) {
    if (err.status === 401) handleExpired();
    else if (!silent && err.status !== 403) toast(err.message || 'Could not load Discovery settings', 'err');
    state.discoverySettingsLoaded = true;
    applyDiscoveryVisibility();
    return null;
  }
}

async function loadLibraryIndex(forceRefresh = false) {
  if (!discoveryVisible() || state.libraryLoading) return;
  state.libraryLoading = true;
  try {
    const data = await api(`discovery/library-index${forceRefresh ? '?refresh=1' : ''}`);
    applyLibraryIndex(data);
    if (state.activeModal === 'discover-modal') renderDiscover();
    if (!els.searchMetaBar.hidden) renderSearchResults();
    if (state.activeModal === 'detail-modal' && state.detailItem) renderDetail(state.detailItem);
  } catch (err) {
    if (err.status === 401) handleExpired();
  } finally {
    state.libraryLoading = false;
  }
}

async function loadDiscoveryRecommendations(forceRefresh = false) {
  if (!discoveryVisible() || state.discoveryLoadingRecommendations) return;
  state.discoveryLoadingRecommendations = true;
  state.discoveryRecommendationsError = '';
  renderDiscover();
  try {
    const data = await api(`discovery/recommendations${forceRefresh ? '?refresh=1' : ''}`);
    state.discoveryRecommendations = data;
    const valid = new Set((data.items || []).map((entry) => entry.id));
    state.discoverySelected = new Set([...state.discoverySelected].filter((id) => valid.has(id)));
  } catch (err) {
    if (err.status === 401) {
      handleExpired();
    } else {
      state.discoveryRecommendationsError = err.message || 'Could not load recommendations.';
    }
  } finally {
    state.discoveryLoadingRecommendations = false;
    renderDiscover();
  }
}

async function loadDiscoveryReleases(forceRefresh = false) {
  if (!discoveryVisible() || state.discoveryLoadingReleases) return;
  state.discoveryLoadingReleases = true;
  state.discoveryReleasesError = '';
  renderDiscover();
  try {
    state.discoveryReleases = await api(`discovery/releases${forceRefresh ? '?refresh=1' : ''}`);
  } catch (err) {
    if (err.status === 401) {
      handleExpired();
    } else {
      state.discoveryReleasesError = err.message || 'Could not load new releases.';
    }
  } finally {
    state.discoveryLoadingReleases = false;
    renderDiscover();
  }
}

async function loadDiscoveryStats(range = state.discoveryStatsRange) {
  if (!discoveryVisible() || state.discoveryLoadingStats) return;
  state.discoveryStatsRange = range;
  state.discoveryLoadingStats = true;
  state.discoveryStatsError = '';
  renderDiscover();
  try {
    state.discoveryStats = await api(`discovery/stats?range=${encodeURIComponent(range)}`);
  } catch (err) {
    if (err.status === 401) {
      handleExpired();
    } else {
      state.discoveryStatsError = err.message || 'Could not load listening stats.';
    }
  } finally {
    state.discoveryLoadingStats = false;
    renderDiscover();
  }
}

function ensureDiscoveryTabData(forceRefresh = false) {
  if (!discoveryVisible() || state.activeModal !== 'discover-modal') return;
  if (state.discoveryTab === 'for-you' && state.discoveryRecommendations == null) {
    loadDiscoveryRecommendations(forceRefresh);
  } else if (state.discoveryTab === 'releases' && state.discoveryReleases == null) {
    loadDiscoveryReleases(forceRefresh);
  } else if (state.discoveryTab === 'stats' && state.discoveryStats == null) {
    loadDiscoveryStats();
  } else if (forceRefresh) {
    if (state.discoveryTab === 'for-you') loadDiscoveryRecommendations(forceRefresh);
    else if (state.discoveryTab === 'releases') loadDiscoveryReleases(forceRefresh);
    else loadDiscoveryStats();
  }
}

async function syncDiscovery() {
  if (!discoveryVisible() || state.discoverySyncing) return;
  state.discoverySyncing = true;
  renderDiscover();
  if (state.activeModal === 'settings-modal') renderSettings();
  try {
    const data = await api('discovery/sync', { method: 'POST' });
    state.discoverySettings = data.settings || state.discoverySettings;
    applyDiscoveryVisibility();
    clearDiscoveryContent();
    toast(data.synced > 0
      ? `Synced ${data.synced} listen${data.synced === 1 ? '' : 's'}`
      : 'Listening history is up to date', 'ok');
    loadLibraryIndex(true);
    ensureDiscoveryTabData();
  } catch (err) {
    if (err.status === 401) handleExpired();
    else toast(err.message || 'Discovery sync failed', 'err');
  } finally {
    state.discoverySyncing = false;
    renderDiscover();
    if (state.activeModal === 'settings-modal') renderSettings();
  }
}

async function dismissRecommendation(entry) {
  if (!entry || !state.discoveryRecommendations?.items) return;
  const previous = state.discoveryRecommendations.items;
  state.discoveryRecommendations = {
    ...state.discoveryRecommendations,
    items: previous.filter((item) => item.id !== entry.id)
  };
  state.discoverySelected.delete(entry.id);
  renderDiscover();
  try {
    await api('discovery/dismiss', {
      method: 'POST',
      body: JSON.stringify({
        recordingMbid: entry.recordingMbid || entry.id,
        appleTrackId: entry.appleTrackId || null
      })
    });
    toast(`Hidden “${entry.item?.title || 'track'}”`, 'info');
  } catch (err) {
    state.discoveryRecommendations = { ...state.discoveryRecommendations, items: previous };
    if (err.status === 401) handleExpired();
    else toast(err.message || 'Could not hide track', 'err');
    renderDiscover();
  }
}

async function downloadSelectedRecommendations(button) {
  const entries = (state.discoveryRecommendations?.items || []).filter((entry) => state.discoverySelected.has(entry.id));
  if (!entries.length) {
    toast('Select at least one recommendation first', 'info');
    return;
  }
  button.disabled = true;
  let queued = 0;
  try {
    for (const entry of entries) {
      const item = { ...entry.item, type: 'song' };
      const ok = await submitJob(item.appleMusicUrl, `${item.artistName} — ${item.title}`, {
        artistName: item.artistName,
        artworkUrl: item.artworkUrl,
        keep: true,
        quiet: true,
        skipRefresh: true
      });
      if (ok) queued += 1;
    }
    if (queued > 0) {
      state.discoverySelected.clear();
      toast(`Queued ${queued} recommendation${queued === 1 ? '' : 's'}`, 'ok');
      await refreshJobs();
      renderDiscover();
    }
  } finally {
    button.disabled = false;
  }
}

function openDiscover() {
  if (!discoveryVisible()) {
    toast('Set up Discovery in Account settings first', 'info');
    openSettings();
    return;
  }
  state.discoveryTab = 'for-you';
  openModal('discover-modal');
  renderDiscover();
  ensureDiscoveryTabData();
}

function renderDiscover() {
  if (state.activeModal !== 'discover-modal') return;
  const body = els.discoverModalBody;
  body.replaceChildren();
  if (!discoveryVisible()) {
    body.append(discoveryErrorCard('Discovery requires a signed-in user account with sync enabled.',
      el('button', { class: 'primary-btn', type: 'button', text: 'Open Settings', onclick: openSettings })
    ));
    return;
  }

  const settings = state.discoverySettings || {};
  const statusBits = [
    `${settings.scrobbleCount || 0} listens synced`,
    settings.syncIntervalSeconds ? `auto every ${Math.round(settings.syncIntervalSeconds / 60)} min` : ''
  ].filter(Boolean);
  const statusSub = [
    settings.lastSyncStatus ? `Last sync: ${stateLabel(settings.lastSyncStatus)} ${relativeTime(settings.lastSyncAt)}`.trim() : 'Not synced yet',
    ...statusBits
  ].join(' · ');

  body.append(el('div', { class: 'discover-status-card' },
    el('div', { class: 'discover-status-main' },
      el('div', { class: 'discover-status-title', text: settings.configured ? 'Discovery is active' : 'Discovery needs setup' }),
      el('div', { class: 'discover-status-sub', text: statusSub }),
      settings.lastSyncError ? el('div', { class: 'discover-status-error', text: settings.lastSyncError }) : null
    ),
    el('div', { class: 'discover-status-actions' },
      el('button', {
        class: 'micro-action-btn accent',
        type: 'button',
        text: state.discoverySyncing ? 'Syncing…' : 'Sync Now',
        disabled: state.discoverySyncing,
        onclick: syncDiscovery
      }),
      el('button', {
        class: 'micro-action-btn',
        type: 'button',
        text: 'Refresh',
        disabled: state.discoverySyncing,
        onclick: () => ensureDiscoveryTabData(true)
      })
    )
  ));

  const tabs = el('div', { class: 'segmented-control discover-tabs', role: 'tablist', 'aria-label': 'Discovery sections' });
  for (const [value, label] of [['for-you', 'For You'], ['releases', 'Releases'], ['stats', 'Stats']]) {
    const active = state.discoveryTab === value;
    tabs.append(el('button', {
      class: `seg-btn${active ? ' active' : ''}`,
      type: 'button',
      role: 'tab',
      'aria-selected': String(active),
      text: label,
      onclick: () => {
        if (state.discoveryTab === value) return;
        state.discoveryTab = value;
        renderDiscover();
        ensureDiscoveryTabData();
      }
    }));
  }
  body.append(tabs);

  if (state.discoveryTab === 'for-you') renderRecommendationsSection(body);
  else if (state.discoveryTab === 'releases') renderReleasesSection(body);
  else renderStatsSection(body);
}

function renderRecommendationsSection(body) {
  const data = state.discoveryRecommendations;
  const items = data?.items || [];
  const allSelected = items.length > 0 && items.every((entry) => state.discoverySelected.has(entry.id));
  const head = el('div', { class: 'discover-section-head' },
    el('div', {},
      el('h4', { text: 'For You' }),
      el('div', { class: 'discover-section-meta', text: data
        ? `${items.length} recommendations from ${data.seedCount || items.length} listens${data.stale ? ' · cached' : ''}`
        : 'Personalized from your listening history' })
    ),
    el('div', { class: 'discover-section-actions' },
      el('button', {
        class: 'micro-action-btn',
        type: 'button',
        text: allSelected ? 'Deselect All' : 'Select All',
        onclick: () => {
          state.discoverySelected = allSelected ? new Set() : new Set(items.map((entry) => entry.id));
          renderDiscover();
        }
      }),
      el('button', {
        class: 'micro-action-btn accent',
        type: 'button',
        text: `Download Selected (${state.discoverySelected.size})`,
        disabled: state.discoverySelected.size === 0,
        onclick: (event) => downloadSelectedRecommendations(event.currentTarget)
      })
    )
  );
  body.append(head);

  if (state.discoveryLoadingRecommendations && !data) {
    body.append(discoveryLoadingCard('Building recommendations from your listening history…'));
    return;
  }
  if (state.discoveryRecommendationsError && !data) {
    body.append(discoveryErrorCard(state.discoveryRecommendationsError,
      el('button', {
        class: 'primary-btn',
        type: 'button',
        text: 'Try Again',
        onclick: () => loadDiscoveryRecommendations()
      })
    ));
    return;
  }
  if (!items.length) {
    body.append(discoveryErrorCard('No recommendations yet. Sync your listening history and try again.',
      el('button', {
        class: 'primary-btn',
        type: 'button',
        text: 'Sync Now',
        onclick: syncDiscovery
      })
    ));
    return;
  }

  const list = el('div', { class: 'discover-list' });
  for (const entry of items) {
    const item = { ...entry.item, type: 'song' };
    const seed = [entry.seedArtist, entry.seedTitle].filter(Boolean).join(' — ');
    const check = el('input', {
      class: 'discover-check',
      type: 'checkbox',
      title: 'Select for download',
      checked: state.discoverySelected.has(entry.id),
      onchange: (event) => {
        if (event.target.checked) state.discoverySelected.add(entry.id);
        else state.discoverySelected.delete(entry.id);
        renderDiscover();
      }
    });
    list.append(el('div', {
      class: 'discover-row clickable',
      onclick: (event) => {
        if (event.target.closest('button, input, label')) return;
        openDetail(item);
      }
    },
      check,
      artworkBox(item, 46),
      el('div', { class: 'media-row-info' },
        el('div', { class: 'media-title-row' },
          el('span', { class: 'media-title', text: item.title || 'Untitled', title: item.title || '' }),
          item.isExplicit ? el('span', { class: 'explicit-badge', text: 'E' }) : null,
          itemInLibrary(item) ? libraryBadge() : null
        ),
        el('div', { class: 'media-sub', text: item.artistName || '' }),
        el('div', { class: 'media-meta', text: seed ? `Similar to ${seed}` : 'Recommended for you' })
      ),
      el('div', { class: 'media-row-actions' },
        item.previewUrl ? previewButton(item) : null,
        el('button', {
          class: 'micro-action-btn hidden-reco-btn',
          type: 'button',
          text: 'Not Interested',
          title: 'Hide this recommendation',
          onclick: (event) => {
            event.stopPropagation();
            dismissRecommendation(entry);
          }
        }),
        downloadButton(item, state.queuedUrls.has(item.appleMusicUrl))
      )
    ));
  }
  body.append(list);
}

function renderReleasesSection(body) {
  const data = state.discoveryReleases;
  const items = data?.items || [];
  body.append(el('div', { class: 'discover-section-head' },
    el('div', {},
      el('h4', { text: 'Release Radar' }),
      el('div', { class: 'discover-section-meta', text: data
        ? `${items.length} releases from ${data.artistCount || 0} artists · last ${data.windowDays || 90} days${data.stale ? ' · cached' : ''}`
        : 'New music from artists you listen to' })
    ),
    el('div', { class: 'discover-section-actions' },
      el('button', {
        class: 'micro-action-btn',
        type: 'button',
        text: 'Refresh',
        onclick: () => loadDiscoveryReleases(true)
      })
    )
  ));

  if (state.discoveryLoadingReleases && !data) {
    body.append(discoveryLoadingCard('Searching Apple Music for new releases…'));
    return;
  }
  if (state.discoveryReleasesError && !data) {
    body.append(discoveryErrorCard(state.discoveryReleasesError,
      el('button', {
        class: 'primary-btn',
        type: 'button',
        text: 'Try Again',
        onclick: () => loadDiscoveryReleases()
      })
    ));
    return;
  }
  if (!items.length) {
    body.append(discoveryErrorCard('No recent releases found for your top artists yet.'));
    return;
  }

  const list = el('div', { class: 'discover-list' });
  for (const entry of items) {
    const item = { ...entry.item, type: 'album' };
    list.append(el('div', {
      class: 'discover-row clickable',
      onclick: (event) => {
        if (event.target.closest('button, input, label')) return;
        openDetail(item);
      }
    },
      artworkBox(item, 46),
      el('div', { class: 'media-row-info' },
        el('div', { class: 'media-title-row' },
          el('span', { class: 'media-title', text: item.title || 'Untitled', title: item.title || '' }),
          itemInLibrary(item) ? libraryBadge() : null
        ),
        el('div', { class: 'media-sub', text: [item.artistName, entry.matchedArtist].filter(Boolean).join(' · ') }),
        el('div', { class: 'media-meta', text: [entry.isSingle ? 'Single' : 'Album', entry.releaseDate?.slice(0, 10)].filter(Boolean).join(' · ') })
      ),
      el('div', { class: 'media-row-actions' },
        item.previewUrl ? previewButton(item) : null,
        downloadButton(item, state.queuedUrls.has(item.appleMusicUrl))
      )
    ));
  }
  body.append(list);
}

function renderStatsSection(body) {
  const ranges = [['7d', '7D'], ['30d', '30D'], ['90d', '90D'], ['all', 'All']];
  const controls = el('div', { class: 'segmented-control' });
  for (const [value, label] of ranges) {
    const active = state.discoveryStatsRange === value;
    controls.append(el('button', {
      class: `seg-btn${active ? ' active' : ''}`,
      type: 'button',
      text: label,
      onclick: () => {
        if (state.discoveryStatsRange === value && state.discoveryStats) return;
        loadDiscoveryStats(value);
      }
    }));
  }
  body.append(el('div', { class: 'discover-section-head' },
    el('div', {},
      el('h4', { text: 'Listening Stats' }),
      el('div', { class: 'discover-section-meta', text: 'From your synced Navidrome history' })
    ),
    el('div', { class: 'discover-section-actions' },
      controls,
      el('button', { class: 'micro-action-btn', type: 'button', text: 'Refresh', onclick: () => loadDiscoveryStats() })
    )
  ));

  if (state.discoveryLoadingStats && !state.discoveryStats) {
    body.append(discoveryLoadingCard('Calculating your listening stats…'));
    return;
  }
  if (state.discoveryStatsError && !state.discoveryStats) {
    body.append(discoveryErrorCard(state.discoveryStatsError,
      el('button', {
        class: 'primary-btn',
        type: 'button',
        text: 'Try Again',
        onclick: () => loadDiscoveryStats()
      })
    ));
    return;
  }
  const stats = state.discoveryStats;
  if (!stats) {
    body.append(discoveryErrorCard('No listening stats yet. Sync your history first.',
      el('button', { class: 'primary-btn', type: 'button', text: 'Sync Now', onclick: syncDiscovery })
    ));
    return;
  }

  const hours = Math.round((stats.totalDurationMs || 0) / 360000) / 10;
  const grid = el('div', { class: 'discovery-stat-grid' });
  for (const [value, label] of [
    [String(stats.currentStreak || 0), 'Day streak'],
    [String(stats.longestStreak || 0), 'Longest streak'],
    [String(stats.totalListens || 0), 'Listens'],
    [String(stats.uniqueTracks || 0), 'Unique tracks'],
    [String(stats.uniqueArtists || 0), 'Artists'],
    [`${hours}h`, 'Time listened']
  ]) {
    grid.append(el('div', { class: 'stat-card' },
      el('div', { class: 'stat-value', text: value }),
      el('div', { class: 'stat-label', text: label })
    ));
  }
  body.append(grid);

  const activity = stats.dailyActivity || [];
  if (activity.length) {
    body.append(el('div', { class: 'inset-section-title', text: 'Daily activity' }));
    const max = Math.max(...activity.map((day) => day.count || 0), 1);
    const chart = el('div', { class: 'chart-card' });
    for (const day of activity) {
      const count = day.count || 0;
      const label = day.date ? String(day.date).slice(5) : '';
      chart.append(el('div', { class: 'chart-day', title: `${day.date || ''}: ${count}` },
        el('span', { class: 'chart-count', text: String(count) }),
        el('div', { class: 'chart-track' },
          el('div', { class: 'chart-bar', style: `height:${Math.max(3, Math.round((count / max) * 100))}%` })
        ),
        el('span', { class: 'chart-label', text: label })
      ));
    }
    body.append(chart);
  }

  const lists = el('div', {
    class: 'inset-card',
    style: 'display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px;'
  });
  const topArtists = el('div', {});
  const topTracks = el('div', {});
  topArtists.append(el('div', { class: 'inset-section-title', text: 'Top Artists' }));
  topTracks.append(el('div', { class: 'inset-section-title', text: 'Top Tracks' }));

  for (const [index, artist] of (stats.topArtists || []).slice(0, 10).entries()) {
    topArtists.append(el('div', { class: 'discovery-mini-row' },
      el('span', { class: 'discovery-rank', text: String(index + 1) }),
      el('div', { class: 'discovery-mini-main' },
        el('div', { class: 'discovery-mini-title', text: artist.artist || 'Unknown artist' }),
        el('div', { class: 'discovery-mini-sub', text: `${Math.round((artist.totalDurationMs || 0) / 3600000 * 10) / 10}h listened` })
      ),
      el('span', { class: 'discovery-mini-count', text: String(artist.playCount || 0) })
    ));
  }
  for (const [index, track] of (stats.topTracks || []).slice(0, 10).entries()) {
    topTracks.append(el('div', { class: 'discovery-mini-row' },
      el('span', { class: 'discovery-rank', text: String(index + 1) }),
      el('div', { class: 'discovery-mini-main' },
        el('div', { class: 'discovery-mini-title', text: track.title || 'Untitled' }),
        el('div', { class: 'discovery-mini-sub', text: track.artist || '' })
      ),
      el('span', { class: 'discovery-mini-count', text: String(track.playCount || 0) })
    ));
  }
  if (!(stats.topArtists || []).length) topArtists.append(el('p', { class: 'empty-sub', text: 'No artist data yet.' }));
  if (!(stats.topTracks || []).length) topTracks.append(el('p', { class: 'empty-sub', text: 'No track data yet.' }));
  lists.append(topArtists, topTracks);
  body.append(lists);
}

els.discoverBtn.addEventListener('click', openDiscover);
els.discoverModalClose.addEventListener('click', () => closeModal('discover-modal'));

/* ------------------------------------------------------------------ */
/* Settings modal                                                      */
/* ------------------------------------------------------------------ */

const ACCENTS = [
  ['musicRed', 'Music Red', 'linear-gradient(135deg,#fa2d48,#d91b73)'],
  ['pride', 'Pride', 'linear-gradient(180deg,#e40303 0%,#ff8c00 22%,#ffd700 44%,#008026 66%,#24408e 84%,#732982 100%)'],
  ['blue', 'Blue', '#007aff'],
  ['green', 'Green', '#34c759'],
  ['purple', 'Purple', '#af52de'],
  ['orange', 'Orange', '#ff9500'],
  ['indigo', 'Indigo', '#5856d6']
];

function renderDiscoverySettings(body) {
  body.append(el('div', { class: 'inset-section-title', text: 'Discovery' }));

  if (!currentUser()) {
    body.append(el('div', { class: 'empty-card compact' },
      el('p', { class: 'empty-sub', text: 'Discovery requires a signed-in user account. Sign in with your username and password to configure personalized recommendations, Release Radar, and listening stats.' })
    ));
    return;
  }

  if (!state.discoverySettingsLoaded) {
    body.append(discoveryLoadingCard('Loading Discovery settings…'));
    return;
  }

  const settings = state.discoverySettings || {
    configured: false,
    syncEnabled: false,
    navidrome: {},
    listenbrainz: {}
  };
  const card = el('div', { class: 'inset-card' });
  const rows = [
    ['Navidrome', settings.navidrome?.configured ? `@${settings.navidrome.username || ''}` : 'Not connected'],
    ['ListenBrainz', settings.listenbrainz?.configured ? `@${settings.listenbrainz.username || ''}` : 'Not connected'],
    ['Sync', settings.syncEnabled ? 'Enabled' : 'Disabled'],
    ['Last sync', settings.lastSyncAt ? `${stateLabel(settings.lastSyncStatus || 'ok')} ${relativeTime(settings.lastSyncAt)}`.trim() : 'Never'],
    ['Scrobbles', String(settings.scrobbleCount || 0)],
    ['Storefront', settings.storefront || 'us']
  ];
  for (const [label, value] of rows) {
    card.append(el('div', { class: 'kv-row' },
      el('span', { class: 'kv-label', text: label }),
      el('span', { class: 'kv-val', text: value })
    ));
  }
  if (settings.lastSyncError) {
    card.append(el('p', { class: 'discovery-form-help', style: 'color:var(--red);', text: settings.lastSyncError }));
  }

  const navUrl = el('input', {
    id: 'discovery-nav-url',
    class: 'apple-input',
    type: 'url',
    autocomplete: 'off',
    spellcheck: false,
    placeholder: 'https://music.example.com',
    value: settings.navidrome?.url || ''
  });
  const navUser = el('input', {
    id: 'discovery-nav-user',
    class: 'apple-input',
    type: 'text',
    autocomplete: 'off',
    autocapitalize: 'none',
    spellcheck: false,
    placeholder: settings.navidrome?.username || 'Navidrome username',
    value: settings.navidrome?.username || ''
  });
  const navPass = el('input', {
    id: 'discovery-nav-pass',
    class: 'apple-input',
    type: 'password',
    autocomplete: 'new-password',
    placeholder: 'Leave blank to keep current password'
  });
  const lbToken = el('input', {
    id: 'discovery-lb-token',
    class: 'apple-input',
    type: 'password',
    autocomplete: 'off',
    spellcheck: false,
    placeholder: settings.listenbrainz?.configured ? 'Leave blank to keep current token' : 'ListenBrainz user token'
  });
  const syncToggle = el('input', {
    id: 'discovery-sync-toggle',
    type: 'checkbox',
    checked: Boolean(settings.syncEnabled)
  });

  card.append(el('div', { class: 'inset-section-title', text: 'Connections' }));
  card.append(el('div', { class: 'discovery-fields' },
    el('div', { class: 'discovery-field full' },
      el('label', { for: 'discovery-nav-url', text: 'Navidrome URL (optional)' }),
      navUrl
    ),
    el('div', { class: 'discovery-field' },
      el('label', { for: 'discovery-nav-user', text: 'Navidrome username' }),
      navUser
    ),
    el('div', { class: 'discovery-field' },
      el('label', { for: 'discovery-nav-pass', text: 'Navidrome password' }),
      navPass
    ),
    el('div', { class: 'discovery-field full' },
      el('label', { for: 'discovery-lb-token', text: 'ListenBrainz token' }),
      lbToken
    )
  ));
  card.append(el('label', { class: 'switch-row', for: 'discovery-sync-toggle' },
    el('span', {},
      el('div', { class: 'kv-label', text: 'Sync listening history' }),
      el('div', { class: 'discovery-form-help', text: 'Imports Navidrome scrobbles in the background' })
    ),
    syncToggle
  ));
  card.append(el('p', { class: 'discovery-form-help', text: 'Credentials are encrypted on the server and never shown again. Leave secret fields blank to keep what is already saved.' }));

  card.append(el('div', { class: 'discovery-form-actions' },
    el('button', {
      class: 'primary-btn',
      type: 'button',
      text: 'Save Discovery',
      onclick: async (event) => {
        const button = event.currentTarget;
        const payload = {};
        const currentUrl = settings.navidrome?.url || '';
        const nextUrl = navUrl.value.trim();
        if (nextUrl !== currentUrl) payload.navidromeUrl = nextUrl || null;

        const currentNavUser = settings.navidrome?.username || '';
        const nextNavUser = navUser.value.trim();
        const nextNavPass = navPass.value;
        if (nextNavUser !== currentNavUser && !nextNavPass) {
          toast('Enter the Navidrome password when changing the username', 'err');
          return;
        }
        if (nextNavPass) {
          if (!nextNavUser && !currentNavUser) {
            toast('Enter a Navidrome username with the password', 'err');
            return;
          }
          payload.navidromeUsername = nextNavUser || currentNavUser;
          payload.navidromePassword = nextNavPass;
        }

        const nextToken = lbToken.value.trim();
        if (nextToken) payload.listenBrainzToken = nextToken;
        if (syncToggle.checked !== Boolean(settings.syncEnabled)) payload.syncEnabled = syncToggle.checked;
        if (Object.keys(payload).length === 0) {
          toast('No Discovery changes to save', 'info');
          return;
        }

        const credentialsChanged = Boolean(
          payload.navidromeUsername || payload.navidromePassword || payload.listenBrainzToken ||
          Object.prototype.hasOwnProperty.call(payload, 'navidromeUrl')
        );
        button.disabled = true;
        button.textContent = 'Saving…';
        try {
          const data = await api('discovery/settings', {
            method: 'PUT',
            body: JSON.stringify(payload)
          });
          state.discoverySettings = data;
          state.discoverySettingsLoaded = true;
          if (credentialsChanged) clearDiscoveryContent();
          applyDiscoveryVisibility();
          toast('Discovery settings saved', 'ok');
          renderSettings();
          if (discoveryVisible()) loadLibraryIndex(true);
          if (state.activeModal === 'discover-modal') {
            renderDiscover();
            ensureDiscoveryTabData();
          }
        } catch (err) {
          if (err.status === 401) handleExpired();
          else toast(err.message || 'Could not save Discovery settings', 'err');
          button.disabled = false;
          button.textContent = 'Save Discovery';
        }
      }
    }),
    el('button', {
      class: 'tinted-btn',
      type: 'button',
      text: state.discoverySyncing ? 'Syncing…' : 'Sync Now',
      disabled: state.discoverySyncing,
      onclick: syncDiscovery
    }),
    el('button', {
      class: 'destructive-btn',
      type: 'button',
      text: 'Disconnect',
      onclick: async (event) => {
        if (!confirm('Disconnect Discovery and delete your synced listening history?')) return;
        const button = event.currentTarget;
        button.disabled = true;
        try {
          const data = await api('discovery/settings', { method: 'DELETE' });
          state.discoverySettings = data;
          clearDiscoveryContent();
          applyDiscoveryVisibility();
          if (state.activeModal === 'discover-modal') closeModal('discover-modal');
          renderSettings();
          toast('Discovery disconnected', 'info');
        } catch (err) {
          if (err.status === 401) handleExpired();
          else toast(err.message || 'Could not disconnect Discovery', 'err');
          button.disabled = false;
        }
      }
    })
  ));
  body.append(card);
}

function openSettings() {
  renderSettings();
  openModal('settings-modal');
  if (state.auth?.type === 'user' && !state.discoverySettingsLoaded) {
    loadDiscoverySettings({ render: true });
  }
}

function renderSettings() {
  const body = els.settingsModalBody;
  const user = currentUser();
  const name = currentUserName();
  body.replaceChildren();

  body.append(el('div', { class: 'profile-card' },
    el('span', { class: 'avatar-circle lg' },
      state.avatarUrl
        ? el('img', { src: state.avatarUrl, alt: '' })
        : el('span', { text: initials(name) })
    ),
    el('div', { class: 'profile-meta' },
      el('div', { class: 'profile-name' },
        name,
        el('span', { class: 'role-tag', text: isAdmin() ? 'Admin' : 'User' })
      ),
      el('div', { class: 'profile-sub', text: currentUserSub() })
    )
  ));

  body.append(el('div', { class: 'inset-section-title', text: 'Appearance' }));
  body.append(el('div', { class: 'inset-card' },
    el('div', { class: 'kv-row' },
      el('span', { class: 'kv-label', text: 'Theme' }),
      (() => {
        const current = localStorage.getItem(THEME_KEY) || 'system';
        const control = el('div', { class: 'segmented-control' });
        for (const [value, label] of [['system', 'System'], ['light', 'Light'], ['dark', 'Dark']]) {
          control.append(el('button', {
            class: `seg-btn${current === value ? ' active' : ''}`,
            type: 'button',
            text: label,
            onclick: () => {
              setTheme(value);
              renderSettings();
            }
          }));
        }
        return control;
      })()
    ),
    el('div', { class: 'kv-row' },
      el('span', { class: 'kv-label', text: 'Accent color' }),
      el('div', { class: 'accent-grid' },
        ...ACCENTS.map(([value, label, background]) =>
          el('button', {
            class: `accent-swatch${(localStorage.getItem(ACCENT_KEY) || 'musicRed') === value ? ' active' : ''}`,
            type: 'button',
            title: label,
            style: `background:${background};`,
            onclick: () => {
              setAccent(value);
              renderSettings();
            }
          })
        )
      )
    )
  ));

  renderDiscoverySettings(body);

  body.append(el('div', { class: 'inset-section-title', text: 'Account' }));

  if (user) {
    body.append(el('div', { class: 'inset-card' },
      el('div', { class: 'kv-row' },
        el('span', { class: 'kv-label', text: 'Username' }),
        el('span', { class: 'kv-val', text: `@${user.username}` })
      ),
      el('div', { class: 'kv-row' },
        el('span', { class: 'kv-label', text: 'Library' }),
        el('span', { class: 'kv-val', text: user.defaultDestinationId ? destLabel(user.defaultDestinationId) : 'Not assigned' })
      )
    ));

    body.append(el('div', { class: 'inset-section-title', text: 'Profile Picture' }));
    body.append(el('div', { class: 'inset-card' },
      el('div', { class: 'kv-row' },
        el('span', { class: 'kv-label', text: 'Avatar' }),
        el('div', { class: 'media-row-actions' },
          el('button', {
            class: 'tinted-btn',
            type: 'button',
            text: user.avatarUpdatedAt ? 'Replace' : 'Upload',
            onclick: () => els.avatarFileInput.click()
          }),
          user.avatarUpdatedAt
            ? el('button', {
                class: 'destructive-btn',
                type: 'button',
                text: 'Remove',
                onclick: async () => {
                  try {
                    const data = await api('auth/avatar', { method: 'DELETE' });
                    state.auth.user = data.user;
                    await loadAvatar();
                    renderSettings();
                    toast('Profile picture removed', 'info');
                  } catch (err) {
                    toast(err.message, 'err');
                  }
                }
              })
            : null
        )
      )
    ));

    body.append(el('div', { class: 'inset-section-title', text: 'Change Password' }));
    const pwForm = el('form', { class: 'grouped-fields', onsubmit: async (event) => {
      event.preventDefault();
      const current = $('settings-current-password').value;
      const next = $('settings-new-password').value;
      const confirm = $('settings-confirm-password').value;
      if (next.length < 4) return toast('New password must be at least 4 characters', 'err');
      if (next !== confirm) return toast('New passwords do not match', 'err');
      try {
        await api('auth/change-password', {
          method: 'POST',
          body: JSON.stringify({ currentPassword: current, newPassword: next })
        });
        toast('Password updated', 'ok');
        pwForm.reset();
      } catch (err) {
        toast(err.message, 'err');
      }
    } },
      el('div', { class: 'grouped-field' },
        el('label', { for: 'settings-current-password', text: 'Current Password' }),
        el('input', { id: 'settings-current-password', type: 'password', autocomplete: 'current-password', required: true })
      ),
      el('div', { class: 'grouped-field' },
        el('label', { for: 'settings-new-password', text: 'New Password' }),
        el('input', { id: 'settings-new-password', type: 'password', autocomplete: 'new-password', required: true })
      ),
      el('div', { class: 'grouped-field' },
        el('label', { for: 'settings-confirm-password', text: 'Confirm New Password' }),
        el('input', { id: 'settings-confirm-password', type: 'password', autocomplete: 'new-password', required: true })
      )
    );
    body.append(pwForm);
    body.append(el('div', { style: 'display:flex;gap:8px;' },
      el('button', {
        class: 'primary-btn',
        type: 'button',
        text: 'Update Password',
        onclick: () => pwForm.requestSubmit()
      })
    ));
  } else {
    body.append(el('div', { class: 'empty-card compact' },
      el('p', { class: 'empty-sub', text: 'You are signed in with the server admin bearer token. Sign in with a user account to manage a profile picture, password, and personal queue.' })
    ));
  }

  body.append(el('div', { class: 'inset-section-title', text: 'Session' }));
  body.append(el('div', { class: 'inset-card' },
    el('div', { class: 'kv-row' },
      el('span', { class: 'kv-label', text: 'Signed in as' }),
      el('span', { class: 'kv-val', text: isAdmin() ? 'Server admin token' : `@${user?.username || ''}` })
    )
  ));
  body.append(el('button', {
    class: 'destructive-btn',
    type: 'button',
    text: isAdmin() ? 'Sign in with a user account' : 'Sign Out',
    onclick: logout
  }));
}

els.settingsModalClose.addEventListener('click', () => closeModal('settings-modal'));

els.avatarFileInput.addEventListener('change', async (event) => {
  const file = event.target.files?.[0];
  event.target.value = '';
  if (!file) return;
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
    toast('Choose a JPEG, PNG, or WebP image', 'err');
    return;
  }
  if (file.size > 2 * 1024 * 1024) {
    toast('Profile picture must be under 2 MB', 'err');
    return;
  }
  try {
    const dataUrl = await readFileAsDataURL(file);
    const data = await api('auth/avatar', {
      method: 'POST',
      body: JSON.stringify({ mimeType: file.type, dataBase64: dataUrl })
    });
    state.auth.user = data.user;
    await loadAvatar();
    renderSettings();
    toast('Profile picture updated', 'ok');
  } catch (err) {
    toast(err.message, 'err');
  }
});

function readFileAsDataURL(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

/* ------------------------------------------------------------------ */
/* Modals, layout, shortcuts, bootstrap                                */
/* ------------------------------------------------------------------ */

function openModal(id) {
  state.activeModal = id;
  const modal = $(id);
  if (modal) modal.hidden = false;
  document.body.style.overflow = 'hidden';
}

function closeModal(id) {
  const modal = $(id);
  if (modal) modal.hidden = true;
  if (state.activeModal === id) state.activeModal = '';
  if (id === 'health-popover') state.healthOpen = false;
  if (id === 'discover-modal') setMobileTab(state.activeTab || 'add', false);
  if (id === 'job-modal') state.jobModalId = null;
  if (!document.querySelector('.modal-backdrop:not([hidden])')) {
    document.body.style.overflow = '';
  }
}

function closeAllModals() {
  for (const id of ['detail-modal', 'discover-modal', 'job-modal', 'settings-modal', 'health-popover']) closeModal(id);
}

for (const id of ['detail-modal', 'discover-modal', 'job-modal', 'settings-modal', 'health-popover']) {
  const modal = $(id);
  if (!modal) continue;
  modal.addEventListener('click', (event) => {
    if (event.target === modal) closeModal(id);
  });
}

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    if (state.activeModal) closeModal(state.activeModal);
    return;
  }
  if (event.key === '/' && !event.metaKey && !event.ctrlKey && !event.altKey) {
    const tag = document.activeElement?.tagName;
    if (['INPUT', 'TEXTAREA'].includes(tag)) return;
    if (els.app.hidden) return;
    event.preventDefault();
    if (window.innerWidth < 980) setMobileTab('add');
    els.urlInput.focus();
    els.urlInput.select();
  }
});

function handleLayoutChange() {
  const desktop = window.matchMedia('(min-width: 980px)').matches;
  if (desktop) {
    els.panelAdd.style.display = 'flex';
    els.panelQueue.style.display = 'flex';
    els.bottomTabs.hidden = true;
  } else {
    els.bottomTabs.hidden = !state.entered;
    setMobileTab(state.activeTab || 'add', false);
  }
}

function setMobileTab(tab, scroll = true) {
  state.activeTab = tab === 'settings' || tab === 'discover' ? state.activeTab : tab;
  const desktop = window.matchMedia('(min-width: 980px)').matches;
  if (desktop) {
    els.panelAdd.style.display = 'flex';
    els.panelQueue.style.display = 'flex';
    return;
  }
  if (tab === 'settings') {
    openSettings();
  } else if (tab === 'discover') {
    openDiscover();
  } else {
    els.panelAdd.style.display = tab === 'add' ? 'flex' : 'none';
    els.panelQueue.style.display = tab === 'queue' ? 'flex' : 'none';
    if (scroll) window.scrollTo({ top: 0, behavior: 'smooth' });
  }
  for (const btn of els.bottomTabs.querySelectorAll('.mobile-tab')) {
    btn.classList.toggle('active', btn.dataset.tab === tab);
    btn.setAttribute('aria-pressed', String(btn.dataset.tab === tab));
  }
}

for (const btn of els.bottomTabs.querySelectorAll('.mobile-tab')) {
  btn.addEventListener('click', () => setMobileTab(btn.dataset.tab));
}

window.matchMedia('(min-width: 980px)').addEventListener('change', handleLayoutChange);

document.addEventListener('visibilitychange', () => {
  if (!document.hidden && state.entered) refreshJobs();
});

async function bootstrap() {
  applyStoredTheme();
  handleLayoutChange();
  if (!state.token) {
    showConnect();
    return;
  }
  try {
    await loadSession();
    await enterApp();
  } catch (err) {
    clearSessionLocal();
    if (err.status === 401) showConnect('Session expired. Please sign in again.');
    else showConnect(err.message);
  }
}

bootstrap();
