import { loadSettings } from '../config.js';
import { el, hashPin, svgIcon } from '../utils.js';

const LOCK_ICON = `
  <rect x="3" y="11" width="18" height="11" rx="2" ry="2"/>
  <path d="M7 11V7a5 5 0 0 1 10 0v4"/>
`;

const BACKSPACE_ICON = `
  <path d="M21 4H8l-7 8 7 8h13a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2z"/>
  <line x1="18" y1="9" x2="12" y2="15"/>
  <line x1="12" y1="9" x2="18" y2="15"/>
`;

export function mountPrivacyGate({ onUnlock }) {
  const gateEl = document.getElementById('privacy-gate');
  let digits = '';
  let checking = false;

  const dotsWrap = el('div', { className: 'pin-dots', 'aria-hidden': 'true' },
    el('span', { className: 'pin-dot' }),
    el('span', { className: 'pin-dot' }),
    el('span', { className: 'pin-dot' }),
    el('span', { className: 'pin-dot' })
  );

  const errorMsg = el('p', { className: 'pin-error-msg', role: 'alert' });

  function renderDots() {
    Array.from(dotsWrap.children).forEach((dot, idx) => {
      dot.classList.toggle('is-filled', idx < digits.length);
    });
  }

  async function trySubmit() {
    if (digits.length !== 4 || checking) return;
    checking = true;
    const settings = loadSettings();
    const expectedHash = settings.PIN_HASH || settings.DEFAULT_PIN_HASH;
    const enteredHash = await hashPin(digits);

    if (enteredHash === expectedHash) {
      digits = '';
      errorMsg.textContent = '';
      renderDots();
      gateEl.hidden = true;
      checking = false;
      onUnlock();
      return;
    }

    digits = '';
    renderDots();
    dotsWrap.classList.remove('is-error');
    void dotsWrap.offsetWidth;
    dotsWrap.classList.add('is-error');
    errorMsg.textContent = 'Incorrect PIN. Please try again.';
    checking = false;
  }

  function pressDigit(num) {
    if (checking || digits.length >= 4) return;
    errorMsg.textContent = '';
    digits += String(num);
    renderDots();
    if (digits.length === 4) {
      setTimeout(trySubmit, 90);
    }
  }

  function pressBackspace() {
    if (checking || !digits.length) return;
    digits = digits.slice(0, -1);
    renderDots();
  }

  function pressClear() {
    if (checking) return;
    digits = '';
    errorMsg.textContent = '';
    renderDots();
  }

  const keypadKeys = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];
  const keypad = el('div', { className: 'pin-keypad' },
    ...keypadKeys.map((k) =>
      el('button', {
        type: 'button',
        className: 'pin-key',
        'aria-label': `Digit ${k}`,
        onClick: () => pressDigit(k),
      }, k)
    ),
    el('button', {
      type: 'button',
      className: 'pin-key pin-key--muted',
      'aria-label': 'Clear PIN',
      onClick: pressClear,
    }, 'Clear'),
    el('button', {
      type: 'button',
      className: 'pin-key',
      'aria-label': 'Digit 0',
      onClick: () => pressDigit('0'),
    }, '0'),
    el('button', {
      type: 'button',
      className: 'pin-key pin-key--muted',
      'aria-label': 'Backspace',
      onClick: pressBackspace,
    }, svgIcon(BACKSPACE_ICON, 20))
  );

  const card = el('div', { className: 'pin-card' },
    el('div', { className: 'pin-emblem' }, svgIcon(LOCK_ICON, 26)),
    el('h1', { className: 'pin-title' }, 'Therapist Manager'),
    el('p', { className: 'pin-subtitle' }, 'Enter your 4-digit privacy PIN'),
    dotsWrap,
    errorMsg,
    keypad,
    el('p', { className: 'pin-hint' }, 'Default PIN: 1234 (changeable in Settings)')
  );

  gateEl.replaceChildren(card);

  // Support physical keyboard digits when testing on desktop
  window.addEventListener('keydown', (e) => {
    if (gateEl.hidden) return;
    if (/^[0-9]$/.test(e.key)) {
      pressDigit(e.key);
    } else if (e.key === 'Backspace') {
      pressBackspace();
    } else if (e.key === 'Escape') {
      pressClear();
    }
  });

  return {
    lock() {
      digits = '';
      errorMsg.textContent = '';
      renderDots();
      gateEl.hidden = false;
    },
  };
}
