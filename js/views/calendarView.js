import { loadSettings } from '../config.js';
import {
  openBookSessionSheet,
  openConvertEnquirySheet,
  openEditSessionNotesSheet,
  openMarkDoneSheet,
  openNewEnquirySheet,
  openRescheduleSessionSheet,
  openUpdateEnquirySheet,
} from '../components/sheets.js';
import { setState, state } from '../store.js';
import {
  buildWhatsAppUrl,
  el,
  fillTemplate,
  formatDuration,
  formatINR,
  formatReadableDate,
  formatReadableTime,
  svgIcon,
  todayISO,
} from '../utils.js';

const PREV_ICON = `<polyline points="15 18 9 12 15 6"/>`;
const NEXT_ICON = `<polyline points="9 18 15 12 9 6"/>`;
const WA_ICON = `
  <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/>
`;

const MONTHS_FULL = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];
const WEEKDAYS_EN = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

function pad2(n) {
  return String(n).padStart(2, '0');
}

function shiftMonth(year, monthIdx, delta) {
  const d = new Date(year, monthIdx + delta, 1);
  return { year: d.getFullYear(), monthIdx: d.getMonth() };
}

export function renderCalendarView() {
  const today = todayISO();
  const todayParts = today.split('-').map(Number);
  const viewYear = state.calendarYear ?? todayParts[0];
  const viewMonth = state.calendarMonth ?? (todayParts[1] - 1); // 0-indexed
  const selectedDate = state.selectedCalendarDate || today;

  // Map sessions & enquiries by YYYY-MM-DD for O(1) cell rendering
  const sessionsByDate = new Map();
  for (const ses of state.sessions) {
    if (ses.Status === 'Cancelled' || !ses.Date) continue;
    if (!sessionsByDate.has(ses.Date)) sessionsByDate.set(ses.Date, []);
    sessionsByDate.get(ses.Date).push(ses);
  }

  const enquiriesByDate = new Map();
  for (const enq of state.enquiries) {
    if (enq.Status === 'Converted' || enq.Status === 'Closed' || !enq.FollowUp_Date) continue;
    if (!enquiriesByDate.has(enq.FollowUp_Date)) enquiriesByDate.set(enq.FollowUp_Date, []);
    enquiriesByDate.get(enq.FollowUp_Date).push(enq);
  }

  const root = el('div');

  // 1. Month Selector Bar (English Calendar)
  const monthBar = el(
    'div',
    { className: 'cal-header-bar' },
    el(
      'button',
      {
        type: 'button',
        className: 'icon-btn',
        'aria-label': 'Previous month',
        onClick: () => {
          const prev = shiftMonth(viewYear, viewMonth, -1);
          setState({ calendarYear: prev.year, calendarMonth: prev.monthIdx });
        },
      },
      svgIcon(PREV_ICON, 20)
    ),
    el(
      'div',
      { className: 'cal-month-title-wrap' },
      el('h2', { className: 'cal-month-title' }, `${MONTHS_FULL[viewMonth]} ${viewYear}`),
      el(
        'button',
        {
          type: 'button',
          className: 'chip-btn',
          onClick: () =>
            setState({
              calendarYear: todayParts[0],
              calendarMonth: todayParts[1] - 1,
              selectedCalendarDate: today,
            }),
        },
        'Today'
      )
    ),
    el(
      'button',
      {
        type: 'button',
        className: 'icon-btn',
        'aria-label': 'Next month',
        onClick: () => {
          const next = shiftMonth(viewYear, viewMonth, 1);
          setState({ calendarYear: next.year, calendarMonth: next.monthIdx });
        },
      },
      svgIcon(NEXT_ICON, 20)
    )
  );

  // Legend
  const legend = el(
    'div',
    { className: 'cal-legend' },
    el(
      'span',
      { className: 'cal-legend-item' },
      el('span', { className: 'cal-legend-dot cal-legend-dot--ses', 'aria-hidden': 'true' }),
      'Sessions'
    ),
    el(
      'span',
      { className: 'cal-legend-item' },
      el('span', { className: 'cal-legend-dot cal-legend-dot--enq', 'aria-hidden': 'true' }),
      'Enquiry follow-ups'
    )
  );

  // Weekday headers (Mon - Sun)
  const weekdaysRow = el(
    'div',
    { className: 'cal-weekdays' },
    ...WEEKDAYS_EN.map((d) => el('div', { className: 'cal-weekday' }, d))
  );

  // Calendar grid cells
  const firstOfMonth = new Date(viewYear, viewMonth, 1);
  // Convert JS Sun=0..Sat=6 to Mon=0..Sun=6
  const startOffset = (firstOfMonth.getDay() + 6) % 7;
  const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();

  const grid = el('div', { className: 'cal-grid', role: 'grid', 'aria-label': `${MONTHS_FULL[viewMonth]} ${viewYear}` });
  for (let i = 0; i < startOffset; i++) {
    grid.appendChild(el('div', { className: 'cal-cell is-empty', 'aria-hidden': 'true' }));
  }

  for (let day = 1; day <= daysInMonth; day++) {
    const iso = `${viewYear}-${pad2(viewMonth + 1)}-${pad2(day)}`;
    const daySessions = sessionsByDate.get(iso) || [];
    const dayEnquiries = enquiriesByDate.get(iso) || [];
    const isToday = iso === today;
    const isSelected = iso === selectedDate;
    const hasBothOrBusy = daySessions.length || dayEnquiries.length;

    const pillsRow = hasBothOrBusy
      ? el(
          'div',
          { className: 'cal-pills-row' },
          daySessions.length
            ? el('span', { className: 'cal-pill cal-pill--ses tabular' }, `${daySessions.length}S`)
            : null,
          dayEnquiries.length
            ? el('span', { className: 'cal-pill cal-pill--enq tabular' }, `${dayEnquiries.length}E`)
            : null
        )
      : null;

    grid.appendChild(
      el(
        'button',
        {
          type: 'button',
          className: `cal-cell ${isToday ? 'is-today' : ''} ${isSelected ? 'is-selected' : ''} ${
            daySessions.length ? 'has-sessions' : ''
          } ${dayEnquiries.length ? 'has-enquiries' : ''}`,
          'aria-pressed': String(isSelected),
          'aria-label': `${day} ${MONTHS_FULL[viewMonth]}: ${daySessions.length} sessions, ${dayEnquiries.length} enquiries`,
          onClick: () => setState({ selectedCalendarDate: iso }),
        },
        el('span', { className: 'cal-day-num tabular' }, String(day)),
        pillsRow
      )
    );
  }

  root.appendChild(
    el('section', { className: 'card cal-card' }, monthBar, legend, weekdaysRow, grid)
  );

  // 2. Selected Day Agenda Panel (Sessions + Enquiries planned for that date)
  const daySessions = (sessionsByDate.get(selectedDate) || [])
    .slice()
    .sort((a, b) => String(a.Time || '').localeCompare(String(b.Time || '')));
  const dayEnquiries = enquiriesByDate.get(selectedDate) || [];

  const clientById = new Map(state.clients.map((c) => [c.Client_ID, c]));
  const paymentBySessionId = new Map(state.payments.map((p) => [p.Session_ID, p]));
  const templates = loadSettings().WHATSAPP_TEMPLATES;

  const agendaItems = el('div', { className: 'card-stack' });

  if (!daySessions.length && !dayEnquiries.length) {
    agendaItems.appendChild(
      el(
        'div',
        { className: 'empty-card' },
        el('p', { className: 'empty-title' }, 'Nothing planned for this date'),
        el('p', { className: 'empty-desc' }, 'Book a session or schedule an enquiry follow-up on this date.')
      )
    );
  }

  for (const ses of daySessions) {
    const client = clientById.get(ses.Client_ID);
    const payment = paymentBySessionId.get(ses.Session_ID);
    const isDone = ses.Status === 'Done';
    const timeLabel = formatReadableTime(ses.Time);
    const feeAmount = payment ? payment.Amount : client?.Standard_Fee ?? 0;

    const waMsg = fillTemplate(templates.reminder, {
      name: ses.Client_Name,
      date: formatReadableDate(ses.Date),
      time: timeLabel,
      mode: ses.Mode,
    });
    const waUrl = buildWhatsAppUrl(client?.Phone || '', waMsg);

    agendaItems.appendChild(
      el(
        'article',
        { className: `card ${isDone ? 'card--done' : 'card--sessions'}` },
        el(
          'div',
          { className: 'card-top' },
          el(
            'div',
            {},
            el('h3', { className: 'card-title' }, ses.Client_Name),
            el(
              'div',
              { className: 'card-meta tabular' },
              el('strong', {}, timeLabel),
              el('span', {}, '·'),
              el('span', {}, formatDuration(ses.Duration)),
              el('span', { className: 'badge badge--sage' }, ses.Mode),
              el('span', { className: 'badge badge--neutral tabular' }, formatINR(feeAmount))
            )
          ),
          el('span', { className: `badge ${isDone ? 'badge--success' : 'badge--sage'}` }, isDone ? 'Done' : 'Session')
        ),
        el(
          'div',
          { className: 'card-actions' },
          !isDone && waUrl
            ? el(
                'a',
                {
                  href: waUrl,
                  target: '_blank',
                  rel: 'noopener noreferrer',
                  className: 'btn btn--wa btn--grow',
                },
                svgIcon(WA_ICON, 17),
                'WhatsApp'
              )
            : null,
          !isDone
            ? el(
                'button',
                {
                  type: 'button',
                  className: 'btn btn--primary btn--grow',
                  onClick: () => openMarkDoneSheet(ses),
                },
                'Mark Done'
              )
            : el(
                'button',
                {
                  type: 'button',
                  className: 'btn btn--outline btn--grow',
                  onClick: () => openEditSessionNotesSheet(ses),
                },
                'Session Notes'
              ),
          !isDone
            ? el(
                'button',
                {
                  type: 'button',
                  className: 'btn btn--outline',
                  onClick: () => openRescheduleSessionSheet(ses),
                },
                'Reschedule'
              )
            : null
        )
      )
    );
  }

  for (const enq of dayEnquiries) {
    const waMsg = fillTemplate(templates.followup, { name: enq.Name });
    const waUrl = buildWhatsAppUrl(enq.Phone, waMsg);

    agendaItems.appendChild(
      el(
        'article',
        { className: 'card card--highlight' },
        el(
          'div',
          { className: 'card-top' },
          el(
            'div',
            {},
            el('h3', { className: 'card-title' }, enq.Name),
            el('div', { className: 'card-meta' }, `${enq.Phone} · Enquiry Follow-up`)
          ),
          el('span', { className: 'badge badge--warn' }, enq.Status)
        ),
        enq.Brief_Concern ? el('p', { className: 'card-body-text' }, enq.Brief_Concern) : null,
        el(
          'div',
          { className: 'card-actions' },
          waUrl
            ? el(
                'a',
                {
                  href: waUrl,
                  target: '_blank',
                  rel: 'noopener noreferrer',
                  className: 'btn btn--wa btn--grow',
                },
                svgIcon(WA_ICON, 17),
                'WhatsApp'
              )
            : null,
          el(
            'button',
            {
              type: 'button',
              className: 'btn btn--outline',
              onClick: () => openUpdateEnquirySheet(enq),
            },
            'Update'
          ),
          el(
            'button',
            {
              type: 'button',
              className: 'btn btn--warm',
              onClick: () => openConvertEnquirySheet(enq),
            },
            'Convert'
          )
        )
      )
    );
  }

  root.appendChild(
    el(
      'section',
      { className: 'cal-agenda-section' },
      el(
        'div',
        { className: 'cal-agenda-head' },
        el(
          'div',
          {},
          el('h3', { className: 'cal-agenda-title' }, formatReadableDate(selectedDate)),
          el(
            'span',
            { className: 'field-helper tabular' },
            `${daySessions.length} ${daySessions.length === 1 ? 'session' : 'sessions'} · ${dayEnquiries.length} ${
              dayEnquiries.length === 1 ? 'enquiry' : 'enquiries'
            }`
          )
        ),
        el(
          'div',
          { className: 'cal-agenda-quick' },
          el(
            'button',
            {
              type: 'button',
              className: 'chip-btn',
              style: 'background: var(--cat-sessions-bg); color: var(--cat-sessions-ink); border-color: var(--cat-sessions-border);',
              onClick: () => openBookSessionSheet({ preselectedDate: selectedDate }),
            },
            '+ Session'
          ),
          el(
            'button',
            {
              type: 'button',
              className: 'chip-btn',
              style: 'background: var(--cat-followup-bg); color: var(--cat-followup-ink); border-color: var(--cat-followup-border);',
              onClick: () => openNewEnquirySheet({ preselectedDate: selectedDate }),
            },
            '+ Enquiry'
          )
        )
      ),
      agendaItems
    )
  );

  return root;
}
