import {
  fetchAllData,
  getPendingQueue,
  isMockMode,
  loadCachedDataset,
  resetMockDb,
  saveCachedDataset,
  syncMutations,
} from './api.js';
import {
  addDaysISO,
  formatReadableTime,
  formatShortDate,
  generateId,
  parseDurationMins,
  parseFeeINR,
  toLocalISODate,
  todayISO,
} from './utils.js';

const listeners = new Set();
let mutationEpoch = 0;

export const state = {
  enquiries: [],
  clients: [],
  sessions: [],
  payments: [],
  receipts: [],
  isLoading: true,
  syncStatus: 'idle', // 'idle' | 'syncing' | 'offline' | 'error'
  pendingSyncCount: 0,
  lastError: '',
  lastSyncedAt: null,
  activeTab: 'today',
  expandedTodayCategory: null, // null = all minimised by default; 'sessions' | 'followups' | 'payments' | 'weekly'
  weeklyOffset: 0,
  calendarYear: null,
  calendarMonth: null,
  selectedCalendarDate: null,
  selectedClientId: null,
  enquiryFilter: 'needs_followup', // 'needs_followup' | 'new' | 'all'
  clientSearch: '',
  paymentFilter: 'pending', // 'pending' | 'paid' | 'all'
};

export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function notify() {
  for (const fn of listeners) fn(state);
}

export function setState(patch) {
  Object.assign(state, patch);
  notify();
}

export async function initializeData({ backgroundRefresh = true } = {}) {
  const cached = loadCachedDataset();
  if (cached) {
    state.enquiries = cached.enquiries || [];
    state.clients = cached.clients || [];
    state.sessions = cached.sessions || [];
    state.payments = cached.payments || [];
    state.receipts = cached.receipts || [];
    state.isLoading = false;
    notify();
  } else {
    state.isLoading = true;
    notify();
  }

  if (!backgroundRefresh && cached) return;

  await refreshFromBackend();
}

export async function refreshFromBackend() {
  state.pendingSyncCount = getPendingQueue().length;
  if (!navigator.onLine && !isMockMode()) {
    setState({ isLoading: false, syncStatus: 'offline', lastError: 'You are offline.' });
    return;
  }

  const startEpoch = mutationEpoch;
  setState({ syncStatus: 'syncing', lastError: '' });
  try {
    const data = await fetchAllData();
    // Guard against stale GET snapshots overwriting an add/edit/delete made while GET was in flight
    if (mutationEpoch !== startEpoch) {
      setState({
        isLoading: false,
        pendingSyncCount: getPendingQueue().length,
      });
      return;
    }
    setState({
      enquiries: data.enquiries,
      clients: data.clients,
      sessions: data.sessions,
      payments: data.payments,
      receipts: data.receipts || [],
      isLoading: false,
      syncStatus: 'idle',
      pendingSyncCount: getPendingQueue().length,
      lastSyncedAt: new Date(),
      lastError: '',
    });
  } catch (err) {
    setState({
      isLoading: false,
      syncStatus: navigator.onLine ? 'error' : 'offline',
      pendingSyncCount: getPendingQueue().length,
      lastError: err.message || 'Sync failed.',
    });
  }
}

export async function resetDemoData() {
  mutationEpoch += 1;
  const fresh = resetMockDb();
  setState({
    enquiries: fresh.enquiries,
    clients: fresh.clients,
    sessions: fresh.sessions,
    payments: fresh.payments,
    receipts: fresh.receipts || [],
    syncStatus: 'idle',
    pendingSyncCount: 0,
    lastError: '',
  });
}

// ==========================================================================
// Optimistic Mutations (UI updates instantly, syncs in background)
// ==========================================================================

async function commitOptimistic(applyLocal, operations) {
  mutationEpoch += 1;
  applyLocal();
  saveCachedDataset({
    enquiries: state.enquiries,
    clients: state.clients,
    sessions: state.sessions,
    payments: state.payments,
    receipts: state.receipts,
  });
  setState({
    syncStatus: 'syncing',
    pendingSyncCount: getPendingQueue().length + (isMockMode() ? 0 : operations.length),
    lastError: '',
  });

  try {
    await syncMutations(operations);
    setState({
      syncStatus: 'idle',
      pendingSyncCount: getPendingQueue().length,
      lastSyncedAt: new Date(),
      lastError: '',
    });
    return { ok: true };
  } catch (err) {
    setState({
      syncStatus: navigator.onLine ? 'error' : 'offline',
      pendingSyncCount: getPendingQueue().length,
      lastError: err.message || 'Could not sync change.',
    });
    return { ok: false, error: err.message };
  }
}

export async function addEnquiry({ name, phone, briefConcern, followUpDate, notes = '', notifyBefore = 'morning' }) {
  const record = {
    Enquiry_ID: generateId('ENQ'),
    Date: todayISO(),
    Name: name.trim(),
    Phone: phone.trim(),
    Brief_Concern: briefConcern.trim(),
    Status: 'New',
    FollowUp_Date: followUpDate || addDaysISO(1),
    Notes: notes.trim(),
    Notify_Before: notifyBefore || 'morning',
  };

  return commitOptimistic(
    () => {
      state.enquiries = [record, ...state.enquiries];
    },
    [{ entity: 'enquiries', type: 'upsert', idField: 'Enquiry_ID', record }]
  ).then((res) => ({ ...res, record }));
}

export async function updateEnquiry(enquiryId, patch) {
  const existing = state.enquiries.find((e) => e.Enquiry_ID === enquiryId);
  if (!existing) return { ok: false, error: 'Enquiry not found' };
  const updated = { ...existing, ...patch };

  return commitOptimistic(
    () => {
      state.enquiries = state.enquiries.map((e) =>
        e.Enquiry_ID === enquiryId ? updated : e
      );
    },
    [{ entity: 'enquiries', type: 'upsert', idField: 'Enquiry_ID', record: updated }]
  );
}

/**
 * Converts an Enquiry into a Client with flexible INR Standard_Fee,
 * updates Enquiry Status -> Converted, and returns the new Client record.
 */
export async function convertEnquiryToClient(enquiryId, { standardFee, ageGender = '', intakeSummary } = {}) {
  const enq = state.enquiries.find((e) => e.Enquiry_ID === enquiryId);
  if (!enq) return { ok: false, error: 'Enquiry not found' };

  const clientRecord = {
    Client_ID: generateId('CL'),
    Name: enq.Name,
    Phone: enq.Phone,
    Age_Gender: ageGender.trim(),
    Intake_Summary: (intakeSummary ?? enq.Brief_Concern ?? '').trim(),
    Standard_Fee: parseFeeINR(standardFee, 0),
    Status: 'Active',
    Created_Date: todayISO(),
  };

  const updatedEnquiry = { ...enq, Status: 'Converted' };

  const res = await commitOptimistic(
    () => {
      state.clients = [clientRecord, ...state.clients];
      state.enquiries = state.enquiries.map((e) =>
        e.Enquiry_ID === enquiryId ? updatedEnquiry : e
      );
    },
    [
      { entity: 'clients', type: 'upsert', idField: 'Client_ID', record: clientRecord },
      { entity: 'enquiries', type: 'upsert', idField: 'Enquiry_ID', record: updatedEnquiry },
    ]
  );

  return { ...res, client: clientRecord };
}

export async function addClient({
  name,
  phone,
  ageGender = '',
  standardFee = 0,
  status = 'Active',
  intakeSummary = '',
}) {
  const clientRecord = {
    Client_ID: generateId('CL'),
    Name: name.trim(),
    Phone: phone.trim(),
    Age_Gender: ageGender.trim(),
    Intake_Summary: intakeSummary.trim(),
    Standard_Fee: parseFeeINR(standardFee, 0),
    Status: status || 'Active',
    Created_Date: todayISO(),
  };

  const res = await commitOptimistic(
    () => {
      state.clients = [clientRecord, ...state.clients];
    },
    [{ entity: 'clients', type: 'upsert', idField: 'Client_ID', record: clientRecord }]
  );

  return { ...res, client: clientRecord };
}

export async function updateClient(clientId, patch) {
  const existing = state.clients.find((c) => c.Client_ID === clientId);
  if (!existing) return { ok: false, error: 'Client not found' };
  const updated = {
    ...existing,
    ...patch,
    Standard_Fee:
      patch.Standard_Fee !== undefined
        ? parseFeeINR(patch.Standard_Fee, existing.Standard_Fee)
        : existing.Standard_Fee,
  };

  return commitOptimistic(
    () => {
      state.clients = state.clients.map((c) => (c.Client_ID === clientId ? updated : c));
    },
    [{ entity: 'clients', type: 'upsert', idField: 'Client_ID', record: updated }]
  );
}

/**
 * Books a session and creates a linked Pending Payment record with the flexible INR fee.
 */
function parseSessionIntervalMs(dateStr, timeStr, durationMins = 60) {
  const dm = String(dateStr || '')
    .trim()
    .match(/^(\d{4})-(\d{2})-(\d{2})/);
  const tm = String(timeStr || '')
    .trim()
    .match(/^(\d{1,2}):(\d{2})/);
  if (!dm || !tm) return null;
  const year = Number(dm[1]);
  const month = Number(dm[2]) - 1;
  const day = Number(dm[3]);
  const hours = Number(tm[1]);
  const mins = Number(tm[2]);
  if (hours > 23 || mins > 59) return null;
  const startMs = new Date(year, month, day, hours, mins, 0, 0).getTime();
  if (!Number.isFinite(startMs)) return null;
  const dur = parseDurationMins(durationMins, 60);
  return { startMs, endMs: startMs + dur * 60000, duration: dur };
}

export function findSessionOverlap({ date, time, duration = 60, excludeSessionId = null }) {
  const candidate = parseSessionIntervalMs(date, time, duration);
  if (!candidate) return null;

  const matches = [];
  for (const s of state.sessions) {
    if (excludeSessionId && s.Session_ID === excludeSessionId) continue;
    if (s.Status === 'Cancelled' || s.Status === 'No-Show') continue;
    const existing = parseSessionIntervalMs(s.Date, s.Time, s.Duration);
    if (!existing) continue;
    if (candidate.startMs < existing.endMs && existing.startMs < candidate.endMs) {
      matches.push({ session: s, startMs: existing.startMs });
    }
  }
  if (!matches.length) return null;
  matches.sort((a, b) => a.startMs - b.startMs);
  return matches[0].session;
}

export function formatSessionEndTime(timeStr, durationMins = 60) {
  const tm = String(timeStr || '')
    .trim()
    .match(/^(\d{1,2}):(\d{2})/);
  if (!tm) return '';
  const totalMins = (Number(tm[1]) * 60 + Number(tm[2]) + parseDurationMins(durationMins, 60)) % 1440;
  const hh = String(Math.floor(totalMins / 60)).padStart(2, '0');
  const mm = String(totalMins % 60).padStart(2, '0');
  return formatReadableTime(`${hh}:${mm}`);
}

export function formatOverlapMessage(conflict) {
  if (!conflict) return '';
  const dur = parseDurationMins(conflict.Duration, 60);
  const startLabel = formatReadableTime(conflict.Time);
  const endLabel = formatSessionEndTime(conflict.Time, dur);
  const range = endLabel ? `${startLabel} – ${endLabel}` : startLabel;
  return `Overlaps with ${conflict.Client_Name} (${range}, ${dur} mins)`;
}

export function findNextAvailableTimeSlot({
  date,
  startAfterTime = '09:00',
  duration = 60,
  excludeSessionId = null,
}) {
  const targetDate = date || todayISO();
  const dur = parseDurationMins(duration, 60);
  const tm = String(startAfterTime || '09:00')
    .trim()
    .match(/^(\d{1,2}):(\d{2})/);
  let cursorMins = tm ? Number(tm[1]) * 60 + Number(tm[2]) : 9 * 60;
  const latestStartMins = 22 * 60;

  while (cursorMins <= latestStartMins) {
    const hh = String(Math.floor(cursorMins / 60)).padStart(2, '0');
    const mm = String(cursorMins % 60).padStart(2, '0');
    const timeCandidate = `${hh}:${mm}`;
    const conflict = findSessionOverlap({
      date: targetDate,
      time: timeCandidate,
      duration: dur,
      excludeSessionId,
    });
    if (!conflict) return timeCandidate;

    const conflictRange = parseSessionIntervalMs(conflict.Date, conflict.Time, conflict.Duration);
    const candRange = parseSessionIntervalMs(targetDate, timeCandidate, dur);
    if (conflictRange && candRange && conflictRange.endMs > candRange.startMs) {
      const deltaMins = Math.ceil((conflictRange.endMs - candRange.startMs) / 60000);
      cursorMins += Math.max(15, deltaMins);
    } else {
      cursorMins += 15;
    }
  }
  return null;
}

export async function bookSession({
  clientId,
  date,
  time,
  mode,
  feeAmount,
  duration = 60,
  notifyBefore = '30',
}) {
  const client = state.clients.find((c) => c.Client_ID === clientId);
  if (!client) return { ok: false, error: 'Please select a client' };

  const resolvedDate = date || todayISO();
  const resolvedTime = time || '16:00';
  const resolvedFee = parseFeeINR(feeAmount, client.Standard_Fee || 0);
  const resolvedDuration = parseDurationMins(duration, 60);

  const conflict = findSessionOverlap({
    date: resolvedDate,
    time: resolvedTime,
    duration: resolvedDuration,
  });
  if (conflict) {
    return { ok: false, error: formatOverlapMessage(conflict), conflict };
  }

  const sessionRecord = {
    Session_ID: generateId('SES'),
    Client_ID: client.Client_ID,
    Client_Name: client.Name,
    Date: resolvedDate,
    Time: resolvedTime,
    Mode: mode || 'Online',
    Status: 'Scheduled',
    Session_Notes: '',
    Next_Steps: '',
    Duration: resolvedDuration,
    Notify_Before: String(notifyBefore ?? '30'),
  };

  const paymentRecord = {
    Payment_ID: generateId('PAY'),
    Session_ID: sessionRecord.Session_ID,
    Client_ID: client.Client_ID,
    Client_Name: client.Name,
    Amount: resolvedFee,
    Status: 'Pending',
    Payment_Mode: '',
    Paid_Date: '',
  };

  const res = await commitOptimistic(
    () => {
      state.sessions = [sessionRecord, ...state.sessions];
      state.payments = [paymentRecord, ...state.payments];
    },
    [
      { entity: 'sessions', type: 'upsert', idField: 'Session_ID', record: sessionRecord },
      { entity: 'payments', type: 'upsert', idField: 'Payment_ID', record: paymentRecord },
    ]
  );

  return { ...res, session: sessionRecord, payment: paymentRecord };
}

/**
 * Crucial "Mark Done" micro-interaction:
 * Updates session Status/Notes/Next_Steps AND updates/creates the linked Payment record
 * with flexible INR amount + Paid (UPI/Cash/Bank) or Pending status.
 */
export async function markSessionDone(
  sessionId,
  { paymentChoice, amount, duration, sessionNotes, nextSteps }
) {
  const session = state.sessions.find((s) => s.Session_ID === sessionId);
  if (!session) return { ok: false, error: 'Session not found' };

  const client = state.clients.find((c) => c.Client_ID === session.Client_ID);
  const existingPayment = state.payments.find((p) => p.Session_ID === sessionId);

  const finalAmount = parseFeeINR(
    amount,
    existingPayment ? existingPayment.Amount : client?.Standard_Fee || 0
  );

  const existingDuration = parseDurationMins(session.Duration, 60);
  const resolvedDuration =
    duration !== undefined ? parseDurationMins(duration, existingDuration) : existingDuration;

  if (resolvedDuration > existingDuration) {
    const conflict = findSessionOverlap({
      date: session.Date,
      time: session.Time,
      duration: resolvedDuration,
      excludeSessionId: sessionId,
    });
    if (conflict) {
      return { ok: false, error: formatOverlapMessage(conflict), conflict };
    }
  }

  const updatedSession = {
    ...session,
    Status: 'Done',
    Duration: resolvedDuration,
    Session_Notes: (sessionNotes ?? session.Session_Notes ?? '').trim(),
    Next_Steps: (nextSteps ?? session.Next_Steps ?? '').trim(),
  };

  const isPaid = paymentChoice && paymentChoice !== 'Pending';
  const paymentRecord = existingPayment
    ? {
        ...existingPayment,
        Amount: finalAmount,
        Status: isPaid ? 'Paid' : 'Pending',
        Payment_Mode: isPaid ? paymentChoice : '',
        Paid_Date: isPaid ? todayISO() : '',
      }
    : {
        Payment_ID: generateId('PAY'),
        Session_ID: session.Session_ID,
        Client_ID: session.Client_ID,
        Client_Name: session.Client_Name,
        Amount: finalAmount,
        Status: isPaid ? 'Paid' : 'Pending',
        Payment_Mode: isPaid ? paymentChoice : '',
        Paid_Date: isPaid ? todayISO() : '',
      };

  return commitOptimistic(
    () => {
      state.sessions = state.sessions.map((s) =>
        s.Session_ID === sessionId ? updatedSession : s
      );
      if (existingPayment) {
        state.payments = state.payments.map((p) =>
          p.Payment_ID === existingPayment.Payment_ID ? paymentRecord : p
        );
      } else {
        state.payments = [paymentRecord, ...state.payments];
      }
    },
    [
      { entity: 'sessions', type: 'upsert', idField: 'Session_ID', record: updatedSession },
      { entity: 'payments', type: 'upsert', idField: 'Payment_ID', record: paymentRecord },
    ]
  );
}

export async function updateSessionNotes(sessionId, { sessionNotes, nextSteps, duration, notifyBefore }) {
  const session = state.sessions.find((s) => s.Session_ID === sessionId);
  if (!session) return { ok: false, error: 'Session not found' };

  const existingDuration = parseDurationMins(session.Duration, 60);
  const resolvedDuration =
    duration !== undefined ? parseDurationMins(duration, existingDuration) : existingDuration;

  if (resolvedDuration > existingDuration) {
    const conflict = findSessionOverlap({
      date: session.Date,
      time: session.Time,
      duration: resolvedDuration,
      excludeSessionId: sessionId,
    });
    if (conflict) {
      return { ok: false, error: formatOverlapMessage(conflict), conflict };
    }
  }

  const updated = {
    ...session,
    Duration: resolvedDuration,
    Notify_Before:
      notifyBefore !== undefined ? String(notifyBefore) : session.Notify_Before ?? '30',
    Session_Notes: (sessionNotes ?? '').trim(),
    Next_Steps: (nextSteps ?? '').trim(),
  };

  return commitOptimistic(
    () => {
      state.sessions = state.sessions.map((s) => (s.Session_ID === sessionId ? updated : s));
    },
    [{ entity: 'sessions', type: 'upsert', idField: 'Session_ID', record: updated }]
  );
}

export async function rescheduleSession(
  sessionId,
  { date, time, mode, duration, feeAmount, notifyBefore }
) {
  const session = state.sessions.find((s) => s.Session_ID === sessionId);
  if (!session) return { ok: false, error: 'Session not found' };

  const resolvedDate = date || session.Date;
  const resolvedTime = time || session.Time;
  const resolvedDuration =
    duration !== undefined
      ? parseDurationMins(duration, parseDurationMins(session.Duration, 60))
      : parseDurationMins(session.Duration, 60);

  const conflict = findSessionOverlap({
    date: resolvedDate,
    time: resolvedTime,
    duration: resolvedDuration,
    excludeSessionId: sessionId,
  });
  if (conflict) {
    return { ok: false, error: formatOverlapMessage(conflict), conflict };
  }

  const updatedSession = {
    ...session,
    Date: resolvedDate,
    Time: resolvedTime,
    Mode: mode || session.Mode,
    Duration: resolvedDuration,
    Notify_Before:
      notifyBefore !== undefined ? String(notifyBefore) : session.Notify_Before ?? '30',
  };

  const existingPayment = state.payments.find((p) => p.Session_ID === sessionId);
  const ops = [{ entity: 'sessions', type: 'upsert', idField: 'Session_ID', record: updatedSession }];

  let updatedPayment = null;
  if (existingPayment && existingPayment.Status !== 'Paid' && feeAmount !== undefined) {
    updatedPayment = {
      ...existingPayment,
      Amount: parseFeeINR(feeAmount, existingPayment.Amount),
    };
    ops.push({ entity: 'payments', type: 'upsert', idField: 'Payment_ID', record: updatedPayment });
  }

  return commitOptimistic(
    () => {
      state.sessions = state.sessions.map((s) =>
        s.Session_ID === sessionId ? updatedSession : s
      );
      if (updatedPayment) {
        state.payments = state.payments.map((p) =>
          p.Payment_ID === updatedPayment.Payment_ID ? updatedPayment : p
        );
      }
    },
    ops
  );
}

export async function markPaymentPaid(paymentId, mode, adjustedAmount) {
  const existing = state.payments.find((p) => p.Payment_ID === paymentId);
  if (!existing) return { ok: false, error: 'Payment not found' };

  const updated = {
    ...existing,
    Amount: adjustedAmount !== undefined ? parseFeeINR(adjustedAmount, existing.Amount) : existing.Amount,
    Status: 'Paid',
    Payment_Mode: mode || 'UPI',
    Paid_Date: todayISO(),
  };

  return commitOptimistic(
    () => {
      state.payments = state.payments.map((p) => (p.Payment_ID === paymentId ? updated : p));
    },
    [{ entity: 'payments', type: 'upsert', idField: 'Payment_ID', record: updated }]
  );
}

export async function deleteEnquiry(enquiryId) {
  const existing = state.enquiries.find((e) => e.Enquiry_ID === enquiryId);
  if (!existing) return { ok: false, error: 'Enquiry not found' };

  return commitOptimistic(
    () => {
      state.enquiries = state.enquiries.filter((e) => e.Enquiry_ID !== enquiryId);
    },
    [{ entity: 'enquiries', type: 'delete', idField: 'Enquiry_ID', record: { Enquiry_ID: enquiryId } }]
  );
}

export async function deleteSession(sessionId) {
  const existing = state.sessions.find((s) => s.Session_ID === sessionId);
  if (!existing) return { ok: false, error: 'Session not found' };

  const linkedPayments = state.payments.filter((p) => p.Session_ID === sessionId);
  const ops = [
    { entity: 'sessions', type: 'delete', idField: 'Session_ID', record: { Session_ID: sessionId } },
    ...linkedPayments.map((p) => ({
      entity: 'payments',
      type: 'delete',
      idField: 'Payment_ID',
      record: { Payment_ID: p.Payment_ID },
    })),
  ];

  return commitOptimistic(
    () => {
      state.sessions = state.sessions.filter((s) => s.Session_ID !== sessionId);
      state.payments = state.payments.filter((p) => p.Session_ID !== sessionId);
    },
    ops
  );
}

export async function deleteClient(clientId) {
  const existing = state.clients.find((c) => c.Client_ID === clientId);
  if (!existing) return { ok: false, error: 'Client not found' };

  const clientSessions = state.sessions.filter((s) => s.Client_ID === clientId);
  const clientPayments = state.payments.filter((p) => p.Client_ID === clientId);
  const ops = [
    { entity: 'clients', type: 'delete', idField: 'Client_ID', record: { Client_ID: clientId } },
    ...clientSessions.map((s) => ({
      entity: 'sessions',
      type: 'delete',
      idField: 'Session_ID',
      record: { Session_ID: s.Session_ID },
    })),
    ...clientPayments.map((p) => ({
      entity: 'payments',
      type: 'delete',
      idField: 'Payment_ID',
      record: { Payment_ID: p.Payment_ID },
    })),
  ];

  return commitOptimistic(
    () => {
      state.clients = state.clients.filter((c) => c.Client_ID !== clientId);
      state.sessions = state.sessions.filter((s) => s.Client_ID !== clientId);
      state.payments = state.payments.filter((p) => p.Client_ID !== clientId);
      if (state.selectedClientId === clientId) state.selectedClientId = null;
    },
    ops
  );
}

// ==========================================================================
// Selectors
// ==========================================================================

export function getTodaysSessions() {
  const today = todayISO();
  return state.sessions
    .filter((s) => s.Date === today && s.Status !== 'Cancelled')
    .slice()
    .sort((a, b) => String(a.Time || '').localeCompare(String(b.Time || '')));
}

export function getFollowUpsDue() {
  const today = todayISO();
  return state.enquiries
    .filter(
      (e) =>
        (e.Status === 'New' || e.Status === 'Contacted') &&
        e.FollowUp_Date &&
        e.FollowUp_Date <= today
    )
    .slice()
    .sort((a, b) => String(a.FollowUp_Date).localeCompare(String(b.FollowUp_Date)));
}

export function getPendingPayments() {
  // Show payments for sessions that are already Done OR occurred on/before today (hide future unheld bookings if desired, or show Pending for held/today sessions)
  // Actually: show Pending payments whose session is Done OR session Date <= today, plus any standalone Pending payment!
  const sessionById = new Map(state.sessions.map((s) => [s.Session_ID, s]));
  const today = todayISO();

  return state.payments
    .filter((p) => {
      if (p.Status !== 'Pending') return false;
      const ses = sessionById.get(p.Session_ID);
      if (!ses) return true;
      if (ses.Status === 'Cancelled') return false;
      return ses.Status === 'Done' || ses.Date <= today;
    })
    .slice();
}

export function getClientById(clientId) {
  return state.clients.find((c) => c.Client_ID === clientId) || null;
}

export function getClientPendingBillItems(clientId) {
  const sessionById = new Map(state.sessions.map((s) => [s.Session_ID, s]));
  const today = todayISO();

  return state.payments
    .filter((p) => {
      if (p.Client_ID !== clientId || p.Status !== 'Pending') return false;
      const ses = sessionById.get(p.Session_ID);
      if (!ses) return true;
      if (ses.Status === 'Cancelled') return false;
      return ses.Status === 'Done' || ses.Date <= today;
    })
    .map((p) => {
      const ses = sessionById.get(p.Session_ID);
      return {
        paymentId: p.Payment_ID,
        sessionId: p.Session_ID,
        date: ses ? ses.Date : '',
        time: ses ? ses.Time : '',
        mode: ses ? ses.Mode : '',
        duration: parseDurationMins(ses?.Duration, 60),
        amount: Number(p.Amount) || 0,
      };
    })
    .sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));
}

export function getClientStats(clientId) {
  const sessions = state.sessions
    .filter((s) => s.Client_ID === clientId && s.Status !== 'Cancelled')
    .slice()
    .sort((a, b) => {
      const dateCmp = String(b.Date || '').localeCompare(String(a.Date || ''));
      if (dateCmp !== 0) return dateCmp;
      return String(b.Time || '').localeCompare(String(a.Time || ''));
    });

  const paymentsBySession = new Map();
  let balanceDue = 0;

  for (const p of state.payments) {
    if (p.Client_ID !== clientId) continue;
    paymentsBySession.set(p.Session_ID, p);
    const ses = sessions.find((s) => s.Session_ID === p.Session_ID);
    if (p.Status === 'Pending' && (!ses || ses.Status === 'Done' || ses.Date <= todayISO())) {
      balanceDue += Number(p.Amount) || 0;
    }
  }

  const today = todayISO();
  const client = getClientById(clientId);
  const hasUpcomingSession = sessions.some((s) => s.Status === 'Scheduled' && s.Date >= today);
  let daysSinceLastSession = null;
  if (sessions.length && sessions[0].Date) {
    const diffMs = new Date(`${today}T00:00:00`) - new Date(`${sessions[0].Date}T00:00:00`);
    daysSinceLastSession = Math.max(0, Math.round(diffMs / 86400000));
  }
  const needsCheckIn = Boolean(
    client &&
      client.Status === 'Active' &&
      !hasUpcomingSession &&
      daysSinceLastSession !== null &&
      daysSinceLastSession >= 21
  );

  return {
    totalSessions: sessions.length,
    completedSessions: sessions.filter((s) => s.Status === 'Done').length,
    balanceDue,
    sessions,
    paymentsBySession,
    daysSinceLastSession,
    needsCheckIn,
  };
}

export function getWeeklyOverview(offsetWeeks = 0) {
  const now = new Date();
  const base = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offsetWeeks * 7);
  // Monday-start week (Mon=1..Sun=7)
  const jsDay = base.getDay();
  const isoDay = jsDay === 0 ? 7 : jsDay;
  const monDate = new Date(base.getFullYear(), base.getMonth(), base.getDate() - (isoDay - 1));
  const sunDate = new Date(monDate.getFullYear(), monDate.getMonth(), monDate.getDate() + 6);

  const weekStart = toLocalISODate(monDate);
  const weekEnd = toLocalISODate(sunDate);
  const weekLabel = `${formatShortDate(weekStart)} – ${formatShortDate(weekEnd)}, ${sunDate.getFullYear()}`;
  const today = todayISO();

  const paymentBySession = new Map(state.payments.map((p) => [p.Session_ID, p]));

  const sessionsConducted = state.sessions
    .filter((s) => s.Status === 'Done' && s.Date >= weekStart && s.Date <= weekEnd)
    .slice()
    .sort((a, b) => String(a.Date).localeCompare(String(b.Date)) || String(a.Time).localeCompare(String(b.Time)))
    .map((s) => {
      const pay = paymentBySession.get(s.Session_ID);
      return {
        ...s,
        durationMins: parseDurationMins(s.Duration, 60),
        amount: pay ? Number(pay.Amount) || 0 : 0,
        paymentStatus: pay ? pay.Status : 'Pending',
      };
    });

  const sessionsScheduled = state.sessions.filter(
    (s) => s.Status === 'Scheduled' && s.Date >= weekStart && s.Date <= weekEnd
  );

  const totalMinutes = sessionsConducted.reduce((sum, s) => sum + s.durationMins, 0);
  const billedINR = sessionsConducted.reduce((sum, s) => sum + s.amount, 0);
  const collectedINR = state.payments
    .filter((p) => p.Status === 'Paid' && p.Paid_Date >= weekStart && p.Paid_Date <= weekEnd)
    .reduce((sum, p) => sum + (Number(p.Amount) || 0), 0);

  const leadsReceived = state.enquiries.filter(
    (e) => e.Date >= weekStart && e.Date <= weekEnd
  );

  const convertedEnquiries = state.enquiries.filter(
    (e) => e.Status === 'Converted' && e.Date >= weekStart && e.Date <= weekEnd
  );
  const newClientsInWeek = state.clients.filter(
    (c) => c.Created_Date >= weekStart && c.Created_Date <= weekEnd
  );

  const contactedEnquiries = state.enquiries.filter(
    (e) =>
      e.Status === 'Contacted' &&
      ((e.Date >= weekStart && e.Date <= weekEnd) ||
        (e.FollowUp_Date >= weekStart && e.FollowUp_Date <= weekEnd))
  );

  // Unique active clients seen or communicated with this week
  const clientsContactedMap = new Map();
  for (const s of sessionsConducted) {
    clientsContactedMap.set(s.Client_ID, {
      id: s.Client_ID,
      name: s.Client_Name,
      kind: 'Session Conducted',
      date: s.Date,
    });
  }
  for (const e of contactedEnquiries) {
    clientsContactedMap.set(e.Enquiry_ID, {
      id: e.Enquiry_ID,
      name: e.Name,
      kind: 'Enquiry Contacted',
      date: e.FollowUp_Date || e.Date,
      phone: e.Phone,
    });
  }

  // Dormant clients (Active clients with no upcoming session & >= 21 days since last session, or never seen in 21+ days)
  const dormantClients = [];
  for (const c of state.clients) {
    if (c.Status !== 'Active') continue;
    const stats = getClientStats(c.Client_ID);
    const hasUpcoming = stats.sessions.some((s) => s.Status === 'Scheduled' && s.Date >= today);
    if (hasUpcoming) continue;

    let gapDays = stats.daysSinceLastSession;
    let lastDate = stats.sessions[0]?.Date || '';
    if (gapDays === null && c.Created_Date) {
      const diffMs = new Date(`${today}T00:00:00`) - new Date(`${c.Created_Date}T00:00:00`);
      gapDays = Math.max(0, Math.round(diffMs / 86400000));
      lastDate = c.Created_Date;
    }

    if (gapDays !== null && gapDays >= 21) {
      dormantClients.push({
        client: c,
        gapDays,
        lastDate,
        balanceDue: stats.balanceDue,
      });
    }
  }
  dormantClients.sort((a, b) => b.gapDays - a.gapDays);

  return {
    offsetWeeks,
    weekStart,
    weekEnd,
    weekLabel,
    sessionsConducted,
    sessionsScheduled,
    totalMinutes,
    billedINR,
    collectedINR,
    leadsReceived,
    convertedEnquiries,
    newClientsInWeek,
    contactedEnquiries,
    clientsContactedList: Array.from(clientsContactedMap.values()),
    dormantClients,
  };
}

export function getReceiptByPaymentId(paymentId) {
  if (!paymentId) return null;
  return state.receipts.find((r) => r.Payment_ID === paymentId) || null;
}

export function generateNextReceiptNo(issueDate) {
  const yearMatch = String(issueDate || '').match(/^(\d{4})/);
  const year = yearMatch ? yearMatch[1] : String(new Date().getFullYear());
  const rx = new RegExp(`^REC-${year}-(\\d+)$`, 'i');
  let maxSeq = 0;
  for (const r of state.receipts) {
    const m = String(r.Receipt_No || '').trim().match(rx);
    if (m) {
      const seq = Number(m[1]);
      if (Number.isFinite(seq) && seq > maxSeq) maxSeq = seq;
    }
  }
  return `REC-${year}-${String(maxSeq + 1).padStart(3, '0')}`;
}

export function parseReceiptLineItems(receipt) {
  if (!receipt) return [];
  let rawItems = receipt.Line_Items;
  if (typeof rawItems === 'string' && rawItems.trim()) {
    try {
      rawItems = JSON.parse(rawItems);
    } catch {
      rawItems = null;
    }
  }
  if (Array.isArray(rawItems) && rawItems.length) {
    return rawItems.map((it) => ({
      date: String(it.date || receipt.Session_Date || receipt.Issue_Date || todayISO()),
      description: String(it.description || 'Individual Counselling (60m)').trim(),
      sessions: Math.max(1, parseInt(it.sessions, 10) || 1),
      amount: parseFeeINR(it.amount, 0),
    }));
  }
  return [
    {
      date: receipt.Session_Date || receipt.Issue_Date || todayISO(),
      description: String(receipt.Description || 'Individual Counselling (60m)').trim(),
      sessions: Math.max(1, parseInt(receipt.Sessions_Count, 10) || 1),
      amount: parseFeeINR(receipt.Amount, 0),
    },
  ];
}

export async function createOrUpdateReceipt(payload) {
  const paymentId = String(payload?.Payment_ID || '').trim();
  const receiptId = String(payload?.Receipt_ID || '').trim();

  let existing = null;
  if (receiptId) {
    existing = state.receipts.find((r) => r.Receipt_ID === receiptId) || null;
  } else if (paymentId) {
    existing = getReceiptByPaymentId(paymentId);
  }

  const nowIso = new Date().toISOString();
  const cleanMode = String(payload?.Payment_Mode || 'UPI').trim() || 'UPI';
  const cleanRef = String(payload?.Reference_ID || '').trim();
  const cleanClientName = String(payload?.Client_Name || existing?.Client_Name || '').trim();

  if (!cleanClientName) {
    return { ok: false, error: 'Client name is required for a receipt.' };
  }

  let rawItems = payload?.Line_Items;
  if (typeof rawItems === 'string' && rawItems.trim()) {
    try {
      rawItems = JSON.parse(rawItems);
    } catch {
      rawItems = null;
    }
  }
  const hasItems = Array.isArray(rawItems) && rawItems.length > 0;
  const cleanItems = hasItems
    ? rawItems
        .map((it) => ({
          date: String(it.date || payload?.Session_Date || payload?.Issue_Date || todayISO()),
          description: String(it.description || 'Individual Counselling (60m)').trim(),
          sessions: Math.max(1, parseInt(it.sessions, 10) || 1),
          amount: parseFeeINR(it.amount, 0),
        }))
        .sort((a, b) => String(a.date).localeCompare(String(b.date)))
    : null;

  const safeCount = cleanItems
    ? cleanItems.reduce((sum, it) => sum + it.sessions, 0)
    : Math.max(1, parseInt(payload?.Sessions_Count, 10) || 1);

  const computedAmount = cleanItems
    ? cleanItems.reduce((sum, it) => sum + it.amount, 0)
    : parseFeeINR(payload?.Amount, existing?.Amount || 0);

  const firstSessionDate = cleanItems
    ? cleanItems[0].date
    : payload?.Session_Date || existing?.Session_Date || todayISO();

  const summaryDesc = cleanItems
    ? cleanItems.length === 1
      ? cleanItems[0].description
      : `${safeCount} Counselling Sessions`
    : String(payload?.Description || 'Individual Counselling (60m)').trim();

  const lineItemsJson = cleanItems ? JSON.stringify(cleanItems) : existing?.Line_Items || '';

  let record;
  if (existing) {
    const isStandalone = !existing.Payment_ID;
    record = {
      ...existing,
      ...(isStandalone
        ? {
            Client_ID: payload.Client_ID !== undefined ? String(payload.Client_ID || '') : existing.Client_ID,
            Client_Name: cleanClientName,
            Session_Date: firstSessionDate,
            Issue_Date: payload.Issue_Date || existing.Issue_Date || todayISO(),
            Amount: computedAmount,
          }
        : {}),
      Description: summaryDesc,
      Sessions_Count: safeCount,
      Payment_Mode: cleanMode,
      Reference_ID: cleanRef,
      Line_Items: lineItemsJson,
    };
  } else {
    const issueDate = payload?.Issue_Date || todayISO();
    record = {
      Receipt_ID: generateId('RCT'),
      Receipt_No: generateNextReceiptNo(issueDate),
      Issue_Date: issueDate,
      Payment_ID: paymentId,
      Session_ID: payload?.Session_ID || '',
      Client_ID: payload?.Client_ID || '',
      Client_Name: cleanClientName,
      Session_Date: firstSessionDate,
      Description: summaryDesc,
      Sessions_Count: safeCount,
      Amount: computedAmount,
      Payment_Mode: cleanMode,
      Reference_ID: cleanRef,
      Created_At: nowIso,
      Line_Items: lineItemsJson,
    };
  }

  const res = await commitOptimistic(
    () => {
      if (existing) {
        state.receipts = state.receipts.map((r) =>
          r.Receipt_ID === existing.Receipt_ID ? record : r
        );
      } else {
        state.receipts = [record, ...state.receipts];
      }
    },
    [{ entity: 'receipts', type: 'upsert', idField: 'Receipt_ID', record }]
  );

  return { ...res, receipt: record, isNew: !existing };
}

export async function deleteReceipt(receiptId) {
  const existing = state.receipts.find((r) => r.Receipt_ID === receiptId);
  if (!existing) return { ok: false, error: 'Receipt not found' };

  return commitOptimistic(
    () => {
      state.receipts = state.receipts.filter((r) => r.Receipt_ID !== receiptId);
    },
    [{ entity: 'receipts', type: 'delete', idField: 'Receipt_ID', record: { Receipt_ID: receiptId } }]
  );
}

export async function saveWeeklyReportToSheets(overview) {
  if (isMockMode()) {
    return {
      ok: false,
      error: 'Demo Mode is active. Switch to Live Google Sheets in Settings to save to the Weekly_Reports tab.',
    };
  }

  const record = {
    Report_ID: `WK-${overview.weekStart}`,
    Week_Range: `${overview.weekStart} to ${overview.weekEnd}`,
    Generated_At: new Date().toISOString().slice(0, 16).replace('T', ' '),
    Sessions_Conducted: overview.sessionsConducted.length,
    Leads_Received: overview.leadsReceived.length,
    Clients_Converted: Math.max(overview.convertedEnquiries.length, overview.newClientsInWeek.length),
    Clients_Contacted: overview.clientsContactedList.length,
    Dormant_Clients_Count: overview.dormantClients.length,
    Dormant_Client_Names: overview.dormantClients.map((d) => `${d.client.Name} (${d.gapDays}d)`).join(', '),
    Revenue_INR: overview.billedINR,
  };

  return syncMutations([
    { entity: 'weeklyReports', type: 'upsert', idField: 'Report_ID', record },
  ]);
}
