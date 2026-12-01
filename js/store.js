import {
  fetchAllData,
  getPendingQueue,
  isMockMode,
  loadCachedDataset,
  resetMockDb,
  saveCachedDataset,
  syncMutations,
} from './api.js';
import { addDaysISO, generateId, parseDurationMins, parseFeeINR, todayISO } from './utils.js';

const listeners = new Set();
let mutationEpoch = 0;

export const state = {
  enquiries: [],
  clients: [],
  sessions: [],
  payments: [],
  isLoading: true,
  syncStatus: 'idle', // 'idle' | 'syncing' | 'offline' | 'error'
  pendingSyncCount: 0,
  lastError: '',
  lastSyncedAt: null,
  activeTab: 'today',
  expandedTodayCategory: null, // null = all minimised by default; 'sessions' | 'followups' | 'payments'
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

  const resolvedFee = parseFeeINR(feeAmount, client.Standard_Fee || 0);
  const resolvedDuration = parseDurationMins(duration, 60);
  const sessionRecord = {
    Session_ID: generateId('SES'),
    Client_ID: client.Client_ID,
    Client_Name: client.Name,
    Date: date || todayISO(),
    Time: time || '16:00',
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

  const updatedSession = {
    ...session,
    Status: 'Done',
    Duration:
      duration !== undefined
        ? parseDurationMins(duration, parseDurationMins(session.Duration, 60))
        : parseDurationMins(session.Duration, 60),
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

  const updated = {
    ...session,
    Duration:
      duration !== undefined
        ? parseDurationMins(duration, parseDurationMins(session.Duration, 60))
        : parseDurationMins(session.Duration, 60),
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

  const updatedSession = {
    ...session,
    Date: date || session.Date,
    Time: time || session.Time,
    Mode: mode || session.Mode,
    Duration:
      duration !== undefined
        ? parseDurationMins(duration, parseDurationMins(session.Duration, 60))
        : parseDurationMins(session.Duration, 60),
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
