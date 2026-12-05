import { isMockMode } from './api.js';
import { loadSettings } from './config.js';
import { el, svgIcon } from './utils.js';

const DISMISS_BANNER_KEY = 'practiceflow_notify_banner_dismissed';

const BELL_ICON = `
  <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/>
  <path d="M13.73 21a2 2 0 0 1-3.46 0"/>
`;

export function isIOS() {
  return /iphone|ipad|ipod/i.test(navigator.userAgent);
}

export function isStandalone() {
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    window.navigator.standalone === true
  );
}

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const output = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) {
    output[i] = raw.charCodeAt(i);
  }
  return output;
}

async function fetchPushConfig() {
  if (isMockMode()) return { enabled: false, publicKey: '' };
  const { APPS_SCRIPT_URL, API_SECRET_TOKEN } = loadSettings();
  const url = new URL(APPS_SCRIPT_URL);
  url.searchParams.set('action', 'pushConfig');
  url.searchParams.set('_ts', String(Date.now()));
  if (API_SECRET_TOKEN) url.searchParams.set('token', API_SECRET_TOKEN);

  const res = await fetch(url.toString(), { method: 'GET', mode: 'cors', cache: 'no-store', redirect: 'follow' });
  const json = await res.json();
  return {
    enabled: Boolean(json && json.enabled && json.publicKey),
    publicKey: (json && json.publicKey) || '',
  };
}

async function postPushAction(action, extra = {}) {
  const { APPS_SCRIPT_URL, API_SECRET_TOKEN } = loadSettings();
  const res = await fetch(APPS_SCRIPT_URL, {
    method: 'POST',
    mode: 'cors',
    cache: 'no-store',
    redirect: 'follow',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({
      token: API_SECRET_TOKEN,
      action,
      ...extra,
    }),
  });
  const json = await res.json();
  if (!json || json.ok === false) {
    throw new Error((json && json.error) || 'Push request failed.');
  }
  return json;
}

/**
 * Mirrors the MTEPS 5-state capability & permission detector:
 *   'needs-install' | 'unsupported' | 'blocked' | 'off' | 'on'
 */
export async function detectNotificationState() {
  if (!('serviceWorker' in navigator) || !('Notification' in window)) {
    return { status: 'unsupported', cloudPushReady: false };
  }
  if (isIOS() && !isStandalone()) {
    return { status: 'needs-install', cloudPushReady: false };
  }
  if (!('PushManager' in window)) {
    return { status: 'unsupported', cloudPushReady: false };
  }
  if (Notification.permission === 'denied') {
    return { status: 'blocked', cloudPushReady: false };
  }
  if (Notification.permission !== 'granted') {
    return { status: 'off', cloudPushReady: false };
  }

  // Permission granted — check whether Live Push Worker is configured & subscribed
  if (isMockMode()) {
    return { status: 'on', cloudPushReady: false };
  }

  try {
    const cfg = await fetchPushConfig();
    if (!cfg.enabled) {
      return { status: 'on', cloudPushReady: false };
    }
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (sub) {
      return { status: 'on', cloudPushReady: true };
    }
    // Auto-heal: permission is already granted, subscribe & save now
    await subscribeAndRegister(cfg.publicKey);
    return { status: 'on', cloudPushReady: true };
  } catch {
    return { status: 'on', cloudPushReady: false };
  }
}

async function subscribeAndRegister(publicKey) {
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(publicKey),
    });
  }
  const subJson = sub.toJSON();
  const label = isIOS() ? 'iPhone PWA' : /android/i.test(navigator.userAgent) ? 'Android PWA' : 'Browser';
  await postPushAction('savePushSub', {
    subscription: {
      endpoint: subJson.endpoint || '',
      p256dh: subJson.keys?.p256dh || '',
      auth: subJson.keys?.auth || '',
      deviceLabel: label,
    },
  });
}

export async function enableNotifications() {
  const perm = await Notification.requestPermission();
  if (perm === 'denied') {
    throw new Error('blocked');
  }
  if (perm !== 'granted') {
    throw new Error('not allowed');
  }

  if (isMockMode()) {
    return { cloudPushReady: false };
  }

  const cfg = await fetchPushConfig();
  if (!cfg.enabled) {
    return { cloudPushReady: false };
  }

  await subscribeAndRegister(cfg.publicKey);
  return { cloudPushReady: true };
}

export async function disableNotifications() {
  if (!('serviceWorker' in navigator)) return;
  const reg = await navigator.serviceWorker.getRegistration();
  const sub = await reg?.pushManager?.getSubscription();
  if (!sub) return;
  if (!isMockMode()) {
    try {
      await postPushAction('removePushSub', { endpoint: sub.endpoint });
    } catch {
      // still unsubscribe locally
    }
  }
  await sub.unsubscribe();
}

export async function sendTestNotification() {
  if (!isMockMode()) {
    try {
      const cfg = await fetchPushConfig();
      if (cfg.enabled) {
        const res = await postPushAction('testPush');
        return { mode: 'cloud', sent: Number(res.sent || 0) };
      }
    } catch (err) {
      throw err;
    }
  }

  // Fallback local Service Worker notification test (works in Demo Mode or before Worker setup)
  const reg = await navigator.serviceWorker.ready;
  await reg.showNotification('Therapist Manager Test Reminder', {
    body: 'Notifications work on this phone. Connect the Push Worker in SETUP.md for closed-app reminders.',
    icon: './assets/icons/icon-192.png',
    badge: './assets/icons/icon-192.png',
    tag: 'practiceflow-local-test',
    data: { url: './' },
  });
  return { mode: 'local', sent: 1 };
}

export async function sendWeeklyOverviewPush(overview) {
  const convertedCount = Math.max(
    overview.convertedEnquiries.length,
    overview.newClientsInWeek.length
  );
  const title = `Weekly Overview (${overview.weekLabel})`;
  const body =
    `${overview.sessionsConducted.length} sessions · ` +
    `${overview.leadsReceived.length} leads · ` +
    `${convertedCount} converted · ` +
    `${overview.clientsContactedList.length} contacted · ` +
    `${overview.dormantClients.length} dormant`;

  if (!isMockMode()) {
    try {
      const cfg = await fetchPushConfig();
      if (cfg.enabled) {
        const res = await postPushAction('sendWeeklyPush', {
          weekStart: overview.weekStart,
          weekEnd: overview.weekEnd,
        });
        return { mode: 'cloud', sent: Number(res.sent || 0) };
      }
    } catch (err) {
      throw err;
    }
  }

  if (!('serviceWorker' in navigator) || Notification.permission !== 'granted') {
    throw new Error('Enable notifications first to receive the Weekly Overview push.');
  }
  const reg = await navigator.serviceWorker.ready;
  await reg.showNotification(title, {
    body,
    icon: './assets/icons/icon-192.png',
    badge: './assets/icons/icon-192.png',
    tag: `weekly-${overview.weekStart}`,
    data: { url: './?view=weekly' },
  });
  return { mode: 'local', sent: 1 };
}

export function isNotifyBannerDismissed() {
  return localStorage.getItem(DISMISS_BANNER_KEY) === '1';
}

export function dismissNotifyBanner() {
  localStorage.setItem(DISMISS_BANNER_KEY, '1');
}

/**
 * Reusable MTEPS-style 5-state Notification Card.
 * mode = 'banner' (compact home prompt: only shows when 'off' or 'needs-install' and not dismissed)
 * mode = 'settings' (full card with status, Turn On, Send Test, Turn Off)
 */
export function createNotificationCard({ mode = 'settings', onUpdated } = {}) {
  const container = el('section', {
    className: mode === 'banner' ? 'notify-card notify-card--banner' : 'notify-card',
    hidden: mode === 'banner',
  });

  async function refresh() {
    const { status, cloudPushReady } = await detectNotificationState();

    if (mode === 'banner') {
      if ((status !== 'off' && status !== 'needs-install') || isNotifyBannerDismissed()) {
        container.hidden = true;
        container.replaceChildren();
        return;
      }
      container.hidden = false;
    }

    const feedback = el('p', { className: 'field-helper', style: 'margin: 8px 0 0; font-weight: 600;', hidden: true });
    const setMsg = (msg, isErr = false) => {
      feedback.textContent = msg;
      feedback.style.color = isErr ? 'var(--alert-ink)' : 'var(--success-ink)';
      feedback.hidden = !msg;
    };

    if (status === 'on') {
      const testBtn = el(
        'button',
        {
          type: 'button',
          className: 'btn btn--soft btn--grow',
          onClick: async () => {
            testBtn.disabled = true;
            testBtn.textContent = 'Sending test...';
            setMsg('');
            try {
              const res = await sendTestNotification();
              if (res.mode === 'cloud') {
                setMsg(
                  res.sent > 0
                    ? 'Test push sent! It should arrive within seconds.'
                    : 'No phone registered yet — tap Turn off & Turn on again.'
                );
              } else {
                setMsg('Local test shown! Connect Push Worker in SETUP.md for closed-app push.');
              }
            } catch (err) {
              setMsg(err.message || 'Could not send test notification.', true);
            } finally {
              testBtn.disabled = false;
              testBtn.textContent = 'Send me a test';
            }
          },
        },
        'Send me a test'
      );

      const offBtn = el(
        'button',
        {
          type: 'button',
          className: 'btn btn--outline',
          onClick: async () => {
            offBtn.disabled = true;
            await disableNotifications();
            setMsg('Push subscription removed from this phone.');
            await refresh();
          },
        },
        'Turn off'
      );

      container.replaceChildren(
        el(
          'div',
          { className: 'notify-row' },
          el('span', { className: 'notify-icon notify-icon--on', 'aria-hidden': 'true' }, svgIcon(BELL_ICON, 19)),
          el(
            'div',
            {},
            el('strong', { style: 'display:block; font-size: 14.5px;' }, 'Notifications are on'),
            el(
              'span',
              { className: 'field-helper' },
              cloudPushReady
                ? 'Closed-app session & morning reminders active on this phone.'
                : 'Browser permission granted. Complete Step 6 in SETUP.md for closed-app push.'
            )
          )
        ),
        el('div', { className: 'card-actions', style: 'margin-top: 10px;' }, testBtn, cloudPushReady ? offBtn : null),
        feedback
      );
      return;
    }

    if (status === 'off') {
      const turnOnBtn = el(
        'button',
        {
          type: 'button',
          className: 'btn btn--primary btn--grow',
          onClick: async () => {
            turnOnBtn.disabled = true;
            turnOnBtn.textContent = 'Turning on...';
            setMsg('');
            try {
              await enableNotifications();
              if (onUpdated) onUpdated();
              await refresh();
            } catch (err) {
              if (err.message === 'blocked') {
                await refresh();
              } else {
                setMsg('Notifications were not allowed.', true);
                turnOnBtn.disabled = false;
                turnOnBtn.textContent = 'Turn on notifications';
              }
            }
          },
        },
        'Turn on notifications'
      );

      const dismissBtn =
        mode === 'banner'
          ? el(
              'button',
              {
                type: 'button',
                className: 'btn btn--outline',
                onClick: () => {
                  dismissNotifyBanner();
                  container.hidden = true;
                },
              },
              'Not now'
            )
          : null;

      container.replaceChildren(
        el(
          'div',
          { className: 'notify-row' },
          el('span', { className: 'notify-icon', 'aria-hidden': 'true' }, svgIcon(BELL_ICON, 19)),
          el(
            'div',
            {},
            el('strong', { style: 'display:block; font-size: 14.5px;' }, 'Session & Morning Reminders'),
            el(
              'span',
              { className: 'field-helper' },
              'Get 30-min session alerts and a morning brief on this phone, even when Therapist Manager is closed.'
            )
          )
        ),
        el('div', { className: 'card-actions', style: 'margin-top: 10px;' }, turnOnBtn, dismissBtn),
        feedback
      );
      return;
    }

    if (status === 'needs-install') {
      const dismissBtn =
        mode === 'banner'
          ? el(
              'button',
              {
                type: 'button',
                className: 'chip-btn',
                onClick: () => {
                  dismissNotifyBanner();
                  container.hidden = true;
                },
              },
              'Hide'
            )
          : null;

      container.replaceChildren(
        el(
          'div',
          { className: 'notify-row' },
          el('span', { className: 'notify-icon', 'aria-hidden': 'true' }, svgIcon(BELL_ICON, 19)),
          el(
            'div',
            { style: 'flex:1;' },
            el('strong', { style: 'display:block; font-size: 14px;' }, 'Add to Home Screen for iPhone alerts'),
            el(
              'span',
              { className: 'field-helper' },
              'On iPhone: tap Share → Add to Home Screen, then open Therapist Manager from your Home Screen to turn on notifications.'
            )
          ),
          dismissBtn
        )
      );
      return;
    }

    if (status === 'blocked') {
      container.replaceChildren(
        el(
          'div',
          { className: 'notify-row' },
          el('span', { className: 'notify-icon notify-icon--warn', 'aria-hidden': 'true' }, svgIcon(BELL_ICON, 19)),
          el(
            'div',
            {},
            el('strong', { style: 'display:block; font-size: 14px;' }, 'Notifications are blocked'),
            el(
              'span',
              { className: 'field-helper' },
              'Tap the lock/site icon next to the browser address bar → Permissions → Allow Notifications, then reload.'
            )
          )
        )
      );
      return;
    }

    // unsupported
    container.replaceChildren(
      el(
        'div',
        { className: 'notify-row' },
        el('span', { className: 'notify-icon', 'aria-hidden': 'true' }, svgIcon(BELL_ICON, 19)),
        el(
          'div',
          {},
          el('strong', { style: 'display:block; font-size: 14px;' }, 'Notifications unavailable here'),
          el(
            'span',
            { className: 'field-helper' },
            'This browser does not support Web Push notifications. Use Chrome on Android or Safari Home Screen app on iPhone.'
          )
        )
      )
    );
  }

  refresh();
  return container;
}
