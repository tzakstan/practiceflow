import { flushPendingQueue, isMockMode } from './api.js';
import { mountPrivacyGate } from './components/privacyGate.js';
import { openQuickAddSheet, openSettingsSheet, showToast } from './components/sheets.js';
import {
  getFollowUpsDue,
  getPendingPayments,
  initializeData,
  refreshFromBackend,
  setState,
  state,
  subscribe,
} from './store.js';
import { el, formatReadableDate, todayISO } from './utils.js';
import { renderCalendarView } from './views/calendarView.js';
import { renderClientsView } from './views/clientsView.js';
import { renderEnquiriesView } from './views/enquiriesView.js';
import { renderPaymentsView } from './views/paymentsView.js';
import { renderTodayView } from './views/todayView.js';

const appShell = document.getElementById('app-shell');
const pageTitle = document.getElementById('page-title');
const pageSubtitle = document.getElementById('page-subtitle');
const syncPill = document.getElementById('sync-pill');
const syncLabel = document.getElementById('sync-label');
const statusBanners = document.getElementById('status-banners');
const mainContent = document.getElementById('main-content');
const refreshBtn = document.getElementById('refresh-btn');
const lockBtn = document.getElementById('lock-btn');
const settingsBtn = document.getElementById('settings-btn');
const quickAddFab = document.getElementById('quick-add-fab');
const installBtn = document.getElementById('install-btn');
const navItems = Array.from(document.querySelectorAll('.nav-item'));
const enquiriesBadge = document.getElementById('nav-badge-enquiries');
const paymentsBadge = document.getElementById('nav-badge-payments');

const TAB_META = {
  today: { title: 'Today', subtitle: () => formatReadableDate(todayISO()) },
  calendar: { title: 'Calendar', subtitle: () => 'Sessions & enquiry schedule' },
  enquiries: { title: 'Enquiries', subtitle: () => 'Warm leads & follow-ups' },
  clients: { title: 'Clients', subtitle: () => `${state.clients.length} client profiles` },
  payments: { title: 'Payments', subtitle: () => 'INR session fees & receipts' },
};

let unlocked = false;

function render() {
  if (!unlocked) return;

  // Header titles
  const meta = TAB_META[state.activeTab] || TAB_META.today;
  pageTitle.textContent = meta.title;
  pageSubtitle.textContent = meta.subtitle();

  // Sync pill
  const mock = isMockMode();
  syncPill.className = 'sync-pill';
  refreshBtn.classList.toggle('is-spinning', state.syncStatus === 'syncing');

  if (state.syncStatus === 'syncing') {
    syncPill.classList.add('is-syncing');
    syncLabel.textContent = 'Syncing…';
  } else if (state.syncStatus === 'offline') {
    syncPill.classList.add('is-offline');
    syncLabel.textContent = 'Offline';
  } else if (state.syncStatus === 'error') {
    syncPill.classList.add('is-error');
    syncLabel.textContent = 'Sync issue';
  } else {
    syncLabel.textContent = mock ? 'Demo Mode' : 'Synced';
  }

  // Banners
  const banners = [];
  if (state.pendingSyncCount > 0 && state.syncStatus !== 'syncing') {
    banners.push(
      el(
        'div',
        { className: 'banner banner--warn' },
        el(
          'span',
          {},
          `${state.pendingSyncCount} local ${state.pendingSyncCount === 1 ? 'change' : 'changes'} waiting to sync to Google Sheets.`
        ),
        el(
          'button',
          {
            type: 'button',
            className: 'chip-btn',
            onClick: () => refreshFromBackend(),
          },
          'Sync Now'
        )
      )
    );
  } else if (state.syncStatus === 'offline') {
    banners.push(
      el(
        'div',
        { className: 'banner banner--warn' },
        el('span', {}, 'Offline mode — showing your cached schedule & notes.')
      )
    );
  } else if (state.syncStatus === 'error' && state.lastError) {
    banners.push(
      el(
        'div',
        { className: 'banner banner--warn' },
        el('span', {}, state.lastError),
        el(
          'button',
          {
            type: 'button',
            className: 'chip-btn',
            onClick: () => refreshFromBackend(),
          },
          'Retry'
        )
      )
    );
  }
  statusBanners.replaceChildren(...banners);

  // Nav active state & badges
  navItems.forEach((btn) => {
    const active = btn.dataset.tab === state.activeTab;
    btn.classList.toggle('is-active', active);
    if (active) btn.setAttribute('aria-current', 'page');
    else btn.removeAttribute('aria-current');
  });

  const dueCount = getFollowUpsDue().length;
  enquiriesBadge.hidden = dueCount === 0;
  enquiriesBadge.textContent = String(dueCount);

  const pendingPayCount = getPendingPayments().length;
  paymentsBadge.hidden = pendingPayCount === 0;
  paymentsBadge.textContent = String(pendingPayCount);

  // Active view
  let viewNode;
  if (state.activeTab === 'today') viewNode = renderTodayView();
  else if (state.activeTab === 'calendar') viewNode = renderCalendarView();
  else if (state.activeTab === 'enquiries') viewNode = renderEnquiriesView();
  else if (state.activeTab === 'clients') viewNode = renderClientsView();
  else viewNode = renderPaymentsView();

  mainContent.replaceChildren(viewNode);
}

subscribe(render);

// Navigation & Global Actions
navItems.forEach((btn) => {
  btn.addEventListener('click', () => {
    const tab = btn.dataset.tab;
    setState({ activeTab: tab, selectedClientId: tab === 'clients' ? state.selectedClientId : null });
    window.scrollTo({ top: 0, behavior: 'instant' });
  });
});

quickAddFab.addEventListener('click', () => {
  openQuickAddSheet({
    preselectedClientId: state.activeTab === 'clients' ? state.selectedClientId : undefined,
  });
});

refreshBtn.addEventListener('click', async () => {
  await refreshFromBackend();
  if (state.syncStatus === 'idle') showToast('Up to date');
});

settingsBtn.addEventListener('click', () => openSettingsSheet());
syncPill.addEventListener('click', () => openSettingsSheet());

const gate = mountPrivacyGate({
  onUnlock: async () => {
    unlocked = true;
    appShell.hidden = false;
    await initializeData();
    const params = new URLSearchParams(window.location.search);
    if (params.get('view') === 'weekly') {
      setState({ activeTab: 'today', expandedTodayCategory: 'weekly' });
    } else {
      render();
    }
  },
});

lockBtn.addEventListener('click', () => {
  unlocked = false;
  appShell.hidden = true;
  gate.lock();
});

// Online/Offline & background flush listeners
window.addEventListener('online', () => {
  if (unlocked) refreshFromBackend();
});
window.addEventListener('offline', () => {
  if (unlocked) setState({ syncStatus: 'offline' });
});
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden' && unlocked && !isMockMode() && navigator.onLine) {
    flushPendingQueue().catch(() => {});
  }
});

// Service Worker & PWA Auto-Update + Install Prompt
if ('serviceWorker' in navigator) {
  const hadController = Boolean(navigator.serviceWorker.controller);
  let swReloading = false;

  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || swReloading) return;
    swReloading = true;
    showToast('Updating to latest version...');
    setTimeout(() => window.location.reload(), 250);
  });

  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('./sw.js', { updateViaCache: 'none' })
      .then((reg) => {
        reg.update().catch(() => {});
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible' && navigator.onLine) {
            reg.update().catch(() => {});
          }
        });
      })
      .catch((err) => {
        console.warn('SW registration skipped:', err);
      });
  });
}

let deferredInstallPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstallPrompt = e;
  installBtn.hidden = false;
});

installBtn.addEventListener('click', async () => {
  if (!deferredInstallPrompt) return;
  deferredInstallPrompt.prompt();
  await deferredInstallPrompt.userChoice;
  deferredInstallPrompt = null;
  installBtn.hidden = true;
});

window.addEventListener('appinstalled', () => {
  installBtn.hidden = true;
  showToast('Therapist Manager added to Home Screen');
});
