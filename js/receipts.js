import { loadSettings } from './config.js';
import { parseReceiptLineItems } from './store.js';
import { amountToIndianWords, el, formatINR } from './utils.js';

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function formatReceiptDate(isoDate) {
  if (!isoDate) return '—';
  const m = String(isoDate).trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return String(isoDate);
  const year = m[1];
  const monthIdx = Number(m[2]) - 1;
  const day = m[3];
  const monthName = MONTHS_SHORT[monthIdx] || m[2];
  return `${day} ${monthName} ${year}`;
}

export function getReceiptFilename(receipt) {
  const no = String(receipt?.Receipt_No || 'RECEIPT').replace(/[^a-zA-Z0-9_-]/g, '');
  const client =
    String(receipt?.Client_Name || 'Client')
      .trim()
      .replace(/[^a-zA-Z0-9\s_-]/g, '')
      .replace(/\s+/g, '_') || 'Client';
  return `${no}_${client}.pdf`;
}

function getProfileData() {
  const profile = loadSettings().practiceProfile || {};
  const name = String(profile.name || '').trim() || '[Counsellor / Practice Name]';
  const qualifications = String(profile.qualifications || '').trim() || '[Qualifications / Title]';
  const contactParts = [profile.phone, profile.email, profile.city]
    .map((v) => String(v || '').trim())
    .filter(Boolean);
  const signatoryName = String(profile.signatoryName || '').trim() || name;
  const footerNote =
    String(profile.footerNote || '').trim() ||
    'This is a computer-generated receipt and does not require a physical signature.';

  return {
    name,
    qualifications,
    contactLine: contactParts.join(' | '),
    signatoryName,
    footerNote,
  };
}

function formatPdfAmount(amount) {
  const numeric = Number(amount);
  const safe = Number.isFinite(numeric) ? Math.max(0, Math.round(numeric)) : 0;
  return `Rs. ${new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 }).format(safe)}`;
}

/**
 * Renders an XSS-safe DOM preview card of the formal Payment Receipt.
 */
export function buildReceiptPreviewNode(receipt, { forPrint = false } = {}) {
  const p = getProfileData();
  const items = parseReceiptLineItems(receipt);
  const totalSessions = items.reduce((sum, it) => sum + (Number(it.sessions) || 1), 0);
  const computedTotal = items.reduce((sum, it) => sum + (Number(it.amount) || 0), 0);
  const amountNum = computedTotal || Number(receipt.Amount) || 0;
  const amountWords = amountToIndianWords(amountNum);
  const issueLabel = formatReceiptDate(receipt.Issue_Date);
  const refValue = String(receipt.Reference_ID || '').trim() || 'N/A';

  return el(
    'div',
    { className: `receipt-paper ${forPrint ? 'receipt-paper--print' : ''}` },
    el(
      'div',
      { className: 'receipt-head' },
      el('div', { className: 'receipt-practice-name' }, p.name),
      el('div', { className: 'receipt-practice-qual' }, p.qualifications),
      p.contactLine ? el('div', { className: 'receipt-practice-contact' }, p.contactLine) : null
    ),
    el('div', { className: 'receipt-title-bar' }, 'PAYMENT RECEIPT'),
    el(
      'div',
      { className: 'receipt-meta-row' },
      el('span', { className: 'receipt-meta-item tabular' }, el('strong', {}, 'Receipt No.: '), receipt.Receipt_No || '—'),
      el('span', { className: 'receipt-meta-item tabular' }, el('strong', {}, 'Date: '), issueLabel)
    ),
    el(
      'div',
      { className: 'receipt-received-from' },
      el('strong', {}, 'Received From: '),
      receipt.Client_Name || '—'
    ),
    el(
      'div',
      { className: 'receipt-table-wrap' },
      el(
        'table',
        { className: 'receipt-table' },
        el(
          'thead',
          {},
          el(
            'tr',
            {},
            el('th', {}, 'Date'),
            el('th', {}, 'Description'),
            el('th', { className: 'receipt-num' }, 'Sessions'),
            el('th', { className: 'receipt-num' }, 'Amount (₹)')
          )
        ),
        el(
          'tbody',
          {},
          ...items.map((it) =>
            el(
              'tr',
              {},
              el('td', { className: 'tabular' }, formatReceiptDate(it.date)),
              el('td', {}, it.description),
              el('td', { className: 'receipt-num tabular' }, String(it.sessions || 1)),
              el('td', { className: 'receipt-num tabular' }, formatINR(it.amount))
            )
          )
        ),
        el(
          'tfoot',
          {},
          el(
            'tr',
            { className: 'receipt-total-row' },
            el('td', { colSpan: 2 }, 'TOTAL PAID'),
            el('td', { className: 'receipt-num tabular' }, String(totalSessions)),
            el('td', { className: 'receipt-num tabular' }, formatINR(amountNum))
          )
        )
      )
    ),
    el(
      'div',
      { className: 'receipt-words' },
      el('strong', {}, 'Amount in Words: '),
      amountWords
    ),
    el(
      'div',
      { className: 'receipt-pay-block' },
      el('div', {}, el('strong', {}, 'Payment Mode: '), receipt.Payment_Mode || 'UPI'),
      el('div', {}, el('strong', {}, 'Reference / UPI ID: '), refValue)
    ),
    el(
      'div',
      { className: 'receipt-footer' },
      el('div', { className: 'receipt-signatory' }, el('strong', {}, 'Authorized Signatory: '), p.signatoryName),
      el('div', { className: 'receipt-disclaimer' }, `(${p.footerNote})`)
    )
  );
}

/**
 * Generates a clean PDF using jsPDF (auto A5 for concise bills, A4 for multi-session cumulative bills).
 */
export function generateReceiptPdfBlob(receipt) {
  const JsPDFCtor = window.jspdf && window.jspdf.jsPDF;
  if (!JsPDFCtor) return null;

  const p = getProfileData();
  const items = parseReceiptLineItems(receipt);
  const totalSessions = items.reduce((sum, it) => sum + (Number(it.sessions) || 1), 0);
  const computedTotal = items.reduce((sum, it) => sum + (Number(it.amount) || 0), 0);
  const amountNum = computedTotal || Number(receipt.Amount) || 0;
  const amountWords = amountToIndianWords(amountNum);
  const issueLabel = formatReceiptDate(receipt.Issue_Date);
  const refValue = String(receipt.Reference_ID || '').trim() || 'N/A';

  const paperFormat = items.length > 6 ? 'a4' : 'a5';
  const doc = new JsPDFCtor({ unit: 'mm', format: paperFormat, orientation: 'portrait' });
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const margin = paperFormat === 'a4' ? 16 : 12;
  const contentW = pageW - margin * 2;

  function drawFrame() {
    doc.setDrawColor(199, 214, 209);
    doc.setLineWidth(0.4);
    doc.roundedRect(8, 8, pageW - 16, pageH - 16, 2.5, 2.5, 'S');
    doc.setFillColor(70, 117, 108);
    doc.rect(8, 8, pageW - 16, 3, 'F');
  }

  drawFrame();

  let y = 19;

  // Header: Practice Name, Qualifications, Phone | Email | City
  doc.setTextColor(27, 43, 40);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(paperFormat === 'a4' ? 15 : 13.5);
  const nameLines = doc.splitTextToSize(p.name, contentW);
  doc.text(nameLines, pageW / 2, y, { align: 'center' });
  y += nameLines.length * 5.2;

  doc.setTextColor(79, 98, 93);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  const qualLines = doc.splitTextToSize(p.qualifications, contentW);
  doc.text(qualLines, pageW / 2, y, { align: 'center' });
  y += qualLines.length * 4.2;

  if (p.contactLine) {
    doc.setFontSize(8.5);
    const contactLines = doc.splitTextToSize(p.contactLine, contentW);
    doc.text(contactLines, pageW / 2, y, { align: 'center' });
    y += contactLines.length * 3.8;
  }

  y += 2;
  doc.setDrawColor(218, 226, 223);
  doc.setLineWidth(0.35);
  doc.line(margin, y, pageW - margin, y);
  y += 6.5;

  // Title banner: PAYMENT RECEIPT
  doc.setFillColor(238, 245, 243);
  doc.roundedRect(margin, y - 4.5, contentW, 8.5, 1.2, 1.2, 'F');
  doc.setTextColor(46, 95, 85);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.text('PAYMENT RECEIPT', pageW / 2, y + 1.2, { align: 'center' });
  y += 10.5;

  // Meta Row: Receipt No. (left) & Date (right)
  doc.setTextColor(27, 43, 40);
  doc.setFontSize(9.5);
  doc.setFont('helvetica', 'bold');
  doc.text(`Receipt No.: ${receipt.Receipt_No || '—'}`, margin, y);
  doc.text(`Date: ${issueLabel}`, pageW - margin, y, { align: 'right' });
  y += 6.5;

  // Received From
  doc.setFont('helvetica', 'bold');
  doc.text('Received From:', margin, y);
  doc.setFont('helvetica', 'normal');
  const rfLines = doc.splitTextToSize(receipt.Client_Name || '—', contentW - 28);
  doc.text(rfLines, margin + 27.5, y);
  y += Math.max(1, rfLines.length) * 4.5 + 3.5;

  // Line-Item Table: Date | Description | Sessions | Amount (INR)
  const dateColW = 24;
  const sessColW = 18;
  const amtColW = 28;
  const descColW = contentW - dateColW - sessColW - amtColW;
  const colDate = margin;
  const colDesc = margin + dateColW;
  const colSess = colDesc + descColW;
  const colRight = pageW - margin;

  function drawTableHeader() {
    doc.setFillColor(70, 117, 108);
    doc.rect(margin, y, contentW, 7.5, 'F');
    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.text('Date', colDate + 2, y + 5);
    doc.text('Description', colDesc + 2, y + 5);
    doc.text('Sessions', colSess + sessColW / 2, y + 5, { align: 'center' });
    doc.text('Amount (INR)', colRight - 2, y + 5, { align: 'right' });
    y += 7.5;
  }

  drawTableHeader();

  // Render every session item cleanly with auto pagination
  for (const it of items) {
    const descText = String(it.description || 'Individual Counselling (60m)');
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.8);
    const descLines = doc.splitTextToSize(descText, descColW - 4);
    const rowH = Math.max(8.5, descLines.length * 4.1 + 3.8);

    if (y + rowH > pageH - 54) {
      doc.addPage();
      drawFrame();
      y = 18;
      drawTableHeader();
    }

    doc.setDrawColor(214, 224, 220);
    doc.setFillColor(255, 255, 255);
    doc.rect(margin, y, contentW, rowH, 'FD');

    doc.setTextColor(27, 43, 40);
    doc.setFont('helvetica', 'normal');
    doc.text(formatReceiptDate(it.date), colDate + 2, y + 5.2);
    doc.text(descLines, colDesc + 2, y + 5.2);
    doc.text(String(it.sessions || 1), colSess + sessColW / 2, y + 5.2, { align: 'center' });
    doc.setFont('helvetica', 'bold');
    doc.text(formatPdfAmount(it.amount), colRight - 2, y + 5.2, { align: 'right' });
    y += rowH;
  }

  if (y + 52 > pageH - 12) {
    doc.addPage();
    drawFrame();
    y = 18;
  }

  // Total Row
  doc.setFillColor(238, 245, 243);
  doc.rect(margin, y, contentW, 8.5, 'FD');
  doc.setTextColor(46, 95, 85);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.text('TOTAL PAID', colDate + 2, y + 5.6);
  doc.text(String(totalSessions), colSess + sessColW / 2, y + 5.6, { align: 'center' });
  doc.text(formatPdfAmount(amountNum), colRight - 2, y + 5.6, { align: 'right' });
  y += 14.5;

  // Amount in Words
  doc.setTextColor(27, 43, 40);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.text('Amount in Words:', margin, y);
  doc.setFont('helvetica', 'normal');
  const wordsLines = doc.splitTextToSize(amountWords, contentW);
  doc.text(wordsLines, margin, y + 4.8);
  y += 5 + wordsLines.length * 4.3 + 4;

  // Payment Block
  doc.setFillColor(248, 250, 249);
  doc.setDrawColor(220, 228, 225);
  doc.roundedRect(margin, y, contentW, 15, 1.5, 1.5, 'FD');
  doc.setFontSize(9);
  doc.setFont('helvetica', 'bold');
  doc.text('Payment Mode:', margin + 3, y + 5.8);
  doc.setFont('helvetica', 'normal');
  doc.text(String(receipt.Payment_Mode || 'UPI'), margin + 29, y + 5.8);

  doc.setFont('helvetica', 'bold');
  doc.text('Reference / UPI ID:', margin + 3, y + 11.6);
  doc.setFont('helvetica', 'normal');
  doc.text(refValue, margin + 35, y + 11.6);
  y += 22;

  // Footer: Authorized Signatory + Computer-generated disclaimer
  const footerY = Math.max(y, pageH - 28);
  doc.setDrawColor(218, 226, 223);
  doc.line(margin, footerY - 5, pageW - margin, footerY - 5);

  doc.setTextColor(27, 43, 40);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.text(`Authorized Signatory: ${p.signatoryName}`, pageW - margin, footerY, { align: 'right' });

  doc.setTextColor(102, 114, 110);
  doc.setFont('helvetica', 'italic');
  doc.setFontSize(7.8);
  const footLines = doc.splitTextToSize(p.footerNote, contentW);
  doc.text(footLines, pageW / 2, footerY + 6.5, { align: 'center' });

  const blob = doc.output('blob');
  return { blob, filename: getReceiptFilename(receipt) };
}

export function printReceiptFallback(receipt) {
  const printHost = document.getElementById('print-report');
  if (!printHost) {
    window.print();
    return;
  }
  printHost.replaceChildren(buildReceiptPreviewNode(receipt, { forPrint: true }));
  printHost.hidden = false;
  window.print();
  setTimeout(() => {
    printHost.hidden = true;
    printHost.replaceChildren();
  }, 500);
}

export function downloadReceiptPdf(receipt) {
  const generated = generateReceiptPdfBlob(receipt);
  if (!generated) {
    printReceiptFallback(receipt);
    return { mode: 'print', filename: getReceiptFilename(receipt) };
  }
  const url = URL.createObjectURL(generated.blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = generated.filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1200);
  return { mode: 'pdf', filename: generated.filename };
}

export async function shareReceiptPdf(receipt) {
  const generated = generateReceiptPdfBlob(receipt);
  if (!generated) {
    printReceiptFallback(receipt);
    return { mode: 'print', filename: getReceiptFilename(receipt) };
  }

  const file = new File([generated.blob], generated.filename, { type: 'application/pdf' });
  const canShareFile =
    typeof navigator !== 'undefined' &&
    typeof navigator.share === 'function' &&
    typeof navigator.canShare === 'function' &&
    navigator.canShare({ files: [file] });

  if (canShareFile) {
    try {
      await navigator.share({
        files: [file],
        title: receipt.Receipt_No || 'Payment Receipt',
        text: `Payment Receipt ${receipt.Receipt_No || ''} — ${receipt.Client_Name || ''}`.trim(),
      });
      return { mode: 'shared', filename: generated.filename };
    } catch (err) {
      if (err && err.name === 'AbortError') {
        return { mode: 'cancelled', filename: generated.filename };
      }
      // Fall through to download if native share failed unexpectedly
    }
  }

  return downloadReceiptPdf(receipt);
}
