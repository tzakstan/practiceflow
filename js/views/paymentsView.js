import { loadSettings } from '../config.js';
import { openMarkPaidSheet, openReceiptSheet } from '../components/sheets.js';
import {
  getClientPendingBillItems,
  getPendingPayments,
  getReceiptByPaymentId,
  setState,
  state,
} from '../store.js';
import {
  buildClientBillMessage,
  buildWhatsAppUrl,
  el,
  formatDuration,
  formatINR,
  formatShortDate,
  svgIcon,
} from '../utils.js';

const WA_ICON = `
  <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/>
`;

export function renderPaymentsView() {
  const templates = loadSettings().WHATSAPP_TEMPLATES;
  const clientById = new Map(state.clients.map((c) => [c.Client_ID, c]));
  const sessionById = new Map(state.sessions.map((s) => [s.Session_ID, s]));

  const pendingList = getPendingPayments();
  const paidList = state.payments.filter((p) => p.Status === 'Paid');

  const pendingTotal = pendingList.reduce((sum, p) => sum + (Number(p.Amount) || 0), 0);
  const paidTotal = paidList.reduce((sum, p) => sum + (Number(p.Amount) || 0), 0);

  let visible = pendingList;
  if (state.paymentFilter === 'paid') visible = paidList;
  if (state.paymentFilter === 'all') visible = [...pendingList, ...paidList];

  const statsRow = el(
    'section',
    { className: 'stats-strip', style: 'grid-template-columns: repeat(2, 1fr);' },
    el(
      'div',
      { className: 'stat-tile stat-tile--payments' },
      el(
        'div',
        { className: 'stat-tile-top' },
        el('span', { className: 'stat-dot', 'aria-hidden': 'true' }),
        el('span', { className: 'stat-label', style: 'margin:0;' }, 'Awaiting')
      ),
      el('span', { className: 'stat-value tabular' }, formatINR(pendingTotal)),
      el('span', { className: 'stat-label' }, `Pending (${pendingList.length})`)
    ),
    el(
      'div',
      { className: 'stat-tile stat-tile--success' },
      el(
        'div',
        { className: 'stat-tile-top' },
        el('span', { className: 'stat-dot', 'aria-hidden': 'true' }),
        el('span', { className: 'stat-label', style: 'margin:0;' }, 'Settled')
      ),
      el('span', { className: 'stat-value tabular' }, formatINR(paidTotal)),
      el('span', { className: 'stat-label' }, `Collected (${paidList.length})`)
    )
  );

  const filters = [
    { key: 'pending', label: `Pending (${pendingList.length})` },
    { key: 'paid', label: `Paid (${paidList.length})` },
    { key: 'receipts', label: `Receipts (${state.receipts.length})` },
    { key: 'all', label: 'All' },
  ];

  const pastReceiptBtn = el(
    'button',
    {
      type: 'button',
      className: 'btn btn--soft btn--full',
      style: 'margin-bottom: 12px;',
      onClick: () => openReceiptSheet({}),
    },
    '+ Issue Past / Cumulative Receipt'
  );

  const filterBar = el(
    'div',
    { className: 'filter-bar', role: 'tablist', 'aria-label': 'Filter payments' },
    ...filters.map((f) =>
      el(
        'button',
        {
          type: 'button',
          role: 'tab',
          'aria-selected': String(state.paymentFilter === f.key),
          className: `pill ${state.paymentFilter === f.key ? 'is-active' : ''}`,
          onClick: () => setState({ paymentFilter: f.key }),
        },
        f.label
      )
    )
  );

  const stack = el('div', { className: 'card-stack' });
  if (state.paymentFilter === 'receipts') {
    const receiptsSorted = state.receipts
      .slice()
      .sort((a, b) => String(b.Issue_Date || '').localeCompare(String(a.Issue_Date || '')));
    if (!receiptsSorted.length) {
      stack.appendChild(
        el(
          'div',
          { className: 'empty-card' },
          el('p', { className: 'empty-title' }, 'No receipts issued yet'),
          el('p', { className: 'empty-desc' }, 'Tap "+ Issue Past / Pre-App Receipt" above or generate one on any Paid fee.')
        )
      );
    } else {
      for (const rec of receiptsSorted) {
        const isStandalone = !rec.Payment_ID;
        stack.appendChild(
          el(
            'article',
            { className: 'card card--done' },
            el(
              'div',
              { className: 'card-top' },
              el(
                'div',
                {},
                el('h3', { className: 'card-title' }, rec.Client_Name),
                el(
                  'div',
                  { className: 'card-meta' },
                  `${rec.Description || 'Individual Counselling'} · Session ${formatShortDate(rec.Session_Date || rec.Issue_Date)}`
                )
              ),
              el(
                'div',
                { style: 'text-align: right;' },
                el('div', { className: 'tabular', style: 'font-size: 17px; font-weight: 700;' }, formatINR(rec.Amount)),
                el('span', { className: 'badge badge--sage tabular', style: 'margin-top: 4px;' }, rec.Receipt_No)
              )
            ),
            el(
              'div',
              { className: 'card-actions card-actions--between' },
              el(
                'span',
                { className: 'card-meta' },
                `${rec.Payment_Mode || 'UPI'}${isStandalone ? ' · Pre-app / Standalone' : ''}`
              ),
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
    }
  } else if (!visible.length) {
    stack.appendChild(
      el(
        'div',
        { className: 'empty-card' },
        el('p', { className: 'empty-title' }, state.paymentFilter === 'pending' ? 'All fees settled' : 'No payments recorded'),
        el('p', { className: 'empty-desc' }, 'Session fees in INR will appear here automatically when booked or completed.')
      )
    );
  } else {
    for (const pay of visible) {
      const client = clientById.get(pay.Client_ID);
      const ses = sessionById.get(pay.Session_ID);
      const sesDate = ses ? formatShortDate(ses.Date) : 'Session';
      const sesDur = ses ? formatDuration(ses.Duration) : '60 mins';
      const isPaid = pay.Status === 'Paid';
      const existingReceipt = isPaid ? getReceiptByPaymentId(pay.Payment_ID) : null;

      const clientPendingItems = isPaid ? [] : getClientPendingBillItems(pay.Client_ID);
      const clientPendingTotal = clientPendingItems.reduce((s, it) => s + (Number(it.amount) || 0), 0);
      const waMsg = !isPaid
        ? buildClientBillMessage({
            clientName: pay.Client_Name,
            pendingItems: clientPendingItems.length
              ? clientPendingItems
              : [{ date: ses?.Date, duration: ses?.Duration || 60, mode: ses?.Mode || '', amount: pay.Amount }],
            template: templates.feeReminder,
          })
        : '';
      const waUrl = !isPaid ? buildWhatsAppUrl(client?.Phone || '', waMsg) : '';

      stack.appendChild(
        el(
          'article',
          { className: `card ${isPaid ? 'card--done' : 'card--payments'}` },
          el(
            'div',
            { className: 'card-top' },
            el(
              'div',
              {},
              el('h3', { className: 'card-title' }, pay.Client_Name),
              el(
                'div',
                { className: 'card-meta' },
                el('span', {}, `Session: ${sesDate} (${sesDur})`),
                isPaid && pay.Paid_Date
                  ? el('span', {}, `· Paid ${formatShortDate(pay.Paid_Date)}`)
                  : null
              )
            ),
            el(
              'div',
              { style: 'text-align: right;' },
              el('div', { className: 'tabular', style: 'font-size: 17px; font-weight: 700;' }, formatINR(pay.Amount)),
              el(
                'span',
                { className: `badge ${isPaid ? 'badge--success' : 'badge--plum'}`, style: 'margin-top: 4px;' },
                isPaid ? `Paid · ${pay.Payment_Mode || 'Done'}` : 'Pending'
              )
            )
          ),
          !isPaid
            ? el(
                'div',
                { className: 'card-actions' },
                el(
                  'button',
                  {
                    type: 'button',
                    className: 'btn btn--primary btn--grow',
                    onClick: () => openMarkPaidSheet(pay),
                  },
                  'Mark Paid'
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
            : el(
                'div',
                { className: 'card-actions card-actions--between' },
                existingReceipt
                  ? el('span', { className: 'badge badge--sage tabular' }, existingReceipt.Receipt_No)
                  : el('span', { className: 'card-meta' }, 'Receipt not issued yet'),
                el(
                  'button',
                  {
                    type: 'button',
                    className: `btn ${existingReceipt ? 'btn--soft' : 'btn--outline'} btn--sm`,
                    onClick: () => openReceiptSheet(pay.Payment_ID),
                  },
                  existingReceipt ? 'View Receipt' : 'Generate Receipt'
                )
              )
        )
      );
    }
  }

  return el('div', {}, statsRow, pastReceiptBtn, filterBar, stack);
}
