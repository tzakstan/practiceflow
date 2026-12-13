/**
 * Shared formatting, WhatsApp, date, PIN hashing, and XSS-safe DOM helpers.
 */

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function todayISO() {
  return toLocalISODate(new Date());
}

export function addDaysISO(days, baseDate = new Date()) {
  const d = new Date(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate());
  d.setDate(d.getDate() + days);
  return toLocalISODate(d);
}

export function toLocalISODate(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function formatReadableDate(isoDate) {
  if (!isoDate) return '—';
  const match = String(isoDate).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return String(isoDate);
  const year = Number(match[1]);
  const monthIdx = Number(match[2]) - 1;
  const day = Number(match[3]);
  const today = todayISO();
  const tomorrow = addDaysISO(1);
  if (isoDate === today) return `Today, ${day} ${MONTHS_SHORT[monthIdx]}`;
  if (isoDate === tomorrow) return `Tomorrow, ${day} ${MONTHS_SHORT[monthIdx]}`;
  const currentYear = new Date().getFullYear();
  return year === currentYear
    ? `${day} ${MONTHS_SHORT[monthIdx]}`
    : `${day} ${MONTHS_SHORT[monthIdx]} ${year}`;
}

export function formatShortDate(isoDate) {
  if (!isoDate) return '—';
  const match = String(isoDate).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return String(isoDate);
  const monthIdx = Number(match[2]) - 1;
  const day = Number(match[3]);
  return `${day} ${MONTHS_SHORT[monthIdx]}`;
}

export function formatReadableTime(time24) {
  if (!time24) return '';
  const match = String(time24).trim().match(/^(\d{1,2}):(\d{2})/);
  if (!match) return String(time24);
  let hours = Number(match[1]);
  const mins = match[2];
  const suffix = hours >= 12 ? 'PM' : 'AM';
  hours = hours % 12 || 12;
  return `${hours}:${mins} ${suffix}`;
}

export function formatDateTime(isoDate, time24) {
  const datePart = formatShortDate(isoDate);
  const timePart = formatReadableTime(time24);
  return timePart ? `${datePart}, ${timePart}` : datePart;
}

/**
 * Formats an amount strictly in Indian Rupees (INR), e.g., ₹1,500
 */
export function formatINR(amount) {
  const numeric = Number(amount);
  const safe = Number.isFinite(numeric) ? Math.max(0, Math.round(numeric)) : 0;
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 0,
  }).format(safe);
}

/**
 * Parses flexible INR fee input safely into a non-negative integer.
 */
export function parseFeeINR(value, fallback = 0) {
  if (value === '' || value === null || value === undefined) return fallback;
  const cleaned = String(value).replace(/[^\d.]/g, '');
  const parsed = Math.round(Number(cleaned));
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

export function parseDurationMins(value, fallback = 60) {
  if (value === '' || value === null || value === undefined) return fallback;
  const cleaned = String(value).replace(/[^\d]/g, '');
  const parsed = Number(cleaned);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function formatDuration(mins) {
  const safe = parseDurationMins(mins, 60);
  return `${safe} mins`;
}

const INDIAN_ONES = [
  '',
  'One',
  'Two',
  'Three',
  'Four',
  'Five',
  'Six',
  'Seven',
  'Eight',
  'Nine',
  'Ten',
  'Eleven',
  'Twelve',
  'Thirteen',
  'Fourteen',
  'Fifteen',
  'Sixteen',
  'Seventeen',
  'Eighteen',
  'Nineteen',
];

const INDIAN_TENS = [
  '',
  '',
  'Twenty',
  'Thirty',
  'Forty',
  'Fifty',
  'Sixty',
  'Seventy',
  'Eighty',
  'Ninety',
];

function twoDigitsToWords(n) {
  if (n < 20) return INDIAN_ONES[n];
  const ten = Math.floor(n / 10);
  const one = n % 10;
  return one ? `${INDIAN_TENS[ten]} ${INDIAN_ONES[one]}` : INDIAN_TENS[ten];
}

function intToIndianWords(num) {
  if (num === 0) return 'Zero';
  const parts = [];
  if (num >= 10000000) {
    parts.push(`${intToIndianWords(Math.floor(num / 10000000))} Crore`);
    num %= 10000000;
  }
  if (num >= 100000) {
    parts.push(`${twoDigitsToWords(Math.floor(num / 100000))} Lakh`);
    num %= 100000;
  }
  if (num >= 1000) {
    parts.push(`${twoDigitsToWords(Math.floor(num / 1000))} Thousand`);
    num %= 1000;
  }
  if (num >= 100) {
    parts.push(`${INDIAN_ONES[Math.floor(num / 100)]} Hundred`);
    num %= 100;
  }
  if (num > 0) {
    parts.push(twoDigitsToWords(num));
  }
  return parts.join(' ').trim();
}

/**
 * Converts INR amount into Indian numbering words (supporting paise if decimal).
 * e.g. 1500 -> "Rupees One Thousand Five Hundred Only"
 * e.g. 125000 -> "Rupees One Lakh Twenty Five Thousand Only"
 */
export function amountToIndianWords(amount) {
  const num = Number(amount);
  if (!Number.isFinite(num) || num <= 0) {
    return 'Rupees Zero Only';
  }
  const rupees = Math.floor(num);
  const paise = Math.round((num - rupees) * 100);
  const rupeeWords = intToIndianWords(rupees);
  if (paise > 0) {
    const paiseWords = twoDigitsToWords(paise);
    return `Rupees ${rupeeWords} and ${paiseWords} Paise Only`;
  }
  return `Rupees ${rupeeWords} Only`;
}

/**
 * Builds a complete formatted WhatsApp bill listing every pending session's
 * date, duration, mode, individual INR amount, and combined total due.
 */
export function buildClientBillMessage({ clientName, pendingItems, template }) {
  const totalAmount = pendingItems.reduce((sum, item) => sum + (Number(item.amount) || 0), 0);
  const lines = pendingItems.map((item, idx) => {
    const dateLabel = item.date ? formatShortDate(item.date) : 'Session';
    const durLabel = formatDuration(item.duration);
    const modePart = item.mode ? `, ${item.mode}` : '';
    return `${idx + 1}. ${dateLabel} (${durLabel}${modePart}) — ${formatINR(item.amount)}`;
  });

  const itemsBlock = lines.join('\n');
  const totalLabel = formatINR(totalAmount);

  // Support both new {items}/{total} templates and legacy {amount}/{date} saved templates
  if (template && template.includes('{items}')) {
    return fillTemplate(template, {
      name: clientName,
      items: itemsBlock,
      total: totalLabel,
      amount: totalLabel,
    });
  }

  return (
    `Hi ${clientName},\n\n` +
    `Here is a summary of your pending counselling session fees:\n\n` +
    `${itemsBlock}\n\n` +
    `*Total Amount Due: ${totalLabel}*\n\n` +
    `Please share a confirmation once completed. Thank you!`
  );
}

/**
 * Sanitizes phone numbers for WhatsApp (wa.me).
 * Auto-prefixes 91 for standard 10-digit Indian mobile numbers.
 */
export function sanitizePhoneForWA(phone) {
  let digits = String(phone || '').replace(/\D/g, '');
  if (digits.length === 11 && digits.startsWith('0')) {
    digits = '91' + digits.slice(1);
  } else if (digits.length === 10) {
    digits = '91' + digits;
  }
  return digits;
}

export function buildWhatsAppUrl(phone, message) {
  const digits = sanitizePhoneForWA(phone);
  if (!digits) return '';
  return `https://wa.me/${digits}?text=${encodeURIComponent(String(message || ''))}`;
}

export function fillTemplate(template, vars) {
  return String(template || '').replace(/\{(\w+)\}/g, (_, key) =>
    vars[key] !== undefined && vars[key] !== null ? String(vars[key]) : ''
  );
}

export function generateId(prefix) {
  const stamp = Date.now().toString(36).toUpperCase().slice(-5);
  const rand = Math.random().toString(36).toUpperCase().slice(2, 5);
  return `${prefix}-${stamp}${rand}`;
}

/**
 * Hashes a 4-digit PIN using Web Crypto SHA-256 (with safe fallback on non-HTTPS LAN origins).
 */
export async function hashPin(pin) {
  const input = String(pin || '');
  if (window.crypto && window.crypto.subtle) {
    const encoded = new TextEncoder().encode(input);
    const buffer = await window.crypto.subtle.digest('SHA-256', encoded);
    return Array.from(new Uint8Array(buffer))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  return fallbackSha256(input);
}

// Pure-JS SHA-256 fallback so PIN locking works identically on plain HTTP LAN testing
function fallbackSha256(ascii) {
  const rightRotate = (val, amt) => (val >>> amt) | (val << (32 - amt));
  const mathPow = Math.pow;
  const maxWord = mathPow(2, 32);
  let result = '';
  const words = [];
  const asciiBitLength = ascii.length * 8;
  const hash = [];
  const k = [];
  let primeCounter = 0;
  const isComposite = {};

  for (let candidate = 2; primeCounter < 64; candidate++) {
    if (!isComposite[candidate]) {
      for (let i = 0; i < 313; i += candidate) isComposite[i] = candidate;
      hash[primeCounter] = (mathPow(candidate, 0.5) * maxWord) | 0;
      k[primeCounter++] = (mathPow(candidate, 1 / 3) * maxWord) | 0;
    }
  }

  ascii += '\x80';
  while ((ascii.length % 64) - 56) ascii += '\x00';
  for (let i = 0; i < ascii.length; i++) {
    const j = ascii.charCodeAt(i);
    words[i >> 2] |= j << (((3 - i) % 4) * 8);
  }
  words[words.length] = (asciiBitLength / maxWord) | 0;
  words[words.length] = asciiBitLength;

  for (let j = 0; j < words.length;) {
    const w = words.slice(j, (j += 16));
    const oldHash = hash.slice(0);
    for (let i = 0; i < 64; i++) {
      const w15 = w[i - 15];
      const w2 = w[i - 2];
      const a = hash[0];
      const e = hash[4];
      const temp1 =
        hash[7] +
        (rightRotate(e, 6) ^ rightRotate(e, 11) ^ rightRotate(e, 25)) +
        ((e & hash[5]) ^ (~e & hash[6])) +
        k[i] +
        (w[i] =
          i < 16
            ? w[i]
            : (w[i - 16] +
                (rightRotate(w15, 7) ^ rightRotate(w15, 18) ^ (w15 >>> 3)) +
                w[i - 7] +
                (rightRotate(w2, 17) ^ rightRotate(w2, 19) ^ (w2 >>> 10))) |
              0);
      const temp2 =
        (rightRotate(a, 2) ^ rightRotate(a, 13) ^ rightRotate(a, 22)) +
        ((a & hash[1]) ^ (a & hash[2]) ^ (hash[1] & hash[2]));
      hash.unshift((temp1 + temp2) | 0);
      hash[4] = (hash[4] + temp1) | 0;
      hash.pop();
    }
    for (let i = 0; i < 8; i++) hash[i] = (hash[i] + oldHash[i]) | 0;
  }

  for (let i = 0; i < 8; i++) {
    for (let j = 3; j + 1; j--) {
      const b = (hash[i] >> (j * 8)) & 255;
      result += (b < 16 ? '0' : '') + b.toString(16);
    }
  }
  return result;
}

/**
 * XSS-safe DOM helper: never injects raw HTML for dynamic values.
 */
export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, val] of Object.entries(attrs || {})) {
    if (val === null || val === undefined || val === false) continue;
    if (key === 'className') {
      node.className = val;
    } else if (key.startsWith('on') && typeof val === 'function') {
      node.addEventListener(key.slice(2).toLowerCase(), val);
    } else if (key === 'dataset' && typeof val === 'object') {
      Object.assign(node.dataset, val);
    } else if (key === 'textContent') {
      node.textContent = String(val);
    } else if (val === true) {
      node.setAttribute(key, '');
    } else {
      node.setAttribute(key, String(val));
    }
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    node.appendChild(
      child instanceof Node ? child : document.createTextNode(String(child))
    );
  }
  return node;
}

/**
 * Safe inline SVG icon builder (constant trusted paths only).
 */
export function svgIcon(pathsMarkup, size = 18) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = pathsMarkup;
  return svg;
}
