import { testLiveConnection } from '../api.js';
import { loadSettings, saveSettings } from '../config.js';
import { createNotificationCard } from '../notifications.js';
import { buildReceiptPreviewNode, downloadReceiptPdf, shareReceiptPdf } from '../receipts.js';
import {
  addClient,
  addEnquiry,
  bookSession,
  convertEnquiryToClient,
  createOrUpdateReceipt,
  deleteClient,
  deleteEnquiry,
  deleteReceipt,
  deleteSession,
  findNextAvailableTimeSlot,
  findSessionOverlap,
  formatOverlapMessage,
  getReceiptByPaymentId,
  markPaymentPaid,
  markSessionDone,
  parseReceiptLineItems,
  refreshFromBackend,
  rescheduleSession,
  resetDemoData,
  state,
  updateClient,
  updateEnquiry,
  updateSessionNotes,
} from '../store.js';
import {
  addDaysISO,
  el,
  formatDateTime,
  formatINR,
  formatReadableTime,
  formatShortDate,
  hashPin,
  parseDurationMins,
  parseFeeINR,
  svgIcon,
  todayISO,
} from '../utils.js';

const USER_PLUS_ICON = `
  <path d="M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/>
  <circle cx="8.5" cy="7" r="4"/>
  <line x1="20" y1="8" x2="20" y2="14"/>
  <line x1="23" y1="11" x2="17" y2="11"/>
`;

const CALENDAR_PLUS_ICON = `
  <rect x="3" y="4" width="18" height="18" rx="2" ry="2"/>
  <line x1="16" y1="2" x2="16" y2="6"/>
  <line x1="8" y1="2" x2="8" y2="6"/>
  <line x1="3" y1="10" x2="21" y2="10"/>
  <line x1="12" y1="14" x2="12" y2="18"/>
  <line x1="10" y1="16" x2="14" y2="16"/>
`;

let toastTimer = null;

export function showToast(message, { isError = false, actionLabel, onAction, durationMs = 2800 } = {}) {
  const container = document.getElementById('toast-container');
  const actionBtn =
    actionLabel && typeof onAction === 'function'
      ? el(
          'button',
          {
            type: 'button',
            className: 'toast-action-btn',
            onClick: () => {
              clearTimeout(toastTimer);
              container.replaceChildren();
              onAction();
            },
          },
          actionLabel
        )
      : null;

  container.replaceChildren(
    el('div', { className: `toast ${isError ? 'toast--error' : ''}` }, el('span', {}, message), actionBtn)
  );
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    container.replaceChildren();
  }, durationMs);
}

const sheetRoot = document.getElementById('sheet-root');
const sheetBackdrop = document.getElementById('sheet-backdrop');
const sheetPanel = document.getElementById('sheet-panel');
const sheetTitle = document.getElementById('sheet-title');
const sheetBody = document.getElementById('sheet-body');
const sheetCloseBtn = document.getElementById('sheet-close-btn');

let activeSpeechRec = null;

function stopActiveDictation() {
  if (activeSpeechRec) {
    try {
      activeSpeechRec.stop();
    } catch {
      // ignore
    }
    activeSpeechRec = null;
  }
}

export function closeSheet() {
  stopActiveDictation();
  sheetRoot.hidden = true;
  sheetBody.replaceChildren();
}

export function openSheet(title, contentNode) {
  sheetTitle.textContent = title;
  sheetBody.replaceChildren(contentNode);
  sheetRoot.hidden = false;
  sheetPanel.focus();
}

sheetBackdrop.addEventListener('click', closeSheet);
sheetCloseBtn.addEventListener('click', closeSheet);
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !sheetRoot.hidden) {
    closeSheet();
  }
});

// ==========================================================================
// Helper: Reusable Flexible INR Fee Input + Quick Presets
// ==========================================================================

function createFlexibleFeeField({ label, helper, initialFee }) {
  const presets = loadSettings().FEE_PRESETS;
  const input = el('input', {
    type: 'number',
    inputMode: 'numeric',
    min: '0',
    step: '50',
    className: 'input tabular',
    placeholder: 'e.g. 1500',
    value: initialFee !== undefined && initialFee !== null ? String(initialFee) : '',
  });

  const errorNode = el('span', { className: 'field-error', hidden: true });

  const presetRow = el(
    'div',
    { className: 'fee-presets' },
    ...presets.map((amt) =>
      el(
        'button',
        {
          type: 'button',
          className: 'chip-btn tabular',
          onClick: () => {
            input.value = String(amt);
            errorNode.hidden = true;
          },
        },
        formatINR(amt)
      )
    )
  );

  const wrapper = el(
    'div',
    { className: 'field' },
    el('label', { className: 'field-label' }, label),
    input,
    presetRow,
    helper ? el('span', { className: 'field-helper' }, helper) : null,
    errorNode
  );

  return {
    wrapper,
    input,
    setValue(val) {
      input.value = val !== undefined && val !== null ? String(val) : '';
    },
    getValue() {
      return parseFeeINR(input.value, 0);
    },
    validateRequired() {
      if (input.value.trim() === '' || Number(input.value) < 0) {
        errorNode.textContent = 'Enter a fee amount in INR (0 for pro-bono).';
        errorNode.hidden = false;
        return false;
      }
      errorNode.hidden = true;
      return true;
    },
  };
}

function createDurationField({ label = 'Duration (Minutes)', initialMins = 60 } = {}) {
  const presets = loadSettings().DURATION_PRESETS || [45, 50, 60, 90];
  const input = el('input', {
    type: 'number',
    inputMode: 'numeric',
    min: '10',
    step: '5',
    className: 'input tabular',
    placeholder: 'e.g. 60',
    value: String(parseDurationMins(initialMins, 60)),
  });

  const presetRow = el(
    'div',
    { className: 'fee-presets' },
    ...presets.map((mins) =>
      el(
        'button',
        {
          type: 'button',
          className: 'chip-btn tabular',
          onClick: () => {
            input.value = String(mins);
            input.dispatchEvent(new Event('input', { bubbles: true }));
          },
        },
        `${mins} mins`
      )
    )
  );

  return {
    wrapper: el('div', { className: 'field' }, el('label', { className: 'field-label' }, label), input, presetRow),
    input,
    getValue() {
      return parseDurationMins(input.value, 60);
    },
    onChange(handler) {
      input.addEventListener('input', handler);
      input.addEventListener('change', handler);
    },
  };
}

function createSlotConflictChecker({
  getDate,
  getTime,
  getDuration,
  excludeSessionId = null,
  minDurationToFlag = 0,
  onApplySuggestedTime,
}) {
  const titleNode = el('strong', { className: 'slot-conflict-title' }, 'Time slot already booked');
  const detailNode = el('p', { className: 'slot-conflict-detail' }, '');
  const suggestBtn = el(
    'button',
    {
      type: 'button',
      className: 'btn btn--outline btn--sm',
      hidden: true,
    },
    ''
  );

  let lastSuggestedTime = null;
  suggestBtn.addEventListener('click', () => {
    if (lastSuggestedTime && onApplySuggestedTime) {
      onApplySuggestedTime(lastSuggestedTime);
      check();
    }
  });

  const banner = el(
    'div',
    { className: 'slot-conflict-banner', role: 'alert', hidden: true },
    titleNode,
    detailNode,
    suggestBtn
  );

  function check() {
    const date = getDate();
    const time = getTime();
    const duration = getDuration();
    if (minDurationToFlag && duration <= minDurationToFlag) {
      banner.hidden = true;
      return null;
    }

    const conflict = findSessionOverlap({ date, time, duration, excludeSessionId });
    if (!conflict) {
      banner.hidden = true;
      lastSuggestedTime = null;
      return null;
    }

    detailNode.textContent = formatOverlapMessage(conflict);
    if (onApplySuggestedTime) {
      lastSuggestedTime = findNextAvailableTimeSlot({
        date,
        startAfterTime: time || '09:00',
        duration,
        excludeSessionId,
      });
      if (lastSuggestedTime) {
        suggestBtn.textContent = `Use free slot (${formatReadableTime(lastSuggestedTime)})`;
        suggestBtn.hidden = false;
      } else {
        suggestBtn.hidden = true;
      }
    } else {
      suggestBtn.hidden = true;
    }
    banner.hidden = false;
    return conflict;
  }

  return { banner, check };
}

const SESSION_NOTIFY_OPTIONS = [
  { value: '0', label: 'Off' },
  { value: '15', label: '15 mins before' },
  { value: '30', label: '30 mins before' },
  { value: '60', label: '1 hr before' },
  { value: '120', label: '2 hrs before' },
  { value: '1440', label: '1 day before' },
];

const ENQUIRY_NOTIFY_OPTIONS = [
  { value: '0', label: 'Off' },
  { value: 'morning', label: 'Same morning' },
  { value: '1day', label: '1 day before' },
  { value: '2day', label: '2 days before' },
];

function createNotifyBeforeField({ label = 'Phone Reminder Timings (Select Multiple)', options, initialValue }) {
  const validValues = new Set(options.map((o) => o.value));
  const initialTokens = String(initialValue ?? options[1]?.value ?? '0')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s && validValues.has(s) && s !== '0');

  const selectedSet = new Set(initialTokens);
  const helperNode = el('span', { className: 'field-helper' });

  function syncUI() {
    buttons.forEach((b, idx) => {
      const val = options[idx].value;
      const active = val === '0' ? selectedSet.size === 0 : selectedSet.has(val);
      b.classList.toggle('is-active', active);
      b.style.background = active ? 'var(--accent)' : '';
      b.style.color = active ? '#fff' : '';
      b.style.borderColor = active ? 'var(--accent)' : '';
    });

    if (selectedSet.size === 0) {
      helperNode.textContent = 'Reminders off. Tap one or more timings above to enable.';
    } else {
      const labels = options
        .filter((o) => o.value !== '0' && selectedSet.has(o.value))
        .map((o) => o.label);
      helperNode.textContent = `Selected (${labels.length}): ${labels.join(', ')}`;
    }
  }

  const buttons = options.map((opt) =>
    el(
      'button',
      {
        type: 'button',
        className: 'chip-btn',
        onClick: () => {
          if (opt.value === '0') {
            selectedSet.clear();
          } else if (selectedSet.has(opt.value)) {
            selectedSet.delete(opt.value);
          } else {
            selectedSet.add(opt.value);
          }
          syncUI();
        },
      },
      opt.label
    )
  );

  syncUI();

  return {
    wrapper: el(
      'div',
      { className: 'field' },
      el('label', { className: 'field-label' }, label),
      el('div', { className: 'fee-presets' }, ...buttons),
      helperNode
    ),
    getValue() {
      if (selectedSet.size === 0) return '0';
      return options
        .filter((o) => o.value !== '0' && selectedSet.has(o.value))
        .map((o) => o.value)
        .join(',');
    },
  };
}

const MIC_ICON = `
  <path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/>
  <path d="M19 10v2a7 7 0 0 1-14 0v-2"/>
  <line x1="12" y1="19" x2="12" y2="23"/>
  <line x1="8" y1="23" x2="16" y2="23"/>
`;

function createDictationField({ label, placeholder, value = '', isLarge = false, quickChips = null }) {
  const textarea = el('textarea', {
    className: isLarge ? 'textarea textarea--dictation' : 'textarea',
    placeholder,
  });
  textarea.value = value || '';

  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
  let micBtn = null;

  if (SpeechRec) {
    let listening = false;
    micBtn = el(
      'button',
      {
        type: 'button',
        className: 'dictate-btn',
        onClick: () => {
          if (listening) {
            stopActiveDictation();
            listening = false;
            micBtn.classList.remove('is-listening');
            micBtn.lastChild.textContent = 'Dictate';
            return;
          }
          stopActiveDictation();
          const rec = new SpeechRec();
          rec.continuous = true;
          rec.interimResults = false;
          rec.lang = 'en-IN';
          rec.onresult = (e) => {
            const transcript = e.results[e.results.length - 1][0].transcript.trim();
            if (!transcript) return;
            const current = textarea.value.trim();
            textarea.value = current ? `${current} ${transcript}` : transcript;
          };
          rec.onerror = () => {
            listening = false;
            micBtn.classList.remove('is-listening');
            micBtn.lastChild.textContent = 'Dictate';
          };
          rec.onend = () => {
            listening = false;
            micBtn.classList.remove('is-listening');
            micBtn.lastChild.textContent = 'Dictate';
            if (activeSpeechRec === rec) activeSpeechRec = null;
          };
          activeSpeechRec = rec;
          listening = true;
          micBtn.classList.add('is-listening');
          micBtn.lastChild.textContent = 'Stop Mic';
          rec.start();
        },
      },
      svgIcon(MIC_ICON, 14),
      'Dictate'
    );
  }

  const chipsRow = quickChips?.length
    ? el(
        'div',
        { className: 'fee-presets' },
        ...quickChips.map((phrase) =>
          el(
            'button',
            {
              type: 'button',
              className: 'chip-btn',
              onClick: () => {
                const cur = textarea.value.trim();
                if (cur.toLowerCase().includes(phrase.toLowerCase())) return;
                textarea.value = cur ? `${cur} · ${phrase}` : phrase;
              },
            },
            `+ ${phrase}`
          )
        )
      )
    : null;

  return {
    wrapper: el(
      'div',
      { className: 'field' },
      el('div', { className: 'field-label-row' }, el('label', { className: 'field-label' }, label), micBtn),
      textarea,
      chipsRow
    ),
    textarea,
    getValue() {
      return textarea.value;
    },
  };
}

// ==========================================================================
// 1. Universal Quick-Add (+)
// ==========================================================================

export function openQuickAddSheet({ preselectedClientId } = {}) {
  const content = el(
    'div',
    { className: 'choice-grid' },
    el(
      'button',
      {
        type: 'button',
        className: 'choice-card',
        onClick: () => openBookSessionSheet({ preselectedClientId }),
      },
      el('div', { className: 'choice-icon' }, svgIcon(CALENDAR_PLUS_ICON, 22)),
      el(
        'div',
        {},
        el('span', { className: 'choice-title' }, 'Book Session'),
        el('span', { className: 'choice-desc' }, 'Schedule a session with duration & INR fee')
      )
    ),
    el(
      'button',
      {
        type: 'button',
        className: 'choice-card',
        onClick: () => openNewClientSheet(),
      },
      el('div', { className: 'choice-icon' }, svgIcon(USER_PLUS_ICON, 22)),
      el(
        'div',
        {},
        el('span', { className: 'choice-title' }, 'Add Client Directly'),
        el('span', { className: 'choice-desc' }, 'Add an existing client without an enquiry')
      )
    ),
    el(
      'button',
      {
        type: 'button',
        className: 'choice-card',
        onClick: () => openNewEnquirySheet(),
      },
      el('div', { className: 'choice-icon' }, svgIcon(USER_PLUS_ICON, 22)),
      el(
        'div',
        {},
        el('span', { className: 'choice-title' }, 'New Enquiry'),
        el('span', { className: 'choice-desc' }, 'Log a prospect & set follow-up reminder')
      )
    )
  );

  openSheet('Quick Add', content);
}

// ==========================================================================
// 1b. Add Client Directly (for existing clients)
// ==========================================================================

export function openNewClientSheet() {
  const nameInput = el('input', {
    type: 'text',
    className: 'input',
    placeholder: 'Full name',
    required: true,
  });
  const phoneInput = el('input', {
    type: 'tel',
    inputMode: 'tel',
    className: 'input',
    placeholder: '10-digit mobile (e.g. 9820411290)',
    required: true,
  });
  const ageGenderInput = el('input', {
    type: 'text',
    className: 'input',
    placeholder: 'e.g. 32 / Female (optional)',
  });

  let status = 'Active';
  const statuses = ['Active', 'Paused', 'Completed'];
  const statusBtns = statuses.map((s) =>
    el(
      'button',
      {
        type: 'button',
        className: `seg-btn ${status === s ? 'is-active' : ''}`,
        onClick: () => {
          status = s;
          statusBtns.forEach((b, idx) => b.classList.toggle('is-active', statuses[idx] === status));
        },
      },
      s
    )
  );

  const feeField = createFlexibleFeeField({
    label: "Client's Standard Fee (INR ₹)",
    helper: 'Used to pre-fill future bookings; can still be changed per session.',
    initialFee: 1500,
  });

  const intakeInput = el('textarea', {
    className: 'textarea',
    placeholder: 'Background notes or therapeutic focus (optional)...',
  });

  const errorNode = el('p', { className: 'field-error', hidden: true });
  const saveOnlyBtn = el('button', { type: 'submit', className: 'btn btn--primary btn--full' }, 'Save Client');
  const saveAndBookBtn = el(
    'button',
    { type: 'button', className: 'btn btn--soft btn--full' },
    'Save & Book First Session'
  );

  async function submitClient(bookAfter) {
    if (!nameInput.value.trim() || !phoneInput.value.trim()) {
      errorNode.textContent = 'Please enter both client name and phone number.';
      errorNode.hidden = false;
      return;
    }
    if (!feeField.validateRequired()) return;
    errorNode.hidden = true;
    saveOnlyBtn.disabled = true;
    saveAndBookBtn.disabled = true;

    const res = await addClient({
      name: nameInput.value,
      phone: phoneInput.value,
      ageGender: ageGenderInput.value,
      standardFee: feeField.getValue(),
      status,
      intakeSummary: intakeInput.value,
    });
    closeSheet();
    showToast(`${res.client.Name} added to Clients`);
    if (bookAfter && res.client) {
      openBookSessionSheet({ preselectedClientId: res.client.Client_ID });
    }
  }

  saveAndBookBtn.addEventListener('click', () => submitClient(true));

  const form = el(
    'form',
    {
      className: 'form-stack',
      onSubmit: async (e) => {
        e.preventDefault();
        await submitClient(false);
      },
    },
    el('div', { className: 'field' }, el('label', { className: 'field-label' }, 'Client Name'), nameInput),
    el('div', { className: 'field' }, el('label', { className: 'field-label' }, 'Phone (WhatsApp)'), phoneInput),
    feeField.wrapper,
    el(
      'div',
      { className: 'field' },
      el('label', { className: 'field-label' }, 'Status'),
      el('div', { className: 'segmented segmented--3' }, ...statusBtns)
    ),
    el('div', { className: 'field' }, el('label', { className: 'field-label' }, 'Age / Gender (Optional)'), ageGenderInput),
    el('div', { className: 'field' }, el('label', { className: 'field-label' }, 'Intake Summary (Optional)'), intakeInput),
    errorNode,
    saveOnlyBtn,
    saveAndBookBtn
  );

  openSheet('Add Client', form);
}

// ==========================================================================
// 2. New Enquiry Form (3 taps from anywhere)
// ==========================================================================

export function openNewEnquirySheet({ preselectedDate } = {}) {
  const nameInput = el('input', {
    type: 'text',
    className: 'input',
    placeholder: 'Client or caller name',
    required: true,
  });
  const phoneInput = el('input', {
    type: 'tel',
    inputMode: 'tel',
    className: 'input',
    placeholder: '10-digit mobile (e.g. 9820411290)',
    required: true,
  });
  const concernField = createDictationField({
    label: 'Brief Concern',
    placeholder: 'Brief concern or preferred timings...',
  });
  const followUpInput = el('input', {
    type: 'date',
    className: 'input',
    value: preselectedDate || addDaysISO(1),
  });
  const notifyField = createNotifyBeforeField({
    label: 'Follow-up Phone Alert',
    options: ENQUIRY_NOTIFY_OPTIONS,
    initialValue: 'morning',
  });
  const errorNode = el('p', { className: 'field-error', hidden: true });
  const submitBtn = el('button', { type: 'submit', className: 'btn btn--primary btn--full' }, 'Save Enquiry');

  const form = el(
    'form',
    {
      className: 'form-stack',
      onSubmit: async (e) => {
        e.preventDefault();
        if (!nameInput.value.trim() || !phoneInput.value.trim()) {
          errorNode.textContent = 'Please enter both name and phone number.';
          errorNode.hidden = false;
          return;
        }
        submitBtn.disabled = true;
        submitBtn.textContent = 'Saving...';
        await addEnquiry({
          name: nameInput.value,
          phone: phoneInput.value,
          briefConcern: concernField.getValue(),
          followUpDate: followUpInput.value,
          notifyBefore: notifyField.getValue(),
        });
        closeSheet();
        showToast('Enquiry saved');
      },
    },
    el('div', { className: 'field' }, el('label', { className: 'field-label' }, 'Name'), nameInput),
    el('div', { className: 'field' }, el('label', { className: 'field-label' }, 'Phone (WhatsApp)'), phoneInput),
    concernField.wrapper,
    el(
      'div',
      { className: 'field' },
      el('label', { className: 'field-label' }, 'Follow-up Date'),
      followUpInput,
      el('span', { className: 'field-helper' }, 'Defaults to tomorrow so nothing slips through.')
    ),
    notifyField.wrapper,
    errorNode,
    submitBtn
  );

  openSheet('New Enquiry', form);
}

// ==========================================================================
// 3. Book Session Form (Auto-fills Standard_Fee, keeps INR fee editable)
// ==========================================================================

export function openBookSessionSheet({ preselectedClientId, preselectedDate } = {}) {
  const activeClients = state.clients.filter((c) => c.Status !== 'Completed');
  const clientList = activeClients.length ? activeClients : state.clients;

  if (!clientList.length) {
    const empty = el(
      'div',
      { className: 'empty-card' },
      el('p', { className: 'empty-title' }, 'No clients added yet'),
      el('p', { className: 'empty-desc' }, 'Add an existing client or convert an enquiry first.'),
      el(
        'button',
        { type: 'button', className: 'btn btn--primary', onClick: () => openNewClientSheet() },
        'Add Client'
      )
    );
    openSheet('Book Session', empty);
    return;
  }

  const initialClient =
    clientList.find((c) => c.Client_ID === preselectedClientId) || clientList[0];

  const clientSelect = el(
    'select',
    { className: 'select' },
    ...clientList.map((c) =>
      el(
        'option',
        { value: c.Client_ID, selected: c.Client_ID === initialClient.Client_ID },
        `${c.Name} (${formatINR(c.Standard_Fee || 0)})`
      )
    )
  );

  const initialDate = preselectedDate || todayISO();
  const initialDuration = loadSettings().DEFAULT_DURATION_MINS || 60;
  const suggestedStart =
    findNextAvailableTimeSlot({
      date: initialDate,
      startAfterTime: '16:30',
      duration: initialDuration,
    }) || '16:30';

  const dateInput = el('input', { type: 'date', className: 'input', value: initialDate, required: true });
  const timeInput = el('input', { type: 'time', className: 'input', value: suggestedStart, required: true });

  let selectedMode = 'Online';
  const btnOnline = el('button', { type: 'button', className: 'seg-btn is-active' }, 'Online');
  const btnInPerson = el('button', { type: 'button', className: 'seg-btn' }, 'In-Person');

  function setMode(mode) {
    selectedMode = mode;
    btnOnline.classList.toggle('is-active', mode === 'Online');
    btnInPerson.classList.toggle('is-active', mode === 'In-Person');
  }
  btnOnline.addEventListener('click', () => setMode('Online'));
  btnInPerson.addEventListener('click', () => setMode('In-Person'));

  const feeField = createFlexibleFeeField({
    label: 'Session Fee (INR ₹)',
    helper: 'Auto-filled from client profile — adjust freely for this session.',
    initialFee: initialClient.Standard_Fee ?? 1500,
  });

  const durationField = createDurationField({
    label: 'Session Duration (Minutes)',
    initialMins: initialDuration,
  });

  const slotChecker = createSlotConflictChecker({
    getDate: () => dateInput.value,
    getTime: () => timeInput.value,
    getDuration: () => durationField.getValue(),
    onApplySuggestedTime: (freeTime) => {
      timeInput.value = freeTime;
    },
  });

  dateInput.addEventListener('change', () => slotChecker.check());
  dateInput.addEventListener('input', () => slotChecker.check());
  timeInput.addEventListener('change', () => slotChecker.check());
  timeInput.addEventListener('input', () => slotChecker.check());
  durationField.onChange(() => slotChecker.check());

  const notifyField = createNotifyBeforeField({
    label: 'Phone Notification Reminder',
    options: SESSION_NOTIFY_OPTIONS,
    initialValue: '30',
  });

  clientSelect.addEventListener('change', () => {
    const found = clientList.find((c) => c.Client_ID === clientSelect.value);
    if (found) feeField.setValue(found.Standard_Fee ?? 0);
  });

  const submitBtn = el('button', { type: 'submit', className: 'btn btn--primary btn--full' }, 'Confirm Session');

  const form = el(
    'form',
    {
      className: 'form-stack',
      onSubmit: async (e) => {
        e.preventDefault();
        if (!feeField.validateRequired()) return;
        const conflict = slotChecker.check();
        if (conflict) {
          showToast(formatOverlapMessage(conflict), { isError: true });
          slotChecker.banner.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
          return;
        }
        submitBtn.disabled = true;
        submitBtn.textContent = 'Booking...';
        const res = await bookSession({
          clientId: clientSelect.value,
          date: dateInput.value,
          time: timeInput.value,
          mode: selectedMode,
          feeAmount: feeField.getValue(),
          duration: durationField.getValue(),
          notifyBefore: notifyField.getValue(),
        });
        if (!res?.ok) {
          submitBtn.disabled = false;
          submitBtn.textContent = 'Confirm Session';
          slotChecker.check();
          showToast(res?.error || 'Could not book session', { isError: true });
          return;
        }
        closeSheet();
        showToast('Session booked');
      },
    },
    el('div', { className: 'field' }, el('label', { className: 'field-label' }, 'Client'), clientSelect),
    el(
      'div',
      { className: 'field-row' },
      el('div', { className: 'field' }, el('label', { className: 'field-label' }, 'Date'), dateInput),
      el('div', { className: 'field' }, el('label', { className: 'field-label' }, 'Time'), timeInput)
    ),
    slotChecker.banner,
    el(
      'div',
      { className: 'field' },
      el('label', { className: 'field-label' }, 'Session Mode'),
      el('div', { className: 'segmented' }, btnOnline, btnInPerson)
    ),
    durationField.wrapper,
    feeField.wrapper,
    notifyField.wrapper,
    submitBtn
  );

  openSheet('Book Session', form);
}

// ==========================================================================
// 4. The "Mark Done" Micro-Interaction (Fee Status + Flexible ₹ + Dictation Note)
// ==========================================================================

export function openMarkDoneSheet(session) {
  const client = state.clients.find((c) => c.Client_ID === session.Client_ID);
  const linkedPayment = state.payments.find((p) => p.Session_ID === session.Session_ID);
  const initialFee = linkedPayment ? linkedPayment.Amount : client?.Standard_Fee ?? 1500;

  let paymentChoice =
    linkedPayment?.Status === 'Paid' && linkedPayment.Payment_Mode
      ? linkedPayment.Payment_Mode
      : 'UPI';

  const feeField = createFlexibleFeeField({
    label: 'Session Fee Amount (INR ₹)',
    helper: 'Edit if you agreed a different fee for this session.',
    initialFee,
  });

  const durationField = createDurationField({
    label: 'Session Duration (Minutes)',
    initialMins: session.Duration || 60,
  });

  const doneSlotChecker = createSlotConflictChecker({
    getDate: () => session.Date,
    getTime: () => session.Time,
    getDuration: () => durationField.getValue(),
    excludeSessionId: session.Session_ID,
    minDurationToFlag: parseDurationMins(session.Duration, 60),
  });
  durationField.onChange(() => doneSlotChecker.check());

  const options = [
    { value: 'UPI', label: 'Paid - UPI' },
    { value: 'Cash', label: 'Paid - Cash' },
    { value: 'Bank', label: 'Paid - Bank' },
    { value: 'Pending', label: 'Mark Pending', pendingStyle: true },
  ];

  const optionBtns = options.map((opt) => {
    const btn = el(
      'button',
      {
        type: 'button',
        className: `pay-option ${opt.pendingStyle ? 'pay-option--pending' : ''} ${
          paymentChoice === opt.value ? 'is-selected' : ''
        }`,
        onClick: () => {
          paymentChoice = opt.value;
          optionBtns.forEach((b, idx) => {
            b.classList.toggle('is-selected', options[idx].value === paymentChoice);
          });
        },
      },
      opt.label
    );
    return btn;
  });

  const existingRawNotes = session.Session_Notes || '';
  const tagMatch = existingRawNotes.match(/^\[Check-in:\s*([^\]]+)\]\s*\n?/i);
  let checkInTag = tagMatch ? tagMatch[1].trim() : '';
  const cleanInitialNotes = tagMatch ? existingRawNotes.slice(tagMatch[0].length) : existingRawNotes;

  const checkInOptions = ['Settled', 'Processing', 'Follow-up needed'];
  const checkInBtns = checkInOptions.map((tag) =>
    el(
      'button',
      {
        type: 'button',
        className: `chip-btn ${checkInTag === tag ? 'is-active' : ''}`,
        style:
          checkInTag === tag
            ? 'background: var(--accent); color: #fff; border-color: var(--accent);'
            : '',
        onClick: () => {
          checkInTag = checkInTag === tag ? '' : tag;
          checkInBtns.forEach((b, idx) => {
            const active = checkInOptions[idx] === checkInTag;
            b.classList.toggle('is-active', active);
            b.style.background = active ? 'var(--accent)' : '';
            b.style.color = active ? '#fff' : '';
            b.style.borderColor = active ? 'var(--accent)' : '';
          });
        },
      },
      tag
    )
  );

  const notesField = createDictationField({
    label: 'Quick Session Note (Optional)',
    placeholder: 'Tap Dictate or type key themes, reflections, or observations...',
    value: cleanInitialNotes,
    isLarge: true,
  });

  const nextStepsField = createDictationField({
    label: 'Next Steps (Optional)',
    placeholder: 'Tap a quick phrase or dictate homework / plan...',
    value: session.Next_Steps || '',
    quickChips: ['Grounding exercise', 'Thought journal', 'Breathing practice', 'Weekly check-in'],
  });

  const saveBtn = el('button', { type: 'submit', className: 'btn btn--primary btn--full' }, 'Complete Session');

  const form = el(
    'form',
    {
      className: 'form-stack',
      onSubmit: async (e) => {
        e.preventDefault();
        if (!feeField.validateRequired()) return;
        const conflict = doneSlotChecker.check();
        if (conflict) {
          showToast(formatOverlapMessage(conflict), { isError: true });
          doneSlotChecker.banner.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
          return;
        }
        saveBtn.disabled = true;
        saveBtn.textContent = 'Saving...';
        const bodyNote = notesField.getValue().trim();
        const combinedNotes = checkInTag
          ? bodyNote
            ? `[Check-in: ${checkInTag}]\n${bodyNote}`
            : `[Check-in: ${checkInTag}]`
          : bodyNote;
        const res = await markSessionDone(session.Session_ID, {
          paymentChoice,
          amount: feeField.getValue(),
          duration: durationField.getValue(),
          sessionNotes: combinedNotes,
          nextSteps: nextStepsField.getValue(),
        });
        if (!res?.ok) {
          saveBtn.disabled = false;
          saveBtn.textContent = 'Complete Session';
          doneSlotChecker.check();
          showToast(res?.error || 'Could not update session', { isError: true });
          return;
        }
        closeSheet();
        showToast(
          paymentChoice === 'Pending'
            ? 'Session done · Fee marked pending'
            : `Session done · Paid via ${paymentChoice}`
        );
      },
    },
    el(
      'div',
      { className: 'card', style: 'background: var(--bg-canvas);' },
      el('strong', {}, session.Client_Name),
      el('div', { className: 'card-meta' }, `${formatDateTime(session.Date, session.Time)} · ${session.Mode}`)
    ),
    durationField.wrapper,
    doneSlotChecker.banner,
    feeField.wrapper,
    el(
      'div',
      { className: 'field' },
      el('label', { className: 'field-label' }, 'Fee Status'),
      el('div', { className: 'payment-choice-grid' }, ...optionBtns)
    ),
    el(
      'div',
      { className: 'field' },
      el('label', { className: 'field-label' }, 'Session Check-in Tag (Optional)'),
      el('div', { className: 'fee-presets' }, ...checkInBtns)
    ),
    notesField.wrapper,
    nextStepsField.wrapper,
    saveBtn
  );

  openSheet('Complete Session', form);
}

// ==========================================================================
// 5. Convert Enquiry -> Client (with flexible client Standard_Fee + instant book)
// ==========================================================================

export function openConvertEnquirySheet(enquiry) {
  const ageGenderInput = el('input', {
    type: 'text',
    className: 'input',
    placeholder: 'e.g. 28 / Female (optional)',
  });

  const intakeInput = el('textarea', {
    className: 'textarea',
    placeholder: 'Intake summary...',
  });
  intakeInput.value = enquiry.Brief_Concern || '';

  const feeField = createFlexibleFeeField({
    label: "Client's Standard Fee (INR ₹)",
    helper: 'Each client can have their own agreed rate or sliding-scale fee.',
    initialFee: 1500,
  });

  const bookAfterBtn = el(
    'button',
    { type: 'button', className: 'btn btn--primary btn--full' },
    'Convert & Book First Session'
  );
  const saveOnlyBtn = el(
    'button',
    { type: 'button', className: 'btn btn--outline btn--full' },
    'Convert to Client Only'
  );

  async function handleConvert(openBookingAfter) {
    if (!feeField.validateRequired()) return;
    bookAfterBtn.disabled = true;
    saveOnlyBtn.disabled = true;
    const res = await convertEnquiryToClient(enquiry.Enquiry_ID, {
      standardFee: feeField.getValue(),
      ageGender: ageGenderInput.value,
      intakeSummary: intakeInput.value,
    });
    closeSheet();
    showToast(`${enquiry.Name} added to Clients`);
    if (openBookingAfter && res.client) {
      openBookSessionSheet({ preselectedClientId: res.client.Client_ID });
    }
  }

  bookAfterBtn.addEventListener('click', () => handleConvert(true));
  saveOnlyBtn.addEventListener('click', () => handleConvert(false));

  const body = el(
    'div',
    { className: 'form-stack' },
    el(
      'div',
      { className: 'card', style: 'background: var(--bg-canvas);' },
      el('strong', {}, enquiry.Name),
      el('div', { className: 'card-meta' }, enquiry.Phone)
    ),
    feeField.wrapper,
    el('div', { className: 'field' }, el('label', { className: 'field-label' }, 'Age / Gender (Optional)'), ageGenderInput),
    el('div', { className: 'field' }, el('label', { className: 'field-label' }, 'Intake Summary'), intakeInput),
    bookAfterBtn,
    saveOnlyBtn
  );

  openSheet('Convert to Client', body);
}

// ==========================================================================
// 6. Reschedule / Update Enquiry
// ==========================================================================

export function openUpdateEnquirySheet(enquiry) {
  let status = enquiry.Status || 'New';
  const statuses = ['New', 'Contacted', 'Closed'];

  const statusBtns = statuses.map((s) =>
    el(
      'button',
      {
        type: 'button',
        className: `seg-btn ${status === s ? 'is-active' : ''}`,
        onClick: () => {
          status = s;
          statusBtns.forEach((b, idx) => b.classList.toggle('is-active', statuses[idx] === status));
        },
      },
      s
    )
  );

  const followUpInput = el('input', {
    type: 'date',
    className: 'input',
    value: enquiry.FollowUp_Date || addDaysISO(1),
  });

  const quickDates = el(
    'div',
    { className: 'fee-presets' },
    ...[
      { label: 'Tomorrow', days: 1 },
      { label: 'In 3 days', days: 3 },
      { label: 'Next week', days: 7 },
    ].map((d) =>
      el(
        'button',
        {
          type: 'button',
          className: 'chip-btn',
          onClick: () => {
            followUpInput.value = addDaysISO(d.days);
          },
        },
        d.label
      )
    )
  );

  const notifyField = createNotifyBeforeField({
    label: 'Follow-up Phone Alert',
    options: ENQUIRY_NOTIFY_OPTIONS,
    initialValue: enquiry.Notify_Before || 'morning',
  });

  const notesInput = el('textarea', {
    className: 'textarea',
    placeholder: 'Call outcome or notes...',
  });
  notesInput.value = enquiry.Notes || '';

  const saveBtn = el('button', { type: 'submit', className: 'btn btn--primary btn--full' }, 'Save Update');

  const delBtn = createConfirmDeleteButton({
    label: 'Delete Enquiry',
    confirmLabel: 'Tap again to permanently delete enquiry',
    onConfirm: async () => {
      await deleteEnquiry(enquiry.Enquiry_ID);
      closeSheet();
      showToast('Enquiry deleted');
    },
  });

  const form = el(
    'form',
    {
      className: 'form-stack',
      onSubmit: async (e) => {
        e.preventDefault();
        saveBtn.disabled = true;
        await updateEnquiry(enquiry.Enquiry_ID, {
          Status: status,
          FollowUp_Date: followUpInput.value,
          Notify_Before: notifyField.getValue(),
          Notes: notesInput.value.trim(),
        });
        closeSheet();
        showToast('Enquiry updated');
      },
    },
    el('strong', {}, enquiry.Name),
    el(
      'div',
      { className: 'field' },
      el('label', { className: 'field-label' }, 'Status'),
      el('div', { className: 'segmented segmented--3' }, ...statusBtns)
    ),
    el(
      'div',
      { className: 'field' },
      el('label', { className: 'field-label' }, 'Next Follow-up Date'),
      followUpInput,
      quickDates
    ),
    notifyField.wrapper,
    el('div', { className: 'field' }, el('label', { className: 'field-label' }, 'Notes'), notesInput),
    saveBtn,
    delBtn
  );

  openSheet('Update Enquiry', form);
}

// ==========================================================================
// 7. Mark Payment Paid Sheet (1-tap mode + flexible INR confirmation)
// ==========================================================================

export function openMarkPaidSheet(payment) {
  const feeField = createFlexibleFeeField({
    label: 'Amount Received (INR ₹)',
    helper: 'Confirm or adjust if partial/custom fee was received.',
    initialFee: payment.Amount,
  });

  async function settle(mode) {
    if (!feeField.validateRequired()) return;
    await markPaymentPaid(payment.Payment_ID, mode, feeField.getValue());
    closeSheet();
    showToast(`Marked paid (${formatINR(feeField.getValue())} via ${mode})`, {
      actionLabel: 'Generate Receipt',
      durationMs: 5500,
      onAction: () => openReceiptSheet(payment.Payment_ID),
    });
  }

  const body = el(
    'div',
    { className: 'form-stack' },
    el(
      'div',
      { className: 'card', style: 'background: var(--bg-canvas);' },
      el('strong', {}, payment.Client_Name),
      el('div', { className: 'card-meta tabular' }, `Pending: ${formatINR(payment.Amount)}`)
    ),
    feeField.wrapper,
    el(
      'div',
      { className: 'field' },
      el('label', { className: 'field-label' }, 'Tap Payment Mode to Mark Paid'),
      el(
        'div',
        { className: 'segmented segmented--3' },
        el('button', { type: 'button', className: 'btn btn--primary', onClick: () => settle('UPI') }, 'UPI'),
        el('button', { type: 'button', className: 'btn btn--soft', onClick: () => settle('Cash') }, 'Cash'),
        el('button', { type: 'button', className: 'btn btn--outline', onClick: () => settle('Bank') }, 'Bank')
      )
    )
  );

  openSheet('Mark Fee Paid', body);
}

// ==========================================================================
// 7B. Formal Payment Receipt / Bill Generator Sheet
// ==========================================================================

export function openReceiptSheet(paymentOrOptions = {}) {
  let paymentId = '';
  let receiptId = '';
  let preselectedClientId = '';

  if (typeof paymentOrOptions === 'string') {
    paymentId = paymentOrOptions;
  } else if (paymentOrOptions && typeof paymentOrOptions === 'object') {
    paymentId = paymentOrOptions.paymentId || paymentOrOptions.Payment_ID || '';
    receiptId = paymentOrOptions.receiptId || paymentOrOptions.Receipt_ID || '';
    preselectedClientId = paymentOrOptions.clientId || '';
  }

  let existingReceipt = receiptId
    ? state.receipts.find((r) => r.Receipt_ID === receiptId) || null
    : paymentId
      ? getReceiptByPaymentId(paymentId)
      : null;

  const resolvedPaymentId = paymentId || existingReceipt?.Payment_ID || '';
  const payment = resolvedPaymentId
    ? state.payments.find((p) => p.Payment_ID === resolvedPaymentId) || null
    : null;

  if (paymentId && !payment && !existingReceipt) {
    showToast('Payment record not found', { isError: true });
    return;
  }

  const isStandalone = !payment;
  const session = payment ? state.sessions.find((s) => s.Session_ID === payment.Session_ID) : null;
  const defaultSessionDate = existingReceipt?.Session_Date || session?.Date || payment?.Paid_Date || todayISO();
  const durationLabel = session?.Duration ? `${parseDurationMins(session.Duration, 60)}m` : '60m';

  const normalizedPayMode =
    existingReceipt?.Payment_Mode ||
    (payment?.Payment_Mode === 'Bank' ? 'Bank Transfer' : payment?.Payment_Mode || 'UPI');

  const modes = ['UPI', 'Cash', 'Bank Transfer'];
  let selectedMode = modes.includes(normalizedPayMode) ? normalizedPayMode : 'UPI';

  // Standalone / Cumulative multi-session fields
  const sortedClients = state.clients
    .slice()
    .sort((a, b) => String(a.Name || '').localeCompare(String(b.Name || '')));

  const initialClientId =
    existingReceipt?.Client_ID ||
    preselectedClientId ||
    (!existingReceipt && sortedClients.length ? sortedClients[0].Client_ID : '');
  const matchedClient = sortedClients.find((c) => c.Client_ID === initialClientId) || null;
  const startCustomClient =
    !sortedClients.length ||
    Boolean(existingReceipt && !matchedClient && existingReceipt.Client_Name);

  const clientSelect = isStandalone
    ? el(
        'select',
        { className: 'select' },
        ...sortedClients.map((c) =>
          el(
            'option',
            { value: c.Client_ID, selected: !startCustomClient && c.Client_ID === initialClientId },
            `${c.Name} (${formatINR(c.Standard_Fee || 0)})`
          )
        ),
        el('option', { value: '__custom__', selected: startCustomClient }, 'Other / Type Client Name')
      )
    : null;

  const customClientNameInput = isStandalone
    ? el('input', {
        type: 'text',
        className: 'input',
        placeholder: 'Enter client full name',
        value: existingReceipt?.Client_Name || matchedClient?.Name || '',
      })
    : null;

  const customClientWrap = isStandalone
    ? el(
        'div',
        { className: 'field', hidden: !startCustomClient },
        el('label', { className: 'field-label' }, 'Client Name'),
        customClientNameInput
      )
    : null;

  const issueDateInput = isStandalone
    ? el('input', {
        type: 'date',
        className: 'input',
        value: existingReceipt?.Issue_Date || todayISO(),
        required: true,
      })
    : null;

  // Multi-session line items builder for standalone / cumulative bills
  let lineItems = isStandalone
    ? existingReceipt
      ? parseReceiptLineItems(existingReceipt).map((it) => ({ ...it }))
      : [
          {
            date: todayISO(),
            description: 'Individual Counselling (60m)',
            sessions: 1,
            amount: matchedClient?.Standard_Fee ?? 1500,
          },
        ]
    : [];

  const itemsStack = isStandalone ? el('div', { className: 'receipt-items-stack' }) : null;
  const totalSummaryBar = isStandalone ? el('div', { className: 'receipt-total-bar tabular' }) : null;
  const importPaidBtn = isStandalone
    ? el('button', { type: 'button', className: 'btn btn--outline btn--sm', hidden: true }, '')
    : null;

  function getSelectedStandaloneClient() {
    if (!isStandalone || !clientSelect) return null;
    if (clientSelect.value === '__custom__') return null;
    return sortedClients.find((c) => c.Client_ID === clientSelect.value) || null;
  }

  function refreshImportBtn() {
    if (!importPaidBtn) return;
    const picked = getSelectedStandaloneClient();
    const paidRows = picked
      ? state.payments.filter((p) => p.Client_ID === picked.Client_ID && p.Status === 'Paid')
      : [];
    if (paidRows.length) {
      importPaidBtn.textContent = `Load Paid Sessions (${paidRows.length})`;
      importPaidBtn.hidden = false;
    } else {
      importPaidBtn.hidden = true;
    }
  }

  function updateStandaloneTotals() {
    if (!totalSummaryBar) return;
    const totalCount = lineItems.reduce((sum, it) => sum + (Number(it.sessions) || 1), 0);
    const totalAmt = lineItems.reduce((sum, it) => sum + parseFeeINR(it.amount, 0), 0);
    totalSummaryBar.replaceChildren(
      el('span', {}, `Total Sessions: ${totalCount}`),
      el('strong', {}, `Total: ${formatINR(totalAmt)}`)
    );
  }

  function renderStandaloneItemRows() {
    if (!itemsStack) return;
    itemsStack.replaceChildren(
      ...lineItems.map((item, idx) => {
        const dInput = el('input', {
          type: 'date',
          className: 'input',
          value: item.date || todayISO(),
          required: true,
        });
        dInput.addEventListener('change', () => {
          lineItems[idx].date = dInput.value;
        });

        const aInput = el('input', {
          type: 'number',
          inputMode: 'numeric',
          min: '0',
          step: '1',
          className: 'input tabular',
          placeholder: '₹ Fee',
          value: String(parseFeeINR(item.amount, 0)),
          required: true,
        });
        aInput.addEventListener('input', () => {
          lineItems[idx].amount = parseFeeINR(aInput.value, 0);
          updateStandaloneTotals();
        });

        const descRowInput = el('input', {
          type: 'text',
          className: 'input',
          placeholder: 'e.g. Individual Counselling (60m, Online)',
          value: item.description || '',
          required: true,
        });
        descRowInput.addEventListener('input', () => {
          lineItems[idx].description = descRowInput.value;
        });

        return el(
          'div',
          { className: 'receipt-item-row' },
          el(
            'div',
            { className: 'receipt-item-head' },
            el('span', { className: 'receipt-item-title' }, `Session #${idx + 1}`),
            lineItems.length > 1
              ? el(
                  'button',
                  {
                    type: 'button',
                    className: 'receipt-remove-btn',
                    onClick: () => {
                      lineItems.splice(idx, 1);
                      renderStandaloneItemRows();
                    },
                  },
                  'Remove'
                )
              : null
          ),
          el(
            'div',
            { className: 'field-row' },
            el('div', { className: 'field' }, el('label', { className: 'field-label' }, 'Session Date'), dInput),
            el('div', { className: 'field' }, el('label', { className: 'field-label' }, 'Fee (INR ₹)'), aInput)
          ),
          el('div', { className: 'field' }, el('label', { className: 'field-label' }, 'Session Details'), descRowInput)
        );
      })
    );
    updateStandaloneTotals();
  }

  if (isStandalone) {
    renderStandaloneItemRows();
    refreshImportBtn();

    importPaidBtn.addEventListener('click', () => {
      const picked = getSelectedStandaloneClient();
      if (!picked) return;
      const paidRows = state.payments
        .filter((p) => p.Client_ID === picked.Client_ID && p.Status === 'Paid')
        .map((p) => {
          const ses = state.sessions.find((s) => s.Session_ID === p.Session_ID);
          const dur = ses?.Duration ? `${parseDurationMins(ses.Duration, 60)}m` : '60m';
          const modePart = ses?.Mode ? `, ${ses.Mode}` : '';
          return {
            date: ses?.Date || p.Paid_Date || todayISO(),
            description: `Individual Counselling (${dur}${modePart})`,
            sessions: 1,
            amount: parseFeeINR(p.Amount, 0),
          };
        })
        .sort((a, b) => String(a.date).localeCompare(String(b.date)));
      if (!paidRows.length) return;
      lineItems = paidRows;
      renderStandaloneItemRows();
      showToast(`Loaded ${paidRows.length} paid session(s)`);
    });

    if (clientSelect) {
      clientSelect.addEventListener('change', () => {
        const val = clientSelect.value;
        const isCustom = val === '__custom__';
        customClientWrap.hidden = !isCustom;
        if (isCustom) {
          if (!existingReceipt) customClientNameInput.value = '';
          customClientNameInput.focus();
        } else {
          const picked = sortedClients.find((c) => c.Client_ID === val);
          if (picked) {
            customClientNameInput.value = picked.Name || '';
            if (!existingReceipt && lineItems.length === 1) {
              lineItems[0].amount = picked.Standard_Fee ?? 1500;
              renderStandaloneItemRows();
            }
          }
        }
        refreshImportBtn();
      });
    }
  }

  const addItemBtn = isStandalone
    ? el(
        'button',
        {
          type: 'button',
          className: 'btn btn--soft btn--sm',
          onClick: () => {
            const last = lineItems[lineItems.length - 1];
            const picked = getSelectedStandaloneClient();
            lineItems.push({
              date: last?.date || todayISO(),
              description: last?.description || 'Individual Counselling (60m)',
              sessions: 1,
              amount: picked?.Standard_Fee ?? last?.amount ?? 1500,
            });
            renderStandaloneItemRows();
          },
        },
        '+ Add Session Date'
      )
    : null;

  const descInput = !isStandalone
    ? el('input', {
        type: 'text',
        className: 'input',
        value: existingReceipt?.Description || `Individual Counselling (${durationLabel})`,
        required: true,
      })
    : null;

  const countInput = !isStandalone
    ? el('input', {
        type: 'number',
        inputMode: 'numeric',
        min: '1',
        step: '1',
        className: 'input tabular',
        value: String(existingReceipt?.Sessions_Count || 1),
        required: true,
      })
    : null;

  const refInput = el('input', {
    type: 'text',
    className: 'input',
    placeholder: 'Optional UPI Ref / Transaction ID',
    value: existingReceipt?.Reference_ID || '',
  });

  const modeBtns = modes.map((m) =>
    el(
      'button',
      {
        type: 'button',
        className: `seg-btn ${selectedMode === m ? 'is-active' : ''}`,
        onClick: () => {
          selectedMode = m;
          modeBtns.forEach((b, idx) => b.classList.toggle('is-active', modes[idx] === selectedMode));
        },
      },
      m
    )
  );

  const previewHost = el('div', { className: 'receipt-preview-host', hidden: !existingReceipt });

  function renderPreviewSection(receipt) {
    const shareBtn = el(
      'button',
      {
        type: 'button',
        className: 'btn btn--wa btn--full',
        onClick: async () => {
          shareBtn.disabled = true;
          try {
            const res = await shareReceiptPdf(receipt);
            if (res.mode === 'pdf') {
              showToast(`Downloaded ${res.filename} for WhatsApp sharing`);
            } else if (res.mode === 'print') {
              showToast('Opened print/PDF dialog');
            }
          } finally {
            shareBtn.disabled = false;
          }
        },
      },
      'Share PDF (WhatsApp)'
    );

    const dlBtn = el(
      'button',
      {
        type: 'button',
        className: 'btn btn--primary btn--full',
        onClick: () => {
          const res = downloadReceiptPdf(receipt);
          showToast(
            res.mode === 'print' ? 'Opened print/PDF dialog' : `Downloaded ${res.filename}`
          );
        },
      },
      'Download PDF'
    );

    const delStandaloneBtn =
      receipt && !receipt.Payment_ID
        ? createConfirmDeleteButton({
            label: 'Delete Past Receipt',
            confirmLabel: 'Tap again to permanently delete receipt',
            onConfirm: async () => {
              await deleteReceipt(receipt.Receipt_ID);
              closeSheet();
              showToast(`Deleted ${receipt.Receipt_No}`);
            },
          })
        : null;

    previewHost.replaceChildren(
      buildReceiptPreviewNode(receipt),
      el('div', { className: 'receipt-actions-stack' }, shareBtn, dlBtn, delStandaloneBtn)
    );
    previewHost.hidden = false;
  }

  if (existingReceipt) {
    renderPreviewSection(existingReceipt);
  }

  const savePreviewBtn = el(
    'button',
    { type: 'submit', className: 'btn btn--primary btn--full' },
    'Save & Preview Receipt'
  );

  const form = el(
    'form',
    {
      className: 'form-stack',
      onSubmit: async (e) => {
        e.preventDefault();

        let clientId = payment?.Client_ID || '';
        let clientName = payment?.Client_Name || '';
        if (isStandalone) {
          const val = clientSelect.value;
          if (val === '__custom__') {
            clientId = '';
            clientName = customClientNameInput.value.trim();
            if (!clientName) {
              customClientWrap.hidden = false;
              customClientNameInput.focus();
              showToast('Please enter the client name', { isError: true });
              return;
            }
          } else {
            const picked = sortedClients.find((c) => c.Client_ID === val);
            clientId = picked?.Client_ID || '';
            clientName = picked?.Name || customClientNameInput.value.trim();
          }
          if (!lineItems.length) {
            showToast('Add at least one session date.', { isError: true });
            return;
          }
        }

        const submitLineItems = isStandalone
          ? lineItems.map((it) => ({
              date: it.date || todayISO(),
              description: String(it.description || 'Individual Counselling (60m)').trim(),
              sessions: Math.max(1, parseInt(it.sessions, 10) || 1),
              amount: parseFeeINR(it.amount, 0),
            }))
          : [
              {
                date: defaultSessionDate,
                description: descInput.value.trim() || `Individual Counselling (${durationLabel})`,
                sessions: Math.max(1, parseInt(countInput.value, 10) || 1),
                amount: parseFeeINR(payment.Amount, 0),
              },
            ];

        savePreviewBtn.disabled = true;
        savePreviewBtn.textContent = 'Saving...';
        const res = await createOrUpdateReceipt({
          Receipt_ID: existingReceipt?.Receipt_ID || '',
          Payment_ID: payment?.Payment_ID || '',
          Session_ID: payment?.Session_ID || '',
          Client_ID: clientId,
          Client_Name: clientName,
          Session_Date: isStandalone ? submitLineItems[0].date : defaultSessionDate,
          Issue_Date: isStandalone
            ? issueDateInput.value
            : existingReceipt?.Issue_Date || payment?.Paid_Date || todayISO(),
          Description: !isStandalone
            ? descInput.value.trim() || `Individual Counselling (${durationLabel})`
            : undefined,
          Sessions_Count: !isStandalone ? Math.max(1, parseInt(countInput.value, 10) || 1) : undefined,
          Amount: isStandalone
            ? submitLineItems.reduce((sum, it) => sum + it.amount, 0)
            : payment.Amount,
          Payment_Mode: selectedMode,
          Reference_ID: refInput.value.trim(),
          Line_Items: submitLineItems,
        });
        savePreviewBtn.disabled = false;
        savePreviewBtn.textContent = 'Save & Preview Receipt';
        if (!res?.ok) {
          showToast(res?.error || 'Could not save receipt', { isError: true });
          return;
        }
        existingReceipt = res.receipt;
        renderPreviewSection(res.receipt);
        previewHost.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        showToast(res.isNew ? `Receipt ${res.receipt.Receipt_No} created` : `Receipt ${res.receipt.Receipt_No} updated`);
      },
    },
    isStandalone
      ? el(
          'div',
          { className: 'field-helper', style: 'background: var(--bg-canvas); padding: 10px 12px; border-radius: 10px; border: 1px solid var(--border);' },
          'Add one or multiple session dates (for pre-app sessions or cumulative multi-session bills) without altering Sessions or Payments.'
        )
      : el(
          'div',
          { className: 'card', style: 'background: var(--bg-canvas);' },
          el(
            'div',
            { className: 'card-top' },
            el(
              'div',
              {},
              el('strong', {}, payment.Client_Name),
              el('div', { className: 'card-meta' }, `Session Date: ${formatShortDate(defaultSessionDate)} · ${durationLabel}`)
            ),
            el('div', { className: 'tabular', style: 'font-size: 17px; font-weight: 800;' }, formatINR(payment.Amount))
          ),
          existingReceipt
            ? el('div', { className: 'card-meta tabular', style: 'margin-top: 4px;' }, `Receipt No.: ${existingReceipt.Receipt_No}`)
            : null
        ),
    isStandalone ? el('div', { className: 'field' }, el('label', { className: 'field-label' }, 'Client'), clientSelect) : null,
    customClientWrap,
    isStandalone
      ? el('div', { className: 'field' }, el('label', { className: 'field-label' }, 'Receipt Issue Date'), issueDateInput)
      : null,
    isStandalone
      ? el(
          'div',
          { className: 'field' },
          el('label', { className: 'field-label' }, 'Sessions Included in Bill'),
          itemsStack,
          el('div', { className: 'receipt-items-actions' }, addItemBtn, importPaidBtn),
          totalSummaryBar
        )
      : null,
    !isStandalone ? el('div', { className: 'field' }, el('label', { className: 'field-label' }, 'Description'), descInput) : null,
    !isStandalone
      ? el(
          'div',
          { className: 'field-row' },
          el('div', { className: 'field' }, el('label', { className: 'field-label' }, 'Sessions Count'), countInput),
          el('div', { className: 'field' }, el('label', { className: 'field-label' }, 'Reference / UPI ID'), refInput)
        )
      : el('div', { className: 'field' }, el('label', { className: 'field-label' }, 'Reference / UPI ID'), refInput),
    el(
      'div',
      { className: 'field' },
      el('label', { className: 'field-label' }, 'Payment Mode'),
      el('div', { className: 'segmented segmented--3' }, ...modeBtns)
    ),
    savePreviewBtn,
    previewHost
  );

  openSheet(
    existingReceipt
      ? `Receipt · ${existingReceipt.Receipt_No}`
      : isStandalone
        ? 'Past / Cumulative Receipt'
        : 'Generate Payment Receipt',
    form
  );
}

// ==========================================================================
// 8. Edit Client Profile & Edit Session Notes
// ==========================================================================

export function openEditClientSheet(client) {
  let status = client.Status || 'Active';
  const statuses = ['Active', 'Paused', 'Completed'];

  const statusBtns = statuses.map((s) =>
    el(
      'button',
      {
        type: 'button',
        className: `seg-btn ${status === s ? 'is-active' : ''}`,
        onClick: () => {
          status = s;
          statusBtns.forEach((b, idx) => b.classList.toggle('is-active', statuses[idx] === status));
        },
      },
      s
    )
  );

  const ageGenderInput = el('input', {
    type: 'text',
    className: 'input',
    value: client.Age_Gender || '',
    placeholder: 'e.g. 29 / Female',
  });

  const feeField = createFlexibleFeeField({
    label: 'Standard Session Fee (INR ₹)',
    helper: 'Used to pre-fill new bookings for this client.',
    initialFee: client.Standard_Fee ?? 0,
  });

  const intakeField = createDictationField({
    label: 'Intake Summary',
    placeholder: 'Intake background, therapeutic goals, key context...',
    value: client.Intake_Summary || '',
    isLarge: true,
  });

  const saveBtn = el('button', { type: 'submit', className: 'btn btn--primary btn--full' }, 'Save Profile');
  const delBtn = createConfirmDeleteButton({
    label: 'Delete Client Profile',
    confirmLabel: 'Tap again to delete client & sessions',
    onConfirm: async () => {
      await deleteClient(client.Client_ID);
      closeSheet();
      showToast('Client deleted');
    },
  });

  const form = el(
    'form',
    {
      className: 'form-stack',
      onSubmit: async (e) => {
        e.preventDefault();
        if (!feeField.validateRequired()) return;
        saveBtn.disabled = true;
        await updateClient(client.Client_ID, {
          Status: status,
          Age_Gender: ageGenderInput.value.trim(),
          Standard_Fee: feeField.getValue(),
          Intake_Summary: intakeField.getValue().trim(),
        });
        closeSheet();
        showToast('Client profile updated');
      },
    },
    el(
      'div',
      { className: 'field' },
      el('label', { className: 'field-label' }, 'Status'),
      el('div', { className: 'segmented segmented--3' }, ...statusBtns)
    ),
    feeField.wrapper,
    el('div', { className: 'field' }, el('label', { className: 'field-label' }, 'Age / Gender'), ageGenderInput),
    intakeField.wrapper,
    saveBtn,
    delBtn
  );

  openSheet(`Edit ${client.Name}`, form);
}

export function openRescheduleSessionSheet(session) {
  const client = state.clients.find((c) => c.Client_ID === session.Client_ID);
  const linkedPayment = state.payments.find((p) => p.Session_ID === session.Session_ID);

  const dateInput = el('input', { type: 'date', className: 'input', value: session.Date || todayISO(), required: true });
  const timeInput = el('input', { type: 'time', className: 'input', value: session.Time || '16:30', required: true });

  const quickDates = el(
    'div',
    { className: 'fee-presets' },
    ...[
      { label: 'Today', days: 0 },
      { label: 'Tomorrow', days: 1 },
      { label: 'In 3 days', days: 3 },
      { label: 'Next week', days: 7 },
    ].map((d) =>
      el(
        'button',
        {
          type: 'button',
          className: 'chip-btn',
          onClick: () => {
            dateInput.value = addDaysISO(d.days);
            dateInput.dispatchEvent(new Event('change', { bubbles: true }));
          },
        },
        d.label
      )
    )
  );

  let selectedMode = session.Mode || 'Online';
  const btnOnline = el(
    'button',
    { type: 'button', className: `seg-btn ${selectedMode === 'Online' ? 'is-active' : ''}` },
    'Online'
  );
  const btnInPerson = el(
    'button',
    { type: 'button', className: `seg-btn ${selectedMode === 'In-Person' ? 'is-active' : ''}` },
    'In-Person'
  );
  function setMode(m) {
    selectedMode = m;
    btnOnline.classList.toggle('is-active', m === 'Online');
    btnInPerson.classList.toggle('is-active', m === 'In-Person');
  }
  btnOnline.addEventListener('click', () => setMode('Online'));
  btnInPerson.addEventListener('click', () => setMode('In-Person'));

  const durationField = createDurationField({
    label: 'Session Duration (Minutes)',
    initialMins: session.Duration || 60,
  });

  const rescheduleSlotChecker = createSlotConflictChecker({
    getDate: () => dateInput.value,
    getTime: () => timeInput.value,
    getDuration: () => durationField.getValue(),
    excludeSessionId: session.Session_ID,
    onApplySuggestedTime: (freeTime) => {
      timeInput.value = freeTime;
    },
  });

  dateInput.addEventListener('change', () => rescheduleSlotChecker.check());
  dateInput.addEventListener('input', () => rescheduleSlotChecker.check());
  timeInput.addEventListener('change', () => rescheduleSlotChecker.check());
  timeInput.addEventListener('input', () => rescheduleSlotChecker.check());
  durationField.onChange(() => rescheduleSlotChecker.check());

  const canEditFee = !linkedPayment || linkedPayment.Status !== 'Paid';
  const feeField = canEditFee
    ? createFlexibleFeeField({
        label: 'Session Fee (INR ₹)',
        helper: 'Adjust freely if needed for the rescheduled slot.',
        initialFee: linkedPayment ? linkedPayment.Amount : client?.Standard_Fee ?? 1500,
      })
    : null;

  const notifyField = createNotifyBeforeField({
    label: 'Phone Notification Reminder',
    options: SESSION_NOTIFY_OPTIONS,
    initialValue: session.Notify_Before || '30',
  });

  const saveBtn = el('button', { type: 'submit', className: 'btn btn--primary btn--full' }, 'Save Rescheduled Time');
  const delBtn = createConfirmDeleteButton({
    label: 'Cancel & Delete Session',
    confirmLabel: 'Tap again to permanently delete session',
    onConfirm: async () => {
      await deleteSession(session.Session_ID);
      closeSheet();
      showToast('Session cancelled and deleted');
    },
  });

  const form = el(
    'form',
    {
      className: 'form-stack',
      onSubmit: async (e) => {
        e.preventDefault();
        if (feeField && !feeField.validateRequired()) return;
        const conflict = rescheduleSlotChecker.check();
        if (conflict) {
          showToast(formatOverlapMessage(conflict), { isError: true });
          rescheduleSlotChecker.banner.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
          return;
        }
        saveBtn.disabled = true;
        saveBtn.textContent = 'Saving...';
        const res = await rescheduleSession(session.Session_ID, {
          date: dateInput.value,
          time: timeInput.value,
          mode: selectedMode,
          duration: durationField.getValue(),
          feeAmount: feeField ? feeField.getValue() : undefined,
          notifyBefore: notifyField.getValue(),
        });
        if (!res?.ok) {
          saveBtn.disabled = false;
          saveBtn.textContent = 'Save Rescheduled Time';
          rescheduleSlotChecker.check();
          showToast(res?.error || 'Could not reschedule session', { isError: true });
          return;
        }
        closeSheet();
        showToast(`Rescheduled to ${formatDateTime(dateInput.value, timeInput.value)}`);
      },
    },
    el(
      'div',
      { className: 'card', style: 'background: var(--bg-canvas);' },
      el('strong', {}, session.Client_Name),
      el(
        'div',
        { className: 'card-meta' },
        `Current: ${formatDateTime(session.Date, session.Time)} · ${session.Mode}`
      )
    ),
    el(
      'div',
      { className: 'field-row' },
      el('div', { className: 'field' }, el('label', { className: 'field-label' }, 'New Date'), dateInput),
      el('div', { className: 'field' }, el('label', { className: 'field-label' }, 'New Time'), timeInput)
    ),
    quickDates,
    rescheduleSlotChecker.banner,
    el(
      'div',
      { className: 'field' },
      el('label', { className: 'field-label' }, 'Session Mode'),
      el('div', { className: 'segmented' }, btnOnline, btnInPerson)
    ),
    durationField.wrapper,
    feeField ? feeField.wrapper : null,
    notifyField.wrapper,
    saveBtn,
    delBtn
  );

  openSheet('Reschedule Session', form);
}

export function openEditSessionNotesSheet(session) {
  const durationField = createDurationField({
    label: 'Session Duration (Minutes)',
    initialMins: session.Duration || 60,
  });

  const editSlotChecker = createSlotConflictChecker({
    getDate: () => session.Date,
    getTime: () => session.Time,
    getDuration: () => durationField.getValue(),
    excludeSessionId: session.Session_ID,
    minDurationToFlag: parseDurationMins(session.Duration, 60),
  });
  durationField.onChange(() => editSlotChecker.check());

  const notifyField =
    session.Status === 'Scheduled'
      ? createNotifyBeforeField({
          label: 'Phone Notification Reminder',
          options: SESSION_NOTIFY_OPTIONS,
          initialValue: session.Notify_Before || '30',
        })
      : null;

  const notesField = createDictationField({
    label: 'Session Notes',
    placeholder: 'Tap Dictate or type session notes...',
    value: session.Session_Notes || '',
    isLarge: true,
  });

  const nextField = createDictationField({
    label: 'Next Steps',
    placeholder: 'Next steps or client reflections...',
    value: session.Next_Steps || '',
    quickChips: ['Grounding exercise', 'Thought journal', 'Breathing practice', 'Weekly check-in'],
  });

  const saveBtn = el('button', { type: 'submit', className: 'btn btn--primary btn--full' }, 'Save Notes');
  const delBtn = createConfirmDeleteButton({
    label: 'Delete Session',
    confirmLabel: 'Tap again to delete session & linked fee',
    onConfirm: async () => {
      await deleteSession(session.Session_ID);
      closeSheet();
      showToast('Session deleted');
    },
  });

  const form = el(
    'form',
    {
      className: 'form-stack',
      onSubmit: async (e) => {
        e.preventDefault();
        const conflict = editSlotChecker.check();
        if (conflict) {
          showToast(formatOverlapMessage(conflict), { isError: true });
          editSlotChecker.banner.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
          return;
        }
        saveBtn.disabled = true;
        const res = await updateSessionNotes(session.Session_ID, {
          duration: durationField.getValue(),
          notifyBefore: notifyField ? notifyField.getValue() : session.Notify_Before,
          sessionNotes: notesField.getValue(),
          nextSteps: nextField.getValue(),
        });
        if (!res?.ok) {
          saveBtn.disabled = false;
          editSlotChecker.check();
          showToast(res?.error || 'Could not update session', { isError: true });
          return;
        }
        closeSheet();
        showToast('Session updated');
      },
    },
    el(
      'div',
      { className: 'card', style: 'background: var(--bg-canvas);' },
      el('strong', {}, session.Client_Name),
      el('div', { className: 'card-meta' }, `${formatDateTime(session.Date, session.Time)} · ${session.Mode}`)
    ),
    durationField.wrapper,
    editSlotChecker.banner,
    notifyField ? notifyField.wrapper : null,
    notesField.wrapper,
    nextField.wrapper,
    saveBtn,
    delBtn
  );

  openSheet('Session Details & Notes', form);
}

function createConfirmDeleteButton({ label, confirmLabel, onConfirm }) {
  let armed = false;
  const btn = el(
    'button',
    {
      type: 'button',
      className: 'btn btn--outline btn--full',
      style: 'color: var(--alert-ink); border-color: var(--alert-border);',
      onClick: async () => {
        if (!armed) {
          armed = true;
          btn.textContent = confirmLabel;
          btn.style.background = 'var(--alert-bg)';
          return;
        }
        btn.disabled = true;
        btn.textContent = 'Deleting...';
        await onConfirm();
      },
    },
    label
  );
  return btn;
}

// ==========================================================================
// 9. Settings Sheet (Mock/Live Toggle, Apps Script URL, PIN, WhatsApp Templates)
// ==========================================================================

export function openSettingsSheet() {
  const cfg = loadSettings();
  let useMock = cfg.USE_MOCK_DATA;

  const btnMock = el('button', { type: 'button', className: `seg-btn ${useMock ? 'is-active' : ''}` }, 'Demo (Mock Data)');
  const btnLive = el('button', { type: 'button', className: `seg-btn ${!useMock ? 'is-active' : ''}` }, 'Live Google Sheets');

  function updateModeButtons() {
    btnMock.classList.toggle('is-active', useMock);
    btnLive.classList.toggle('is-active', !useMock);
  }
  btnMock.addEventListener('click', () => {
    useMock = true;
    updateModeButtons();
  });
  btnLive.addEventListener('click', () => {
    useMock = false;
    updateModeButtons();
  });

  const urlInput = el('input', {
    type: 'url',
    className: 'input',
    placeholder: 'https://script.google.com/macros/s/.../exec',
    value: cfg.APPS_SCRIPT_URL || '',
  });

  const tokenInput = el('input', {
    type: 'password',
    className: 'input',
    placeholder: 'Shared secret token from Code.gs',
    value: cfg.API_SECRET_TOKEN || '',
  });

  const newPinInput = el('input', {
    type: 'password',
    inputMode: 'numeric',
    maxLength: 4,
    className: 'input tabular',
    placeholder: 'Leave blank to keep current PIN',
  });

  const tplReminder = el('textarea', { className: 'textarea' });
  tplReminder.value = cfg.WHATSAPP_TEMPLATES.reminder;

  const tplFollowup = el('textarea', { className: 'textarea' });
  tplFollowup.value = cfg.WHATSAPP_TEMPLATES.followup;

  const tplFee = el('textarea', { className: 'textarea' });
  tplFee.value = cfg.WHATSAPP_TEMPLATES.feeReminder;

  const prof = cfg.practiceProfile || {};
  const profNameInput = el('input', {
    type: 'text',
    className: 'input',
    placeholder: '[Counsellor / Practice Name]',
    value: prof.name || '',
  });
  const profQualInput = el('input', {
    type: 'text',
    className: 'input',
    placeholder: 'e.g. M.Sc. Counselling Psychology',
    value: prof.qualifications || '',
  });
  const profPhoneInput = el('input', {
    type: 'tel',
    className: 'input',
    placeholder: '+91 98...',
    value: prof.phone || '',
  });
  const profEmailInput = el('input', {
    type: 'email',
    className: 'input',
    placeholder: 'name@practice.in',
    value: prof.email || '',
  });
  const profCityInput = el('input', {
    type: 'text',
    className: 'input',
    placeholder: 'e.g. Bengaluru',
    value: prof.city || '',
  });
  const profSignatoryInput = el('input', {
    type: 'text',
    className: 'input',
    placeholder: 'Defaults to Practice Name if blank',
    value: prof.signatoryName || '',
  });
  const profFooterInput = el('textarea', {
    className: 'textarea',
    style: 'min-height: 68px;',
    placeholder: 'This is a computer-generated receipt and does not require a physical signature.',
  });
  profFooterInput.value = prof.footerNote || '';

  const practiceProfileSection = el(
    'details',
    { className: 'settings-collapsible' },
    el('summary', { className: 'settings-collapsible-summary' }, 'Receipt / Practice Profile'),
    el(
      'div',
      { className: 'settings-collapsible-body' },
      el('div', { className: 'field' }, el('label', { className: 'field-label' }, 'Practice / Counsellor Name'), profNameInput),
      el('div', { className: 'field' }, el('label', { className: 'field-label' }, 'Qualifications / Title'), profQualInput),
      el(
        'div',
        { className: 'field-row' },
        el('div', { className: 'field' }, el('label', { className: 'field-label' }, 'Phone'), profPhoneInput),
        el('div', { className: 'field' }, el('label', { className: 'field-label' }, 'City'), profCityInput)
      ),
      el('div', { className: 'field' }, el('label', { className: 'field-label' }, 'Email'), profEmailInput),
      el('div', { className: 'field' }, el('label', { className: 'field-label' }, 'Authorized Signatory Name'), profSignatoryInput),
      el('div', { className: 'field' }, el('label', { className: 'field-label' }, 'Receipt Footer Note'), profFooterInput)
    )
  );

  const errorNode = el('p', { className: 'field-error', hidden: true });
  const testStatusNode = el('p', {
    className: 'field-helper',
    style: 'font-weight: 600;',
    hidden: true,
  });

  const testBtn = el(
    'button',
    {
      type: 'button',
      className: 'btn btn--soft btn--full',
      onClick: async () => {
        errorNode.hidden = true;
        testStatusNode.hidden = true;
        const urlVal = urlInput.value.trim();
        const tokVal = tokenInput.value.trim();
        if (!urlVal.startsWith('https://')) {
          errorNode.textContent = 'Enter a valid HTTPS Web App URL before testing.';
          errorNode.hidden = false;
          return;
        }
        testBtn.disabled = true;
        testBtn.textContent = 'Testing connection...';
        try {
          await testLiveConnection(urlVal, tokVal);
          testStatusNode.style.color = 'var(--success-ink)';
          testStatusNode.textContent = 'Connected! All 4 Google Sheet tabs verified.';
          testStatusNode.hidden = false;
        } catch (err) {
          testStatusNode.style.color = 'var(--alert-ink)';
          testStatusNode.textContent = err.message || 'Connection test failed.';
          testStatusNode.hidden = false;
        } finally {
          testBtn.disabled = false;
          testBtn.textContent = 'Test Google Sheets Connection';
        }
      },
    },
    'Test Google Sheets Connection'
  );

  const saveBtn = el('button', { type: 'submit', className: 'btn btn--primary btn--full' }, 'Save Settings');

  const refreshAllBtn = el(
    'button',
    {
      type: 'button',
      className: 'btn btn--soft btn--full',
      onClick: async () => {
        refreshAllBtn.disabled = true;
        refreshAllBtn.textContent = 'Refreshing all data...';
        await refreshFromBackend();
        refreshAllBtn.disabled = false;
        refreshAllBtn.textContent = 'Refresh All Data Now';
        if (state.syncStatus === 'idle') {
          closeSheet();
          showToast('All data refreshed');
        } else {
          showToast(state.lastError || 'Could not refresh right now', { isError: true });
        }
      },
    },
    'Refresh All Data Now'
  );

  const exportBackupBtn = el(
    'button',
    {
      type: 'button',
      className: 'btn btn--outline btn--full',
      onClick: () => {
        const snapshot = {
          exportedAt: new Date().toISOString(),
          enquiries: state.enquiries,
          clients: state.clients,
          sessions: state.sessions,
          payments: state.payments,
          receipts: state.receipts,
        };
        const blob = new Blob([JSON.stringify(snapshot, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `therapist-manager-backup-${todayISO()}.json`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
        showToast('Backup file downloaded');
      },
    },
    'Download Practice Backup (JSON)'
  );

  const resetBtn = el(
    'button',
    {
      type: 'button',
      className: 'btn btn--outline btn--full',
      onClick: async () => {
        await resetDemoData();
        closeSheet();
        showToast('Demo data reset to defaults');
      },
    },
    'Reset Sample Demo Data'
  );

  const forceUpdateBtn = el(
    'button',
    {
      type: 'button',
      className: 'btn btn--outline btn--full',
      onClick: async () => {
        forceUpdateBtn.disabled = true;
        forceUpdateBtn.textContent = 'Checking for latest update...';
        try {
          if ('caches' in window) {
            const keys = await caches.keys();
            await Promise.all(keys.map((k) => caches.delete(k)));
          }
          if ('serviceWorker' in navigator) {
            const regs = await navigator.serviceWorker.getRegistrations();
            await Promise.all(regs.map((r) => r.update()));
          }
        } catch {
          // ignore and reload anyway
        }
        window.location.reload();
      },
    },
    'Check & Install App Update'
  );

  const form = el(
    'form',
    {
      className: 'form-stack',
      onSubmit: async (e) => {
        e.preventDefault();
        errorNode.hidden = true;

        if (!useMock && !urlInput.value.trim().startsWith('https://')) {
          errorNode.textContent = 'Enter a valid HTTPS Google Apps Script Web App URL for Live mode.';
          errorNode.hidden = false;
          return;
        }

        const pinVal = newPinInput.value.trim();
        if (pinVal && !/^\d{4}$/.test(pinVal)) {
          errorNode.textContent = 'Privacy PIN must be exactly 4 digits.';
          errorNode.hidden = false;
          return;
        }

        saveBtn.disabled = true;
        saveBtn.textContent = 'Saving...';

        const nextCfg = {
          ...cfg,
          USE_MOCK_DATA: useMock,
          APPS_SCRIPT_URL: urlInput.value.trim(),
          API_SECRET_TOKEN: tokenInput.value.trim(),
          WHATSAPP_TEMPLATES: {
            reminder: tplReminder.value.trim() || cfg.WHATSAPP_TEMPLATES.reminder,
            followup: tplFollowup.value.trim() || cfg.WHATSAPP_TEMPLATES.followup,
            feeReminder: tplFee.value.trim() || cfg.WHATSAPP_TEMPLATES.feeReminder,
          },
          practiceProfile: {
            name: profNameInput.value.trim() || '[Counsellor / Practice Name]',
            qualifications: profQualInput.value.trim() || '[Qualifications / Title]',
            phone: profPhoneInput.value.trim(),
            email: profEmailInput.value.trim(),
            city: profCityInput.value.trim(),
            signatoryName: profSignatoryInput.value.trim(),
            footerNote:
              profFooterInput.value.trim() ||
              'This is a computer-generated receipt and does not require a physical signature.',
          },
        };

        if (pinVal) {
          nextCfg.PIN_HASH = await hashPin(pinVal);
        }

        saveSettings(nextCfg);
        closeSheet();
        showToast('Settings saved');
        await refreshFromBackend();
      },
    },
    el(
      'div',
      { className: 'field' },
      el('label', { className: 'field-label' }, 'Data Source'),
      el('div', { className: 'segmented' }, btnMock, btnLive)
    ),
    el('div', { className: 'field' }, el('label', { className: 'field-label' }, 'Apps Script Web App URL'), urlInput),
    el('div', { className: 'field' }, el('label', { className: 'field-label' }, 'API Secret Token'), tokenInput),
    testBtn,
    testStatusNode,
    el('div', { className: 'field' }, el('label', { className: 'field-label' }, 'Change 4-Digit Privacy PIN'), newPinInput),
    el(
      'div',
      { className: 'field' },
      el('label', { className: 'field-label' }, 'WhatsApp: Appointment Reminder'),
      tplReminder,
      el('span', { className: 'field-helper' }, 'Placeholders: {name}, {date}, {time}, {mode}')
    ),
    el(
      'div',
      { className: 'field' },
      el('label', { className: 'field-label' }, 'WhatsApp: Enquiry Follow-up'),
      tplFollowup
    ),
    el(
      'div',
      { className: 'field' },
      el('label', { className: 'field-label' }, 'WhatsApp: Polite Fee Bill Reminder'),
      tplFee,
      el('span', { className: 'field-helper' }, 'Placeholders: {name}, {items} (session dates, durations & ₹), {total}')
    ),
    practiceProfileSection,
    errorNode,
    saveBtn,
    el('div', { className: 'field' }, el('label', { className: 'field-label' }, 'Phone Notifications'), createNotificationCard({ mode: 'settings' })),
    refreshAllBtn,
    exportBackupBtn,
    forceUpdateBtn,
    useMock ? resetBtn : null,
    el(
      'p',
      { className: 'field-helper', style: 'text-align: center; margin: 4px 0 0;' },
      'Therapist Manager · Build v17'
    )
  );

  openSheet('Practice Settings', form);
}
