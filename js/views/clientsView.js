import { loadSettings } from '../config.js';
import {
  openBookSessionSheet,
  openEditClientSheet,
  openEditSessionNotesSheet,
  openMarkDoneSheet,
  openMarkPaidSheet,
  openNewClientSheet,
  openReceiptSheet,
  openRescheduleSessionSheet,
  showToast,
} from '../components/sheets.js';
import {
  deleteClient,
  getClientById,
  getClientPendingBillItems,
  getClientStats,
  getReceiptByPaymentId,
  setState,
  state,
} from '../store.js';
import {
  buildClientBillMessage,
  buildWhatsAppUrl,
  el,
  formatDateTime,
  formatDuration,
  formatINR,
  formatReadableDate,
  svgIcon,
} from '../utils.js';

const SEARCH_ICON = `
  <circle cx="11" cy="11" r="8"/>
  <line x1="21" y1="21" x2="16.65" y2="16.65"/>
`;
const BACK_ICON = `<polyline points="15 18 9 12 15 6"/>`;
const PHONE_ICON = `
  <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/>
`;
const WA_ICON = `
  <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/>
`;

const expandedSessionIds = new Set();

export function renderClientsView() {
  if (state.selectedClientId) {
    const client = getClientById(state.selectedClientId);
    if (client) return renderClientProfile(client);
  }
  return renderClientDirectory();
}

function renderClientDirectory() {
  const query = state.clientSearch.trim().toLowerCase();
  const filtered = state.clients.filter((c) => {
    if (!query) return true;
    return (
      String(c.Name).toLowerCase().includes(query) ||
      String(c.Phone).toLowerCase().includes(query)
    );
  });

  const searchInput = el('input', {
    type: 'search',
    className: 'search-input',
    placeholder: 'Search client by name or phone...',
    value: state.clientSearch,
    'aria-label': 'Search clients by name or phone',
    onInput: (e) => {
      state.clientSearch = e.target.value;
      // Re-render only list below without stealing search focus
      const listEl = document.getElementById('clients-list-container');
      if (listEl) listEl.replaceChildren(buildClientCards(state.clientSearch));
    },
  });

  const clearBtn = el(
    'button',
    {
      type: 'button',
      className: 'search-clear',
      'aria-label': 'Clear search',
      hidden: !state.clientSearch,
      onClick: () => setState({ clientSearch: '' }),
    },
    '×'
  );

  const searchWrap = el(
    'div',
    { className: 'search-wrap' },
    el('span', { className: 'search-icon' }, svgIcon(SEARCH_ICON, 18)),
    searchInput,
    clearBtn
  );

  const addClientBtn = el(
    'button',
    {
      type: 'button',
      className: 'btn btn--primary btn--full',
      style: 'margin-bottom: 14px;',
      onClick: () => openNewClientSheet(),
    },
    '+ Add Existing Client'
  );

  const listContainer = el('div', { id: 'clients-list-container' }, buildClientCards(state.clientSearch));
  return el('div', {}, searchWrap, addClientBtn, listContainer);
}

function buildClientCards(rawQuery) {
  const query = String(rawQuery || '').trim().toLowerCase();
  const filtered = state.clients.filter((c) => {
    if (!query) return true;
    return (
      String(c.Name).toLowerCase().includes(query) ||
      String(c.Phone).toLowerCase().includes(query)
    );
  });

  if (!filtered.length) {
    return el(
      'div',
      { className: 'empty-card' },
      el('p', { className: 'empty-title' }, query ? 'No matching clients' : 'No clients yet'),
      el(
        'p',
        { className: 'empty-desc' },
        query
          ? 'Try a different name or phone digits.'
          : 'Convert an enquiry to create your first client profile.'
      ),
      query
        ? el(
            'button',
            {
              type: 'button',
              className: 'btn btn--soft',
              onClick: () => setState({ clientSearch: '' }),
            },
            'Clear Search'
          )
        : null
    );
  }

  const stack = el('div', { className: 'card-stack' });
  for (const client of filtered) {
    const stats = getClientStats(client.Client_ID);
    const statusBadge =
      client.Status === 'Active'
        ? 'badge--sage'
        : client.Status === 'Paused'
        ? 'badge--warn'
        : 'badge--neutral';

    stack.appendChild(
      el(
        'article',
        {
          className: 'card',
          style: 'cursor: pointer;',
          onClick: () => setState({ selectedClientId: client.Client_ID }),
        },
        el(
          'div',
          { className: 'card-top' },
          el(
            'div',
            {},
            el('h3', { className: 'card-title' }, client.Name),
            el(
              'div',
              { className: 'card-meta tabular' },
              el('span', {}, client.Phone),
              client.Age_Gender ? el('span', {}, `· ${client.Age_Gender}`) : null
            )
          ),
          el('span', { className: `badge ${statusBadge}` }, client.Status)
        ),
        el(
          'div',
          { className: 'profile-pills' },
          el('span', { className: 'badge badge--neutral tabular' }, `Fee: ${formatINR(client.Standard_Fee || 0)}`),
          el('span', { className: 'badge badge--neutral tabular' }, `${stats.totalSessions} sessions`),
          stats.balanceDue > 0
            ? el('span', { className: 'badge badge--alert tabular' }, `Due: ${formatINR(stats.balanceDue)}`)
            : el('span', { className: 'badge badge--success' }, 'All settled'),
          stats.needsCheckIn
            ? el('span', { className: 'badge badge--warn tabular' }, `${stats.daysSinceLastSession}d · Check-in?`)
            : null
        )
      )
    );
  }
  return stack;
}

function renderClientProfile(client) {
  const stats = getClientStats(client.Client_ID);
  const waUrl = buildWhatsAppUrl(client.Phone, `Hi ${client.Name}, `);
  const telDigits = String(client.Phone || '').replace(/[^\d+]/g, '');

  const root = el('div');

  root.appendChild(
    el(
      'button',
      {
        type: 'button',
        className: 'profile-back',
        onClick: () => setState({ selectedClientId: null }),
      },
      svgIcon(BACK_ICON, 18),
      'All Clients'
    )
  );

  // Header Hero Card
  root.appendChild(
    el(
      'section',
      { className: 'profile-hero' },
      el(
        'div',
        { className: 'card-top' },
        el(
          'div',
          {},
          el('h2', { className: 'card-title', style: 'font-size: 20px;' }, client.Name),
          el(
            'div',
            { className: 'card-meta' },
            el('span', {}, client.Phone),
            client.Age_Gender ? el('span', {}, `· ${client.Age_Gender}`) : null
          )
        ),
        el(
          'div',
          { style: 'display:flex; gap: 4px;' },
          waUrl
            ? el(
                'a',
                {
                  href: waUrl,
                  target: '_blank',
                  rel: 'noopener noreferrer',
                  className: 'icon-btn',
                  style: 'background: #E9F6EF; color: #1F6B45;',
                  'aria-label': `WhatsApp ${client.Name}`,
                },
                svgIcon(WA_ICON, 19)
              )
            : null,
          telDigits
            ? el(
                'a',
                {
                  href: `tel:${telDigits}`,
                  className: 'icon-btn',
                  style: 'background: var(--bg-subtle); color: var(--text-primary);',
                  'aria-label': `Call ${client.Name}`,
                },
                svgIcon(PHONE_ICON, 19)
              )
            : null
        )
      ),
      el(
        'div',
        { className: 'profile-pills' },
        el('span', { className: 'badge badge--sage' }, client.Status),
        el('span', { className: 'badge badge--neutral tabular' }, `Standard Fee: ${formatINR(client.Standard_Fee || 0)}`),
        el('span', { className: 'badge badge--neutral tabular' }, `Total Sessions: ${stats.totalSessions}`),
        el(
          'span',
          { className: `badge ${stats.balanceDue > 0 ? 'badge--alert' : 'badge--success'} tabular` },
          stats.balanceDue > 0 ? `Balance Due: ${formatINR(stats.balanceDue)}` : 'Balance Due: ₹0'
        ),
        stats.needsCheckIn
          ? el('span', { className: 'badge badge--warn tabular' }, `${stats.daysSinceLastSession}d since last session`)
          : null
      ),
      el(
        'div',
        { className: 'card-actions' },
        el(
          'button',
          {
            type: 'button',
            className: 'btn btn--primary btn--grow',
            onClick: () => openBookSessionSheet({ preselectedClientId: client.Client_ID }),
          },
          'Book Session'
        ),
        el(
          'button',
          {
            type: 'button',
            className: 'btn btn--outline',
            onClick: () => openEditClientSheet(client),
          },
          'Edit Intake & Fee'
        ),
        el(
          'button',
          {
            type: 'button',
            className: 'btn btn--outline',
            onClick: () => openReceiptSheet({ clientId: client.Client_ID }),
          },
          'Past / Cumulative Receipt'
        ),
        stats.needsCheckIn && waUrl
          ? el(
              'a',
              {
                href: buildWhatsAppUrl(
                  client.Phone,
                  `Hi ${client.Name}, checking in warmly — it has been a few weeks since our last session. Let me know if you would like to schedule a check-in.`
                ),
                target: '_blank',
                rel: 'noopener noreferrer',
                className: 'btn btn--wa btn--full',
              },
              svgIcon(WA_ICON, 17),
              'Send Gentle Check-in (21d+ inactive)'
            )
          : null,
        (() => {
          const pendingItems = getClientPendingBillItems(client.Client_ID);
          if (!pendingItems.length) return null;
          const billMsg = buildClientBillMessage({
            clientName: client.Name,
            pendingItems,
            template: loadSettings().WHATSAPP_TEMPLATES.feeReminder,
          });
          const billUrl = buildWhatsAppUrl(client.Phone, billMsg);
          if (!billUrl) return null;
          return el(
            'a',
            {
              href: billUrl,
              target: '_blank',
              rel: 'noopener noreferrer',
              className: 'btn btn--wa btn--full',
            },
            svgIcon(WA_ICON, 17),
            `Send Bill on WhatsApp (${pendingItems.length} due · ${formatINR(stats.balanceDue)})`
          );
        })(),
        (() => {
          let armed = false;
          const rmBtn = el(
            'button',
            {
              type: 'button',
              className: 'btn btn--outline btn--full',
              style: 'color: var(--alert-ink); border-color: var(--alert-border);',
              onClick: async () => {
                if (!armed) {
                  armed = true;
                  rmBtn.textContent = 'Tap again to permanently remove client';
                  rmBtn.style.background = 'var(--alert-bg)';
                  return;
                }
                rmBtn.disabled = true;
                rmBtn.textContent = 'Removing...';
                await deleteClient(client.Client_ID);
                showToast(`${client.Name} removed`);
              },
            },
            'Remove Client'
          );
          return rmBtn;
        })()
      )
    )
  );

  // Editable Intake Summary
  root.appendChild(
    el(
      'section',
      { className: 'section-block' },
      el(
        'div',
        { className: 'section-head' },
        el('h3', { className: 'section-title' }, 'Intake Summary')
      ),
      el(
        'div',
        { className: 'card' },
        el(
          'p',
          { className: 'card-body-text', style: 'margin-top: 0;' },
          client.Intake_Summary || 'No intake summary added yet.'
        )
      )
    )
  );

  // Chronological Case History Timeline (Newest on top)
  const timelineWrap = el('div', { className: 'timeline' });

  if (!stats.sessions.length) {
    root.appendChild(
      el(
        'section',
        { className: 'section-block' },
        el('div', { className: 'section-head' }, el('h3', { className: 'section-title' }, 'Case History')),
        el(
          'div',
          { className: 'empty-card' },
          el('p', { className: 'empty-title' }, 'No sessions recorded yet'),
          el('p', { className: 'empty-desc' }, 'Book their first session to start their case timeline.')
        )
      )
    );
    return root;
  }

  for (const ses of stats.sessions) {
    const pay = stats.paymentsBySession.get(ses.Session_ID);
    const isPaid = pay?.Status === 'Paid';
    const isExpanded = expandedSessionIds.has(ses.Session_ID) || ses.Session_Notes || ses.Next_Steps;

    const payLabel = pay
      ? isPaid
        ? `Paid · ${pay.Payment_Mode || 'Done'} (${formatINR(pay.Amount)})`
        : `Pending (${formatINR(pay.Amount)})`
      : 'No fee linked';

    const rawNote = ses.Session_Notes || '';
    const tagMatch = rawNote.match(/^\[Check-in:\s*([^\]]+)\]\s*\n?/i);
    const checkInTag = tagMatch ? tagMatch[1].trim() : '';
    const cleanNoteBody = tagMatch ? rawNote.slice(tagMatch[0].length).trim() : rawNote;

    const notesContainer = el(
      'div',
      { hidden: !expandedSessionIds.has(ses.Session_ID) },
      cleanNoteBody
        ? el('p', { className: 'card-body-text' }, cleanNoteBody)
        : el('p', { className: 'card-body-text', style: 'color: var(--text-muted);' }, 'No session notes recorded yet.'),
      ses.Next_Steps
        ? el(
            'p',
            { className: 'card-body-text', style: 'color: var(--accent-hover); font-weight: 500;' },
            `Next steps: ${ses.Next_Steps}`
          )
        : null
    );

    const toggleBtn = el(
      'button',
      {
        type: 'button',
        className: 'notes-toggle',
        'aria-expanded': String(expandedSessionIds.has(ses.Session_ID)),
        onClick: () => {
          if (expandedSessionIds.has(ses.Session_ID)) {
            expandedSessionIds.delete(ses.Session_ID);
          } else {
            expandedSessionIds.add(ses.Session_ID);
          }
          const open = expandedSessionIds.has(ses.Session_ID);
          notesContainer.hidden = !open;
          toggleBtn.setAttribute('aria-expanded', String(open));
          toggleBtn.lastChild.textContent = open ? 'Hide' : 'View';
        },
      },
      el('span', {}, isExpanded && ses.Session_Notes ? 'Session Notes & Next Steps' : 'Case Notes'),
      el('span', { style: 'color: var(--accent);' }, expandedSessionIds.has(ses.Session_ID) ? 'Hide' : 'View')
    );

    timelineWrap.appendChild(
      el(
        'article',
        { className: 'timeline-item card' },
        el('span', {
          className: `timeline-dot ${pay && !isPaid ? 'timeline-dot--pending' : ''}`,
          'aria-hidden': 'true',
        }),
        el(
          'div',
          { className: 'card-top' },
          el(
            'div',
            {},
            el('strong', { style: 'font-size: 15.5px;' }, formatReadableDate(ses.Date)),
            el(
              'div',
              { className: 'card-meta' },
              `${formatDateTime(ses.Date, ses.Time)} · ${formatDuration(ses.Duration)} · ${ses.Mode}`
            )
          ),
          el('span', { className: `badge ${ses.Status === 'Done' ? 'badge--sage' : 'badge--neutral'}` }, ses.Status)
        ),
        el(
          'div',
          { className: 'profile-pills', style: 'margin-top: 8px;' },
          el(
            'span',
            { className: `badge ${isPaid ? 'badge--success' : 'badge--warn'} tabular` },
            payLabel
          ),
          checkInTag
            ? el(
                'span',
                {
                  className: `badge ${
                    checkInTag === 'Settled'
                      ? 'badge--success'
                      : checkInTag === 'Follow-up needed'
                      ? 'badge--alert'
                      : 'badge--sage'
                  }`,
                },
                checkInTag
              )
            : null
        ),
        toggleBtn,
        notesContainer,
        el(
          'div',
          { className: 'card-actions' },
          ses.Status !== 'Done'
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
                  className: 'btn btn--soft btn--grow',
                  onClick: () => openEditSessionNotesSheet(ses),
                },
                ses.Session_Notes ? 'Edit / Dictate Note' : 'Dictate Session Note'
              ),
          ses.Status !== 'Done'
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
          ses.Status !== 'Done'
            ? el(
                'button',
                {
                  type: 'button',
                  className: 'btn btn--outline',
                  onClick: () => openEditSessionNotesSheet(ses),
                },
                'Notes / Delete'
              )
            : null,
          pay && !isPaid
            ? el(
                'button',
                {
                  type: 'button',
                  className: 'btn btn--warm',
                  onClick: () => openMarkPaidSheet(pay),
                },
                'Mark Paid'
              )
            : null,
          pay && isPaid
            ? (() => {
                const existingReceipt = getReceiptByPaymentId(pay.Payment_ID);
                return el(
                  'button',
                  {
                    type: 'button',
                    className: 'btn btn--outline',
                    onClick: () => openReceiptSheet(pay.Payment_ID),
                  },
                  existingReceipt ? `View Receipt · ${existingReceipt.Receipt_No}` : 'Generate Receipt'
                );
              })()
            : null
        )
      )
    );
  }

  const standaloneReceipts = state.receipts.filter(
    (r) => r.Client_ID === client.Client_ID && !r.Payment_ID
  );
  if (standaloneReceipts.length) {
    const recWrap = el('div', { className: 'card-stack', style: 'margin-bottom: 18px;' });
    for (const rec of standaloneReceipts) {
      recWrap.appendChild(
        el(
          'article',
          { className: 'card card--done' },
          el(
            'div',
            { className: 'card-top' },
            el(
              'div',
              {},
              el('strong', {}, rec.Description || 'Past Session'),
              el(
                'div',
                { className: 'card-meta' },
                `Session: ${formatReadableDate(rec.Session_Date || rec.Issue_Date)} · ${rec.Sessions_Count || 1} session(s) · ${rec.Payment_Mode || 'UPI'}`
              )
            ),
            el(
              'div',
              { style: 'text-align: right;' },
              el('div', { className: 'tabular', style: 'font-weight: 700;' }, formatINR(rec.Amount)),
              el('span', { className: 'badge badge--sage tabular', style: 'margin-top: 4px;' }, rec.Receipt_No)
            )
          ),
          el(
            'div',
            { className: 'card-actions' },
            el(
              'button',
              {
                type: 'button',
                className: 'btn btn--soft btn--sm',
                onClick: () => openReceiptSheet({ receiptId: rec.Receipt_ID }),
              },
              'View / Share PDF'
            )
          )
        )
      );
    }
    root.appendChild(
      el(
        'section',
        { className: 'section-block' },
        el(
          'div',
          { className: 'section-head' },
          el('h3', { className: 'section-title' }, 'Past / Standalone Receipts'),
          el('span', { className: 'section-count tabular' }, `${standaloneReceipts.length}`)
        ),
        recWrap
      )
    );
  }

  root.appendChild(
    el(
      'section',
      { className: 'section-block' },
      el(
        'div',
        { className: 'section-head' },
        el('h3', { className: 'section-title' }, 'Chronological Case History'),
        el('span', { className: 'section-count' }, 'Newest first')
      ),
      timelineWrap
    )
  );

  return root;
}
