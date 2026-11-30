import { loadSettings } from './config.js';
import { createInitialMockData } from './mockData.js';

const CACHE_KEY = 'practiceflow_data_cache_v1';
const MOCK_STORAGE_KEY = 'practiceflow_mock_db_v1';
const SYNC_QUEUE_KEY = 'practiceflow_sync_queue_v1';
const REQUEST_TIMEOUT_MS = 16000;

export class ApiError extends Error {
  constructor(message, code = 'API_ERROR', retryable = false) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.retryable = retryable;
  }
}

export function isMockMode() {
  const settings = loadSettings();
  return settings.USE_MOCK_DATA || !settings.APPS_SCRIPT_URL;
}

export function loadCachedDataset() {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function saveCachedDataset(dataset) {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(dataset));
  } catch {
    // Ignore storage quota warnings silently
  }
}

// ==========================================================================
// Offline Sync Queue (prevents losing edits made on spotty mobile networks)
// ==========================================================================

export function getPendingQueue() {
  try {
    const raw = localStorage.getItem(SYNC_QUEUE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

export function enqueueOperations(operations) {
  const queue = getPendingQueue();
  // Deduplicate by entity + idField value so only the latest state of a record is queued
  const map = new Map();
  for (const op of [...queue, ...operations]) {
    const key = `${op.entity}:${op.record?.[op.idField] || ''}`;
    map.set(key, op);
  }
  const next = Array.from(map.values());
  localStorage.setItem(SYNC_QUEUE_KEY, JSON.stringify(next));
  return next.length;
}

export function clearPendingQueue() {
  localStorage.removeItem(SYNC_QUEUE_KEY);
}

export async function flushPendingQueue() {
  if (isMockMode()) {
    clearPendingQueue();
    return { flushed: 0 };
  }
  const queue = getPendingQueue();
  if (!queue.length) return { flushed: 0 };

  await postBatchToAppsScript(queue);
  clearPendingQueue();
  return { flushed: queue.length };
}

// ==========================================================================
// Mock Database Helpers
// ==========================================================================

function getMockDb() {
  try {
    const raw = localStorage.getItem(MOCK_STORAGE_KEY);
    if (raw) return JSON.parse(raw);
  } catch {
    // fallback below
  }
  const initial = createInitialMockData();
  localStorage.setItem(MOCK_STORAGE_KEY, JSON.stringify(initial));
  return initial;
}

function saveMockDb(db) {
  localStorage.setItem(MOCK_STORAGE_KEY, JSON.stringify(db));
}

export function resetMockDb() {
  const fresh = createInitialMockData();
  saveMockDb(fresh);
  saveCachedDataset(fresh);
  clearPendingQueue();
  return fresh;
}

// ==========================================================================
// Live & Mock API Operations
// ==========================================================================

export async function testLiveConnection(appsScriptUrl, secretToken) {
  const url = new URL(appsScriptUrl);
  url.searchParams.set('action', 'ping');
  if (secretToken) url.searchParams.set('token', secretToken);
  return fetchWithTimeout(url.toString(), {
    method: 'GET',
    mode: 'cors',
    redirect: 'follow',
  });
}

export async function fetchAllData() {
  if (isMockMode()) {
    const db = getMockDb();
    saveCachedDataset(db);
    return db;
  }

  // Always flush queued offline writes first so server state doesn't clobber local edits
  await flushPendingQueue();

  const { APPS_SCRIPT_URL, API_SECRET_TOKEN } = loadSettings();
  const url = new URL(APPS_SCRIPT_URL);
  url.searchParams.set('action', 'getAll');
  if (API_SECRET_TOKEN) url.searchParams.set('token', API_SECRET_TOKEN);

  const data = await fetchWithTimeout(url.toString(), {
    method: 'GET',
    mode: 'cors',
    redirect: 'follow',
  });

  const normalized = {
    enquiries: Array.isArray(data.enquiries) ? data.enquiries : [],
    clients: Array.isArray(data.clients) ? data.clients : [],
    sessions: Array.isArray(data.sessions) ? data.sessions : [],
    payments: Array.isArray(data.payments) ? data.payments : [],
  };
  saveCachedDataset(normalized);
  return normalized;
}

/**
 * Applies one or more atomic mutations (create/update) against Mock DB or Google Apps Script.
 * Uses text/plain POST payloads + redirect:'follow' to avoid CORS preflight rejections in Apps Script.
 */
export async function syncMutations(operations) {
  if (isMockMode()) {
    const db = getMockDb();
    for (const op of operations) {
      applyOperationToDataset(db, op);
    }
    saveMockDb(db);
    saveCachedDataset(db);
    return { ok: true };
  }

  try {
    const pending = getPendingQueue();
    const combined = pending.length ? [...pending, ...operations] : operations;
    const res = await postBatchToAppsScript(combined);
    if (pending.length) clearPendingQueue();
    return res;
  } catch (err) {
    if (err.retryable) {
      enqueueOperations(operations);
    }
    throw err;
  }
}

async function postBatchToAppsScript(operations) {
  const { APPS_SCRIPT_URL, API_SECRET_TOKEN } = loadSettings();
  const payload = {
    token: API_SECRET_TOKEN,
    action: 'batch',
    operations,
  };

  return fetchWithTimeout(APPS_SCRIPT_URL, {
    method: 'POST',
    mode: 'cors',
    redirect: 'follow',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(payload),
  });
}

function applyOperationToDataset(db, op) {
  const { entity, type, idField, record } = op;
  const list = db[entity];
  if (!Array.isArray(list)) return;
  const id = record[idField];
  const idx = list.findIndex((item) => item[idField] === id);
  if (type === 'delete') {
    if (idx >= 0) list.splice(idx, 1);
  } else if (idx >= 0) {
    list[idx] = { ...list[idx], ...record };
  } else {
    list.unshift(record);
  }
}

async function fetchWithTimeout(url, options) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    if (!res.ok) {
      throw new ApiError(`Server returned ${res.status}`, 'HTTP_ERROR', res.status >= 500);
    }
    const text = await res.text();
    const trimmed = text.trim();

    if (trimmed.startsWith('<!DOCTYPE') || trimmed.startsWith('<html')) {
      throw new ApiError(
        'Apps Script returned a login page. In Deploy settings, set "Who has access" to "Anyone".',
        'AUTH_HTML',
        false
      );
    }

    let json;
    try {
      json = JSON.parse(trimmed);
    } catch {
      throw new ApiError('Unexpected response from Google Apps Script.', 'PARSE_ERROR', false);
    }

    if (json && json.ok === false) {
      throw new ApiError(json.error || 'Request rejected by backend.', 'BACKEND_ERROR', false);
    }
    return json;
  } catch (err) {
    if (err.name === 'AbortError') {
      throw new ApiError(
        'Sync took too long. Your changes are queued locally and will retry automatically.',
        'TIMEOUT',
        true
      );
    }
    if (err instanceof ApiError) throw err;
    throw new ApiError(
      'No connection to Google Sheets. Changes saved locally and queued to sync.',
      'NETWORK',
      true
    );
  } finally {
    clearTimeout(timer);
  }
}
