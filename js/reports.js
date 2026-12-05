import { formatDuration, formatINR, formatReadableTime, formatShortDate } from './utils.js';

function escapeHtml(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildWeeklyReportHtml(overview, { forExcel = false } = {}) {
  const convertedCount = Math.max(
    overview.convertedEnquiries.length,
    overview.newClientsInWeek.length
  );

  const sessionRows = overview.sessionsConducted.length
    ? overview.sessionsConducted
        .map(
          (s) => `
      <tr>
        <td>${escapeHtml(formatShortDate(s.Date))}</td>
        <td>${escapeHtml(formatReadableTime(s.Time))}</td>
        <td>${escapeHtml(s.Client_Name)}</td>
        <td>${escapeHtml(s.Mode)}</td>
        <td>${escapeHtml(formatDuration(s.durationMins))}</td>
        <td>${escapeHtml(formatINR(s.amount))}</td>
        <td>${escapeHtml(s.paymentStatus)}</td>
      </tr>`
        )
        .join('')
    : '<tr><td colspan="7">No sessions conducted this week.</td></tr>';

  const leadsRows = overview.leadsReceived.length
    ? overview.leadsReceived
        .map(
          (e) => `
      <tr>
        <td>${escapeHtml(formatShortDate(e.Date))}</td>
        <td>${escapeHtml(e.Name)}</td>
        <td>${escapeHtml(e.Phone)}</td>
        <td>${escapeHtml(e.Status)}</td>
        <td>${escapeHtml(e.Brief_Concern)}</td>
      </tr>`
        )
        .join('')
    : '<tr><td colspan="5">No new leads received this week.</td></tr>';

  const contactedRows = overview.clientsContactedList.length
    ? overview.clientsContactedList
        .map(
          (c) => `
      <tr>
        <td>${escapeHtml(c.name)}</td>
        <td>${escapeHtml(c.kind)}</td>
        <td>${escapeHtml(formatShortDate(c.date))}</td>
      </tr>`
        )
        .join('')
    : '<tr><td colspan="3">No client/lead touchpoints recorded this week.</td></tr>';

  const dormantRows = overview.dormantClients.length
    ? overview.dormantClients
        .map(
          (d) => `
      <tr>
        <td>${escapeHtml(d.client.Name)}</td>
        <td>${escapeHtml(d.client.Phone)}</td>
        <td>${escapeHtml(d.lastDate ? formatShortDate(d.lastDate) : '—')}</td>
        <td>${escapeHtml(d.gapDays)} days ago</td>
        <td>${escapeHtml(formatINR(d.balanceDue))}</td>
      </tr>`
        )
        .join('')
    : '<tr><td colspan="5">No dormant clients (all active clients seen within 21 days).</td></tr>';

  return `<!DOCTYPE html>
<html lang="en"${forExcel ? ' xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel"' : ''}>
<head>
<meta charset="UTF-8">
<title>Therapist Manager — Weekly Overview (${escapeHtml(overview.weekLabel)})</title>
<style>
  body { font-family: Arial, Helvetica, sans-serif; color: #242A28; margin: 24px; line-height: 1.45; }
  h1 { color: #2E5F55; font-size: 20px; margin: 0 0 4px; }
  .sub { color: #5B6763; font-size: 13px; margin: 0 0 18px; }
  h2 { color: #2E5F55; font-size: 15px; margin: 22px 0 8px; border-bottom: 1.5px solid #BDD8D0; padding-bottom: 4px; }
  table { width: 100%; border-collapse: collapse; margin-bottom: 12px; font-size: 12.5px; }
  th, td { border: 1px solid #D6CFC3; padding: 7px 9px; text-align: left; }
  th { background: #EAF3F0; color: #2E5F55; font-weight: bold; }
  .kpi-grid td { width: 20%; text-align: center; background: #FAF8F5; }
  .kpi-val { font-size: 17px; font-weight: bold; display: block; color: #242A28; }
  .kpi-lbl { font-size: 11px; color: #5B6763; }
</style>
</head>
<body>
  <h1>Therapist Manager — Weekly Overview</h1>
  <p class="sub">Week: ${escapeHtml(overview.weekLabel)} (${escapeHtml(overview.weekStart)} to ${escapeHtml(overview.weekEnd)})</p>

  <table class="kpi-grid">
    <tr>
      <td><span class="kpi-val">${overview.sessionsConducted.length}</span><span class="kpi-lbl">Sessions Conducted</span></td>
      <td><span class="kpi-val">${overview.leadsReceived.length}</span><span class="kpi-lbl">Leads Received</span></td>
      <td><span class="kpi-val">${convertedCount}</span><span class="kpi-lbl">Clients Converted</span></td>
      <td><span class="kpi-val">${overview.clientsContactedList.length}</span><span class="kpi-lbl">Clients Contacted</span></td>
      <td><span class="kpi-val">${overview.dormantClients.length}</span><span class="kpi-lbl">Dormant (21d+)</span></td>
    </tr>
  </table>
  <p class="sub">Session Time: ${overview.totalMinutes} mins &nbsp;|&nbsp; Billed: ${escapeHtml(formatINR(overview.billedINR))} &nbsp;|&nbsp; Collected in Week: ${escapeHtml(formatINR(overview.collectedINR))}</p>

  <h2>1. Sessions Conducted (${overview.sessionsConducted.length})</h2>
  <table>
    <thead><tr><th>Date</th><th>Time</th><th>Client</th><th>Mode</th><th>Duration</th><th>Fee</th><th>Payment</th></tr></thead>
    <tbody>${sessionRows}</tbody>
  </table>

  <h2>2. Leads Received (${overview.leadsReceived.length}) &amp; Converted (${convertedCount})</h2>
  <table>
    <thead><tr><th>Date</th><th>Name</th><th>Phone</th><th>Status</th><th>Brief Concern</th></tr></thead>
    <tbody>${leadsRows}</tbody>
  </table>

  <h2>3. Clients &amp; Leads Contacted (${overview.clientsContactedList.length})</h2>
  <table>
    <thead><tr><th>Name</th><th>Touchpoint</th><th>Date</th></tr></thead>
    <tbody>${contactedRows}</tbody>
  </table>

  <h2>4. Dormant Active Clients — Follow-up Needed (${overview.dormantClients.length})</h2>
  <table>
    <thead><tr><th>Client</th><th>Phone</th><th>Last Session</th><th>Inactive For</th><th>Balance Due</th></tr></thead>
    <tbody>${dormantRows}</tbody>
  </table>
</body>
</html>`;
}

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function exportWeeklyWord(overview) {
  const html = buildWeeklyReportHtml(overview);
  const blob = new Blob(['\ufeff', html], { type: 'application/msword' });
  triggerDownload(blob, `therapist-weekly-${overview.weekStart}.doc`);
}

export function exportWeeklyExcel(overview) {
  const html = buildWeeklyReportHtml(overview, { forExcel: true });
  const blob = new Blob(['\ufeff', html], { type: 'application/vnd.ms-excel' });
  triggerDownload(blob, `therapist-weekly-${overview.weekStart}.xls`);
}

export function printWeeklyPdf(overview) {
  const printHost = document.getElementById('print-report');
  if (!printHost) {
    window.print();
    return;
  }
  const html = buildWeeklyReportHtml(overview);
  const bodyMatch = html.match(/<body[^>]*>([\s\S]*)<\/body>/i);
  printHost.innerHTML = bodyMatch ? bodyMatch[1] : html;
  printHost.hidden = false;
  window.print();
  setTimeout(() => {
    printHost.hidden = true;
    printHost.replaceChildren();
  }, 500);
}
