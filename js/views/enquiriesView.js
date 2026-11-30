import { loadSettings } from '../config.js';
import {
  openConvertEnquirySheet,
  openNewEnquirySheet,
  openUpdateEnquirySheet,
} from '../components/sheets.js';
import { setState, state } from '../store.js';
import {
  buildWhatsAppUrl,
  el,
  fillTemplate,
  formatShortDate,
  svgIcon,
  todayISO,
} from '../utils.js';

const WA_ICON = `
  <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/>
`;

export function renderEnquiriesView() {
  const today = todayISO();
  const templates = loadSettings().WHATSAPP_TEMPLATES;

  const needsFollowUpList = state.enquiries.filter(
    (e) =>
      (e.Status === 'New' || e.Status === 'Contacted') &&
      e.FollowUp_Date &&
      e.FollowUp_Date <= today
  );
  const newList = state.enquiries.filter((e) => e.Status === 'New');

  let filtered = state.enquiries;
  if (state.enquiryFilter === 'needs_followup') {
    filtered = needsFollowUpList;
  } else if (state.enquiryFilter === 'new') {
    filtered = newList;
  }

  const filters = [
    { key: 'needs_followup', label: `Needs Follow-up (${needsFollowUpList.length})` },
    { key: 'new', label: `New (${newList.length})` },
    { key: 'all', label: `All (${state.enquiries.length})` },
  ];

  const filterBar = el(
    'div',
    { className: 'filter-bar', role: 'tablist', 'aria-label': 'Filter enquiries' },
    ...filters.map((f) =>
      el(
        'button',
        {
          type: 'button',
          role: 'tab',
          'aria-selected': String(state.enquiryFilter === f.key),
          className: `pill ${state.enquiryFilter === f.key ? 'is-active' : ''}`,
          onClick: () => setState({ enquiryFilter: f.key }),
        },
        f.label
      )
    )
  );

  const stack = el('div', { className: 'card-stack' });
  if (!filtered.length) {
    stack.appendChild(
      el(
        'div',
        { className: 'empty-card' },
        el('p', { className: 'empty-title' }, 'No enquiries in this view'),
        el(
          'p',
          { className: 'empty-desc' },
          state.enquiryFilter === 'all'
            ? 'Tap + anytime someone reaches out for counselling.'
            : 'Switch to "All" or log a new enquiry.'
        ),
        el(
          'button',
          {
            type: 'button',
            className: 'btn btn--primary',
            onClick: () => openNewEnquirySheet(),
          },
          'Add New Enquiry'
        )
      )
    );
  } else {
    for (const enq of filtered) {
      const isConverted = enq.Status === 'Converted';
      const isClosed = enq.Status === 'Closed';
      const isDue = !isConverted && !isClosed && enq.FollowUp_Date && enq.FollowUp_Date <= today;
      const waMsg = fillTemplate(templates.followup, { name: enq.Name });
      const waUrl = buildWhatsAppUrl(enq.Phone, waMsg);

      const badgeClass =
        enq.Status === 'Converted'
          ? 'badge--success'
          : isDue
          ? 'badge--warn'
          : enq.Status === 'Closed'
          ? 'badge--neutral'
          : 'badge--sage';

      stack.appendChild(
        el(
          'article',
          { className: `card ${isDue ? 'card--highlight' : ''}` },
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
                enq.FollowUp_Date
                  ? el('span', {}, `· Follow-up: ${formatShortDate(enq.FollowUp_Date)}`)
                  : null
              )
            ),
            el('span', { className: `badge ${badgeClass}` }, enq.Status)
          ),
          enq.Brief_Concern ? el('p', { className: 'card-body-text' }, enq.Brief_Concern) : null,
          enq.Notes
            ? el('p', { className: 'card-body-text', style: 'color: var(--text-muted);' }, `Note: ${enq.Notes}`)
            : null,
          el(
            'div',
            { className: 'card-actions' },
            waUrl && !isConverted
              ? el(
                  'a',
                  {
                    href: waUrl,
                    target: '_blank',
                    rel: 'noopener noreferrer',
                    className: 'btn btn--wa',
                  },
                  svgIcon(WA_ICON, 17),
                  'WhatsApp'
                )
              : null,
            !isConverted
              ? el(
                  'button',
                  {
                    type: 'button',
                    className: 'btn btn--outline',
                    onClick: () => openUpdateEnquirySheet(enq),
                  },
                  'Update'
                )
              : null,
            !isConverted
              ? el(
                  'button',
                  {
                    type: 'button',
                    className: 'btn btn--primary btn--grow',
                    onClick: () => openConvertEnquirySheet(enq),
                  },
                  'Convert to Client'
                )
              : null
          )
        )
      );
    }
  }

  return el('div', {}, filterBar, stack);
}
