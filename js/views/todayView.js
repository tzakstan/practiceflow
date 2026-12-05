import { loadSettings } from '../config.js';
import { createNotificationCard, sendWeeklyOverviewPush } from '../notifications.js';
import { exportWeeklyExcel, exportWeeklyWord, printWeeklyPdf } from '../reports.js';
import {
  openBookSessionSheet,
  openConvertEnquirySheet,
  openEditSessionNotesSheet,
  openMarkDoneSheet,
  openMarkPaidSheet,
  openNewEnquirySheet,
  openRescheduleSessionSheet,
  openUpdateEnquirySheet,
  showToast,
} from '../components/sheets.js';
import {
  getClientPendingBillItems,
  getFollowUpsDue,
  getPendingPayments,
  getTodaysSessions,
  getWeeklyOverview,
  saveWeeklyReportToSheets,
  setState,
  state,
} from '../store.js';
import {
  buildClientBillMessage,
  buildWhatsAppUrl,
  el,
  fillTemplate,
  formatDuration,
  formatINR,
  formatReadableDate,
  formatReadableTime,
  formatShortDate,
  svgIcon,
  todayISO,
} from '../utils.js';

const WA_ICON = `
  <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/>
`;

const CALENDAR_ICON = `
  <rect x="3" y="4" width="18" height="18" rx="2" ry="2"/>
  <line x1="16" y1="2" x2="16" y2="6"/>
  <line x1="8" y1="2" x2="8" y2="6"/>
  <line x1="3" y1="10" x2="21" y2="10"/>
`;

const FOLLOWUP_ICON = `
  <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>
`;

const RUPEE_ICON = `
  <path d="M6 3h12"/>
  <path d="M6 8h12"/>
  <path d="m6 13 8.5 8"/>
  <path d="M6 13h3a4 4 0 0 0 0-8"/>
`;

const CHECK_ICON = `<polyline points="20 6 9 17 4 12"/>`;
const CHEVRON_ICON = `<polyline points="6 9 12 15 18 9"/>`;
const WEEKLY_ICON = `
  <line x1="18" y1="20" x2="18" y2="10"/>
  <line x1="12" y1="20" x2="12" y2="4"/>
  <line x1="6" y1="20" x2="6" y2="14"/>
`;

function toggleTodayCategory(key) {
  const next = state.expandedTodayCategory === key ? null : key;
  setState({ expandedTodayCategory: next });
}

function openTodayCategory(key, sectionId) {
  setState({ expandedTodayCategory: key });
  requestAnimationFrame(() => {
    const target = document.getElementById(sectionId);
    if (target) {
      target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  });
}

function buildCategoryHeader({ key, panelId, variant, iconPath, title, subtitle, countLabel, isExpanded }) {
  return el(
    'button',
    {
      type: 'button',
      className: `section-banner section-banner--${variant}`,
      'aria-expanded': String(isExpanded),
      'aria-controls': panelId,
      onClick: () => toggleTodayCategory(key),
    },
    el(
      'div',
      { className: 'section-banner-left' },
      el('div', { className: 'section-icon-badge', 'aria-hidden': 'true' }, svgIcon(iconPath, 18)),
      el(
        'div',
        {},
        el('h2', { className: 'section-banner-title' }, title),
        el('p', { className: 'section-banner-sub' }, subtitle)
      )
    ),
    el(
      'div',
      { className: 'section-banner-right' },
      el('span', { className: 'section-pill-count tabular' }, countLabel),
      el('span', { className: 'section-chevron', 'aria-hidden': 'true' }, svgIcon(CHEVRON_ICON, 18))
    )
  );
}

export function renderTodayView() {
  if (state.isLoading) {
    return el(
      'div',
      { className: 'card-stack' },
      el('div', { className: 'skeleton-card' }),
      el('div', { className: 'skeleton-card' }),
      el('div', { className: 'skeleton-card' })
    );
  }

  const today = todayISO();
  const todaysSessions = getTodaysSessions();
  const completedTodayCount = todaysSessions.filter((s) => s.Status === 'Done').length;
  const followUpsDue = getFollowUpsDue();
  const pendingPayments = getPendingPayments();
  const pendingTotal = pendingPayments.reduce((sum, p) => sum + (Number(p.Amount) || 0), 0);
  const templates = loadSettings().WHATSAPP_TEMPLATES;

  const clientById = new Map(state.clients.map((c) => [c.Client_ID, c]));
  const sessionById = new Map(state.sessions.map((s) => [s.Session_ID, s]));
  const paymentBySessionId = new Map(state.payments.map((p) => [p.Session_ID, p]));

  const root = el('div');

  const expanded = state.expandedTodayCategory;
  const sessionsExpanded = expanded === 'sessions';
  const followupsExpanded = expanded === 'followups';
  const paymentsExpanded = expanded === 'payments';

  // Top Tappable Color-Coded Summary Tiles (tapping opens & scrolls to that category)
  root.appendChild(
    el(
      'section',
      { className: 'stats-strip', 'aria-label': "Today's summary" },
      el(
        'button',
        {
          type: 'button',
          className: 'stat-tile stat-tile--sessions',
          onClick: () => openTodayCategory('sessions', 'section-sessions'),
        },
        el(
          'div',
          { className: 'stat-tile-top' },
          el('span', { className: 'stat-dot', 'aria-hidden': 'true' }),
          el('span', { className: 'stat-label', style: 'margin:0;' }, 'Today')
        ),
        el('span', { className: 'stat-value tabular' }, String(todaysSessions.length)),
        el('span', { className: 'stat-label' }, 'Sessions')
      ),
      el(
        'button',
        {
          type: 'button',
          className: 'stat-tile stat-tile--followups',
          onClick: () => openTodayCategory('followups', 'section-followups'),
        },
        el(
          'div',
          { className: 'stat-tile-top' },
          el('span', { className: 'stat-dot', 'aria-hidden': 'true' }),
          el('span', { className: 'stat-label', style: 'margin:0;' }, 'Enquiries')
        ),
        el('span', { className: 'stat-value tabular' }, String(followUpsDue.length)),
        el('span', { className: 'stat-label' }, 'Follow-ups')
      ),
      el(
        'button',
        {
          type: 'button',
          className: 'stat-tile stat-tile--payments',
          onClick: () => openTodayCategory('payments', 'section-payments'),
        },
        el(
          'div',
          { className: 'stat-tile-top' },
          el('span', { className: 'stat-dot', 'aria-hidden': 'true' }),
          el('span', { className: 'stat-label', style: 'margin:0;' }, 'Fees')
        ),
        el('span', { className: 'stat-value tabular' }, formatINR(pendingTotal)),
        el('span', { className: 'stat-label' }, 'Pending')
      )
    )
  );

  // =========================================================================
  // Category 1: Today's Sessions (Sage Teal Theme)
  // =========================================================================
  const sessionsStack = el('div', { className: 'card-stack' });
  if (!todaysSessions.length) {
    sessionsStack.appendChild(
      el(
        'div',
        { className: 'empty-card' },
        el('p', { className: 'empty-title' }, 'A calm, open day'),
        el('p', { className: 'empty-desc' }, 'No sessions scheduled for today yet.'),
        el(
          'button',
          {
            type: 'button',
            className: 'btn btn--soft',
            onClick: () => openBookSessionSheet(),
          },
          'Book a Session'
        )
      )
    );
  } else {
    for (const ses of todaysSessions) {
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

      sessionsStack.appendChild(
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
            isDone
              ? el(
                  'span',
                  { className: `badge ${payment?.Status === 'Paid' ? 'badge--success' : 'badge--warn'}` },
                  payment?.Status === 'Paid' ? `Done · ${payment.Payment_Mode}` : 'Done · Pending'
                )
              : el('span', { className: 'badge badge--sage' }, 'Scheduled')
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
                  'WhatsApp Reminder'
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
                  svgIcon(CHECK_ICON, 17),
                  'Mark Done'
                )
              : el(
                  'button',
                  {
                    type: 'button',
                    className: 'btn btn--outline btn--grow',
                    onClick: () => openEditSessionNotesSheet(ses),
                  },
                  ses.Session_Notes ? 'Edit Case Note' : 'Add Case Note'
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
              : null,
            client
              ? el(
                  'button',
                  {
                    type: 'button',
                    className: 'btn btn--soft',
                    onClick: () =>
                      setState({ activeTab: 'clients', selectedClientId: client.Client_ID }),
                  },
                  'History'
                )
              : null
          )
        )
      );
    }
  }

  const pctDone = todaysSessions.length
    ? Math.round((completedTodayCount / todaysSessions.length) * 100)
    : 0;

  root.appendChild(
    el(
      'section',
      { id: 'section-sessions', className: `section-block ${sessionsExpanded ? 'is-expanded' : ''}` },
      buildCategoryHeader({
        key: 'sessions',
        panelId: 'panel-sessions',
        variant: 'sessions',
        iconPath: CALENDAR_ICON,
        title: "Today's Sessions",
        subtitle: todaysSessions.length
          ? `${completedTodayCount}/${todaysSessions.length} completed · tap to ${sessionsExpanded ? 'minimise' : 'view'}`
          : `Tap to ${sessionsExpanded ? 'minimise' : 'book or view'}`,
        countLabel: `${todaysSessions.length} ${todaysSessions.length === 1 ? 'session' : 'sessions'}`,
        isExpanded: sessionsExpanded,
      }),
      el(
        'div',
        { id: 'panel-sessions', className: 'section-panel', hidden: !sessionsExpanded },
        todaysSessions.length
          ? el(
              'div',
              { className: 'progress-strip' },
              el(
                'div',
                {
                  className: 'progress-rail',
                  role: 'progressbar',
                  'aria-valuenow': String(pctDone),
                  'aria-valuemin': '0',
                  'aria-valuemax': '100',
                },
                el('div', { className: 'progress-fill', style: `width: ${pctDone}%;` })
              ),
              el('span', { className: 'progress-label tabular' }, `${completedTodayCount}/${todaysSessions.length} done`)
            )
          : null,
        sessionsStack
      )
    )
  );

  // =========================================================================
  // Category 2: Follow-ups Due (Warm Amber / Terracotta Theme)
  // =========================================================================
  const followUpStack = el('div', { className: 'card-stack' });
  if (!followUpsDue.length) {
    followUpStack.appendChild(
      el(
        'div',
        { className: 'empty-card' },
        el('p', { className: 'empty-title' }, 'All caught up on follow-ups'),
        el('p', { className: 'empty-desc' }, 'Any new enquiries due today or overdue will appear here.'),
        el(
          'button',
          {
            type: 'button',
            className: 'btn btn--warm',
            onClick: () => openNewEnquirySheet(),
          },
          'Log Enquiry'
        )
      )
    );
  } else {
    for (const enq of followUpsDue) {
      const isOverdue = enq.FollowUp_Date < today;
      const waMsg = fillTemplate(templates.followup, { name: enq.Name });
      const waUrl = buildWhatsAppUrl(enq.Phone, waMsg);

      followUpStack.appendChild(
        el(
          'article',
          { className: `card ${isOverdue ? 'card--overdue' : 'card--highlight'}` },
          el(
            'div',
            { className: 'card-top' },
            el(
              'div',
              {},
              el('h3', { className: 'card-title' }, enq.Name),
              el(
                'div',
                { className: 'card-meta' },
                el('span', {}, enq.Phone),
                el('span', {}, '·'),
                el('span', {}, `Due ${formatShortDate(enq.FollowUp_Date)}`)
              )
            ),
            el(
              'span',
              { className: `badge ${isOverdue ? 'badge--alert' : 'badge--warn'}` },
              isOverdue ? 'Overdue' : 'Due Today'
            )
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
                  'WhatsApp Follow-up'
                )
              : null,
            el(
              'button',
              {
                type: 'button',
                className: 'btn btn--outline btn--grow',
                onClick: () => openUpdateEnquirySheet(enq),
              },
              'Reschedule / Update'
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
  }

  root.appendChild(
    el(
      'section',
      { id: 'section-followups', className: `section-block ${followupsExpanded ? 'is-expanded' : ''}` },
      buildCategoryHeader({
        key: 'followups',
        panelId: 'panel-followups',
        variant: 'followups',
        iconPath: FOLLOWUP_ICON,
        title: 'Follow-ups Due',
        subtitle: followUpsDue.length
          ? `Warm enquiry check-ins · tap to ${followupsExpanded ? 'minimise' : 'view'}`
          : `All caught up · tap to ${followupsExpanded ? 'minimise' : 'view'}`,
        countLabel: `${followUpsDue.length} due`,
        isExpanded: followupsExpanded,
      }),
      el(
        'div',
        { id: 'panel-followups', className: 'section-panel', hidden: !followupsExpanded },
        followUpStack
      )
    )
  );

  // =========================================================================
  // Category 3: Pending Payments (Muted Plum Theme, INR ₹)
  // =========================================================================
  const paymentsStack = el('div', { className: 'card-stack' });
  if (!pendingPayments.length) {
    paymentsStack.appendChild(
      el(
        'div',
        { className: 'empty-card' },
        el('p', { className: 'empty-title' }, 'No pending fees'),
        el('p', { className: 'empty-desc' }, 'Completed sessions awaiting INR settlement appear here.')
      )
    );
  } else {
    for (const pay of pendingPayments) {
      const client = clientById.get(pay.Client_ID);
      const ses = sessionById.get(pay.Session_ID);
      const dateLabel = ses ? formatShortDate(ses.Date) : 'Recent session';
      const durLabel = ses ? formatDuration(ses.Duration) : '60 mins';
      const clientPendingItems = getClientPendingBillItems(pay.Client_ID);
      const clientPendingTotal = clientPendingItems.reduce((s, it) => s + (Number(it.amount) || 0), 0);
      const waMsg = buildClientBillMessage({
        clientName: pay.Client_Name,
        pendingItems: clientPendingItems.length
          ? clientPendingItems
          : [{ date: ses?.Date, duration: ses?.Duration || 60, mode: ses?.Mode || '', amount: pay.Amount }],
        template: templates.feeReminder,
      });
      const waUrl = buildWhatsAppUrl(client?.Phone || '', waMsg);

      paymentsStack.appendChild(
        el(
          'article',
          { className: 'card card--payments' },
          el(
            'div',
            { className: 'card-top' },
            el(
              'div',
              {},
              el('h3', { className: 'card-title' }, pay.Client_Name),
              el('div', { className: 'card-meta' }, `Session: ${dateLabel} (${durLabel})`)
            ),
            el('span', { className: 'badge badge--plum tabular' }, formatINR(pay.Amount))
          ),
          el(
            'div',
            { className: 'card-actions' },
            el(
              'button',
              {
                type: 'button',
                className: 'btn btn--primary btn--grow',
                onClick: () => openMarkPaidSheet(pay),
              },
              'Mark Paid (UPI / Cash / Bank)'
            ),
            waUrl
              ? el(
                  'a',
                  {
                    href: waUrl,
                    target: '_blank',
                    rel: 'noopener noreferrer',
                    className: 'btn btn--wa',
                  },
                  svgIcon(WA_ICON, 17),
                  clientPendingItems.length > 1
                    ? `Send Bill (${formatINR(clientPendingTotal)})`
                    : 'Send Bill'
                )
              : null
          )
        )
      );
    }
  }

  root.appendChild(
    el(
      'section',
      { id: 'section-payments', className: `section-block ${paymentsExpanded ? 'is-expanded' : ''}` },
      buildCategoryHeader({
        key: 'payments',
        panelId: 'panel-payments',
        variant: 'payments',
        iconPath: RUPEE_ICON,
        title: 'Pending Payments',
        subtitle: pendingPayments.length
          ? `${pendingPayments.length} awaiting INR settlement · tap to ${paymentsExpanded ? 'minimise' : 'view'}`
          : `No pending fees · tap to ${paymentsExpanded ? 'minimise' : 'view'}`,
        countLabel: formatINR(pendingTotal),
        isExpanded: paymentsExpanded,
      }),
      el('div', { id: 'panel-payments', className: 'section-panel', hidden: !paymentsExpanded }, paymentsStack)
    )
  );

  // ========================================================================
  // Category 4: Weekly Overview (Minimised by default)
  // ========================================================================
  const weeklyOffset = state.weeklyOffset || 0;
  const weeklyOverview = getWeeklyOverview(weeklyOffset);
  const weeklyExpanded = state.expandedTodayCategory === 'weekly';
  const offsetTitle =
    weeklyOffset === 0
      ? 'This Week'
      : weeklyOffset === -1
        ? 'Last Week'
        : `${Math.abs(weeklyOffset)} Weeks Ago`;

  const contactedNode = weeklyOverview.clientsContactedList.length
    ? el(
        'div',
        { className: 'weekly-list' },
        ...weeklyOverview.clientsContactedList.map((item) => {
          const waMsg = `Hi ${item.name.split(' ')[0]}, following up from our recent contact.`;
          return el(
            'div',
            { className: 'weekly-row' },
            el(
              'div',
              { className: 'weekly-row-info' },
              el('div', { className: 'weekly-row-name' }, item.name),
              el('div', { className: 'weekly-row-meta' }, `${item.kind} · ${formatShortDate(item.date)}`)
            ),
            item.phone
              ? el(
                  'a',
                  {
                    className: 'btn btn--wa btn--sm',
                    href: buildWhatsAppUrl(item.phone, waMsg),
                    target: '_blank',
                    rel: 'noopener',
                  },
                  'WhatsApp'
                )
              : null
          );
        })
      )
    : el('p', { className: 'field-helper' }, 'No client touchpoints recorded in this week.');

  const dormantNode = weeklyOverview.dormantClients.length
    ? el(
        'div',
        { className: 'weekly-list' },
        ...weeklyOverview.dormantClients.map(({ client, gapDays, lastDate, balanceDue }) => {
          const firstName = (client.Name || 'there').split(' ')[0];
          const followUpText = `Hi ${firstName}, checking in to see how you have been doing. Would you like to book a session this week?`;
          return el(
            'div',
            { className: 'weekly-row' },
            el(
              'div',
              { className: 'weekly-row-info' },
              el('div', { className: 'weekly-row-name' }, client.Name),
              el(
                'div',
                { className: 'weekly-row-meta' },
                `Last: ${lastDate ? formatShortDate(lastDate) : '—'} · ${gapDays}d dormant${balanceDue > 0 ? ` · Due ${formatINR(balanceDue)}` : ''}`
              )
            ),
            el(
              'div',
              { className: 'weekly-row-actions' },
              client.Phone
                ? el(
                    'a',
                    {
                      className: 'btn btn--wa btn--sm',
                      href: buildWhatsAppUrl(client.Phone, followUpText),
                      target: '_blank',
                      rel: 'noopener',
                    },
                    'Follow Up'
                  )
                : null,
              el(
                'button',
                {
                  type: 'button',
                  className: 'btn btn--soft btn--sm',
                  onClick: () => openBookSessionSheet({ preselectedClientId: client.Client_ID }),
                },
                'Book'
              )
            )
          );
        })
      )
    : el('p', { className: 'field-helper' }, 'All active clients have recent or upcoming sessions.');

  const pushBtn = el(
    'button',
    {
      type: 'button',
      className: 'btn btn--primary btn--full',
      onClick: async () => {
        pushBtn.disabled = true;
        try {
          const res = await sendWeeklyOverviewPush(weeklyOverview);
          if (res.mode === 'cloud') {
            showToast(`Weekly overview pushed (${res.sent || 1} device)`);
          } else {
            showToast('Weekly overview notification shown');
          }
        } catch (err) {
          showToast(err.message || 'Could not send notification', { isError: true });
        } finally {
          pushBtn.disabled = false;
        }
      },
    },
    'Send Weekly Overview Notification'
  );

  const sheetsBtn = el(
    'button',
    {
      type: 'button',
      className: 'btn btn--outline btn--sm',
      onClick: async () => {
        sheetsBtn.disabled = true;
        try {
          const res = await saveWeeklyReportToSheets(weeklyOverview);
          if (res.ok) {
            showToast('Saved to Google Sheets (Weekly_Reports)');
          } else {
            showToast(res.error || 'Could not save to Google Sheets', { isError: true });
          }
        } finally {
          sheetsBtn.disabled = false;
        }
      },
    },
    'Google Sheets'
  );

  const weeklyCard = el(
    'div',
    { className: 'weekly-card' },
    el(
      'div',
      { className: 'weekly-nav' },
      el(
        'button',
        {
          type: 'button',
          className: 'weekly-nav-btn',
          'aria-label': 'Previous week',
          onClick: () => setState({ weeklyOffset: weeklyOffset - 1 }),
        },
        '<'
      ),
      el(
        'div',
        { className: 'weekly-nav-center' },
        el('div', { className: 'weekly-nav-label' }, offsetTitle),
        el('div', { className: 'weekly-nav-sub' }, weeklyOverview.weekLabel)
      ),
      el(
        'button',
        {
          type: 'button',
          className: 'weekly-nav-btn',
          'aria-label': 'Next week',
          disabled: weeklyOffset >= 0,
          onClick: () => setState({ weeklyOffset: Math.min(0, weeklyOffset + 1) }),
        },
        '>'
      )
    ),
    el(
      'div',
      { className: 'weekly-kpi-grid' },
      el(
        'div',
        { className: 'weekly-kpi-tile' },
        el('div', { className: 'weekly-kpi-val tabular' }, String(weeklyOverview.sessionsConducted.length)),
        el('div', { className: 'weekly-kpi-label' }, 'Sessions Conducted'),
        el('div', { className: 'weekly-kpi-meta' }, `${weeklyOverview.totalMinutes} mins · ${weeklyOverview.sessionsScheduled.length} scheduled`)
      ),
      el(
        'div',
        { className: 'weekly-kpi-tile' },
        el('div', { className: 'weekly-kpi-val tabular' }, String(weeklyOverview.leadsReceived.length)),
        el('div', { className: 'weekly-kpi-label' }, 'Leads Received'),
        el('div', { className: 'weekly-kpi-meta' }, `${weeklyOverview.contactedEnquiries.length} marked contacted`)
      ),
      el(
        'div',
        { className: 'weekly-kpi-tile' },
        el('div', { className: 'weekly-kpi-val tabular' }, String(weeklyOverview.convertedEnquiries.length)),
        el('div', { className: 'weekly-kpi-label' }, 'Clients Converted'),
        el('div', { className: 'weekly-kpi-meta' }, `${weeklyOverview.newClientsInWeek.length} total added in week`)
      ),
      el(
        'div',
        { className: 'weekly-kpi-tile' },
        el('div', { className: 'weekly-kpi-val tabular' }, String(weeklyOverview.clientsContactedList.length)),
        el('div', { className: 'weekly-kpi-label' }, 'Clients Contacted'),
        el('div', { className: 'weekly-kpi-meta' }, 'Sessions & enquiry outreach')
      ),
      el(
        'div',
        { className: `weekly-kpi-tile ${weeklyOverview.dormantClients.length ? 'weekly-kpi-tile--warn' : ''}` },
        el('div', { className: 'weekly-kpi-val tabular' }, String(weeklyOverview.dormantClients.length)),
        el('div', { className: 'weekly-kpi-label' }, 'Dormant Clients (21d+)'),
        el('div', { className: 'weekly-kpi-meta' }, 'Active clients needing follow-up')
      ),
      el(
        'div',
        { className: 'weekly-kpi-tile' },
        el('div', { className: 'weekly-kpi-val tabular' }, formatINR(weeklyOverview.collectedINR)),
        el('div', { className: 'weekly-kpi-label' }, 'Fees Collected'),
        el('div', { className: 'weekly-kpi-meta' }, `Billed ${formatINR(weeklyOverview.billedINR)}`)
      )
    ),
    el('h3', { className: 'weekly-subhead' }, `Clients Contacted (${weeklyOverview.clientsContactedList.length})`),
    contactedNode,
    el('h3', { className: 'weekly-subhead' }, `Dormant Clients (${weeklyOverview.dormantClients.length})`),
    dormantNode,
    el('h3', { className: 'weekly-subhead' }, 'Share & Export Report'),
    pushBtn,
    el(
      'div',
      { className: 'weekly-export-grid' },
      el(
        'button',
        {
          type: 'button',
          className: 'btn btn--outline btn--sm',
          onClick: () => {
            exportWeeklyWord(weeklyOverview);
            showToast('Downloaded Word (.doc) report');
          },
        },
        'Word (.doc)'
      ),
      el(
        'button',
        {
          type: 'button',
          className: 'btn btn--outline btn--sm',
          onClick: () => {
            exportWeeklyExcel(weeklyOverview);
            showToast('Downloaded Excel (.xls) report');
          },
        },
        'Excel (.xls)'
      ),
      el(
        'button',
        {
          type: 'button',
          className: 'btn btn--outline btn--sm',
          onClick: () => printWeeklyPdf(weeklyOverview),
        },
        'PDF (Print / Save)'
      ),
      sheetsBtn
    )
  );

  root.appendChild(
    el(
      'section',
      { id: 'section-weekly', className: `section-block ${weeklyExpanded ? 'is-expanded' : ''}` },
      buildCategoryHeader({
        key: 'weekly',
        panelId: 'panel-weekly',
        variant: 'weekly',
        iconPath: WEEKLY_ICON,
        title: 'Weekly Overview',
        subtitle: `${weeklyOverview.weekLabel} · ${weeklyOverview.sessionsConducted.length} conducted · ${weeklyOverview.dormantClients.length} dormant · tap to ${weeklyExpanded ? 'minimise' : 'view'}`,
        countLabel: `${weeklyOverview.sessionsConducted.length} done · ${weeklyOverview.dormantClients.length} dormant`,
        isExpanded: weeklyExpanded,
      }),
      el('div', { id: 'panel-weekly', className: 'section-panel', hidden: !weeklyExpanded }, weeklyCard)
    )
  );

  // Subtle MTEPS-style reminder prompt at bottom of Today (auto-hides once enabled or dismissed)
  root.appendChild(createNotificationCard({ mode: 'banner' }));

  return root;
}
