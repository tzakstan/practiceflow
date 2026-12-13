import { loadSettings } from './config.js';
import { createInitialMockData } from './mockData.js';

const CACHE_PREFIX = 'practiceflow_data_cache_v2';
const MOCK_STORAGE_KEY = 'practiceflow_mock_db_v1';
const SYNC_QUEUE_KEY = 'practiceflow_sync_queue_v2';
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

function getCacheKey() {
  if (isMockMode()) return `${CACHE_PREFIX}:mock`;
  const url = String(loadSettings().APPS_SCRIPT_URL || '').trim();
  // Short deterministic tag so switching sheets never leaks stale cache from another sheet/demo
  let hash = 0;
  for (let i = 0; i < url.length; i++) {
    hash = ((hash << 5) - hash + url.charCodeAt(i)) | 0;
  }
  return `${CACHE_PREFIX}:live_${Math.abs(hash).toString(36)}`;
}

export function loadCachedDataset() {
  try {
    const raw = localStorage.getItem(getCacheKey());
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function saveCachedDataset(dataset) {
  try {
    localStorage.setItem(getCacheKey(), JSON.stringify(dataset));
  } catch {
    // Ignore storage quota warnings silently
  }
}

// ==========================================================================
// Write-Ahead Offline Outbox Queue
// Operations are written to localStorage BEFORE sending over the network,
// and only removed after Apps Script confirms { ok: true }.
// This prevents lost additions or resurrected deletions if the app closes
// while a request is still in flight.
// ==========================================================================

function opKey(op) {
  return `${op.entity}:${op.record?.[op.idField] || ''}`;
}

export function getPendingQueue() {
  try {
    const raw = localStorage.getItem(SYNC_QUEUE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function savePendingQueue(queue) {
  if (!queue.length) {
    localStorage.removeItem(SYNC_QUEUE_KEY);
  } else {
    localStorage.setItem(SYNC_QUEUE_KEY, JSON.stringify(queue));
  }
}

export function enqueueOperations(operations) {
  const queue = getPendingQueue();
  const stamp = Date.now();
  const map = new Map();
  for (const op of queue) {
    map.set(opKey(op), op);
  }
  operations.forEach((op, idx) => {
    map.set(opKey(op), {
      ...op,
      _opSeq: `${stamp}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
    });
  });
  const next = Array.from(map.values());
  savePendingQueue(next);
  return next;
}

function removeConfirmedOperations(sentOps) {
  const sentSeqByKey = new Map();
  for (const op of sentOps) {
    sentSeqByKey.set(opKey(op), op._opSeq);
  }
  const current = getPendingQueue();
  // Only remove a queued entry if its exact _opSeq was confirmed;
  // keep any newer edit/delete made while the POST was in flight!
  const remaining = current.filter((op) => {
    const k = opKey(op);
    return !sentSeqByKey.has(k) || sentSeqByKey.get(k) !== op._opSeq;
  });
  savePendingQueue(remaining);
  return remaining.length;
}

export function clearPendingQueue() {
  localStorage.removeItem(SYNC_QUEUE_KEY);
}

// Serialize all writes so concurrent taps never race or overwrite each other
let writeMutex = Promise.resolve();
function withWriteLock(task) {
  const run = writeMutex.then(task, task);
  writeMutex = run.catch(() => {});
  return run;
}

export async function flushPendingQueue() {
  return withWriteLock(async () => {
    if (isMockMode()) {
      clearPendingQueue();
      return { flushed: 0 };
    }
    const queue = getPendingQueue();
    if (!queue.length) return { flushed: 0 };

    await postBatchToAppsScript(queue);
    removeConfirmedOperations(queue);
    return { flushed: queue.length };
  });
}

// ==========================================================================
// Mock Database Helpers
// ==========================================================================

function getMockDb() {
  try {
    const raw = localStorage.getItem(MOCK_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed.receipts)) {
        parsed.receipts = createInitialMockData().receipts || [];
        localStorage.setItem(MOCK_STORAGE_KEY, JSON.stringify(parsed));
      }
      return parsed;
    }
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
  url.searchParams.set('_ts', String(Date.now()));
  if (secretToken) url.searchParams.set('token', secretToken);
  return fetchWithTimeout(url.toString(), {
    method: 'GET',
    mode: 'cors',
    cache: 'no-store',
    redirect: 'follow',
  });
}

export async function fetchAllData() {
  if (isMockMode()) {
    const db = getMockDb();
    saveCachedDataset(db);
    return db;
  }

  // Always flush queued offline/in-flight writes BEFORE reading from Sheets
  // so deleted/added records on this device are never overwritten by older sheet rows.
  await flushPendingQueue();

  const { APPS_SCRIPT_URL, API_SECRET_TOKEN } = loadSettings();
  const url = new URL(APPS_SCRIPT_URL);
  url.searchParams.set('action', 'getAll');
  // Cache-buster + cache:'no-store' prevents stale GET snapshots on mobile PWA reopen
  url.searchParams.set('_ts', String(Date.now()));
  if (API_SECRET_TOKEN) url.searchParams.set('token', API_SECRET_TOKEN);

  const data = await fetchWithTimeout(url.toString(), {
    method: 'GET',
    mode: 'cors',
    cache: 'no-store',
    redirect: 'follow',
  });

  const normalized = {
    enquiries: Array.isArray(data.enquiries) ? data.enquiries : [],
    clients: Array.isArray(data.clients) ? data.clients : [],
    sessions: Array.isArray(data.sessions) ? data.sessions : [],
    payments: Array.isArray(data.payments) ? data.payments : [],
    receipts: Array.isArray(data.receipts) ? data.receipts : [],
  };
  saveCachedDataset(normalized);
  return normalized;
}

/**
 * Applies one or more atomic mutations (upsert/delete) against Mock DB or Google Apps Script.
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

  // Persist to write-ahead outbox synchronously BEFORE async network work
  enqueueOperations(operations);

  return withWriteLock(async () => {
    const batchToSend = getPendingQueue();
    if (!batchToSend.length) return { ok: true };
    const res = await postBatchToAppsScript(batchToSend);
    removeConfirmedOperations(batchToSend);
    return res;
  });
}

async function postBatchToAppsScript(operations) {
  const { APPS_SCRIPT_URL, API_SECRET_TOKEN } = loadSettings();
  const cleanOps = operations.map(({ entity, type, idField, record }) => ({
    entity,
    type,
    idField,
    record,
  }));
  const bodyStr = JSON.stringify({
    token: API_SECRET_TOKEN,
    action: 'batch',
    operations: cleanOps,
  });

  return fetchWithTimeout(APPS_SCRIPT_URL, {
    method: 'POST',
    mode: 'cors',
    cache: 'no-store',
    redirect: 'follow',
    // keepalive lets small saves/deletes finish even if the user swipes the app closed immediately
    keepalive: bodyStr.length < 60000,
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: bodyStr,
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
        'Sync took too long. Your changes are saved locally and queued to retry.',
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
