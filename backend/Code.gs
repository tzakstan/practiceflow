/**
 * Therapist Manager — Google Apps Script Backend
 * ---------------------------------------------------------------------------
 * Backs the Therapist Manager PWA with 4 structured Google Sheets tabs:
 *   - Enquiries
 *   - Clients
 *   - Sessions
 *   - Payments
 *
 * First-time setup:
 *   1. Open Extensions -> Apps Script in your Google Sheet.
 *   2. Paste this file into Code.gs and save.
 *   3. Select `setupDatabase` from the function dropdown and click Run.
 *   4. Copy the generated API Secret Token from the Execution Log.
 *   5. Click Deploy -> New deployment -> Web app (Execute as: Me, Who has access: Anyone).
 */

var SCHEMA = {
  enquiries: {
    sheetName: 'Enquiries',
    idField: 'Enquiry_ID',
    headers: [
      'Enquiry_ID',
      'Date',
      'Name',
      'Phone',
      'Brief_Concern',
      'Status',
      'FollowUp_Date',
      'Notes',
      'Notify_Before',
    ],
    textCols: [1, 2, 4, 7],
    inrCols: [],
  },
  clients: {
    sheetName: 'Clients',
    idField: 'Client_ID',
    headers: [
      'Client_ID',
      'Name',
      'Phone',
      'Age_Gender',
      'Intake_Summary',
      'Standard_Fee',
      'Status',
      'Created_Date',
    ],
    textCols: [1, 3, 8],
    inrCols: [6],
  },
  sessions: {
    sheetName: 'Sessions',
    idField: 'Session_ID',
    headers: [
      'Session_ID',
      'Client_ID',
      'Client_Name',
      'Date',
      'Time',
      'Mode',
      'Status',
      'Session_Notes',
      'Next_Steps',
      'Duration',
      'Notify_Before',
    ],
    textCols: [1, 2, 4, 5],
    inrCols: [],
  },
  payments: {
    sheetName: 'Payments',
    idField: 'Payment_ID',
    headers: [
      'Payment_ID',
      'Session_ID',
      'Client_ID',
      'Client_Name',
      'Amount',
      'Status',
      'Payment_Mode',
      'Paid_Date',
    ],
    textCols: [1, 2, 3, 8],
    inrCols: [5],
  },
  weeklyReports: {
    sheetName: 'Weekly_Reports',
    idField: 'Report_ID',
    headers: [
      'Report_ID',
      'Week_Range',
      'Generated_At',
      'Sessions_Conducted',
      'Leads_Received',
      'Clients_Converted',
      'Clients_Contacted',
      'Dormant_Clients_Count',
      'Dormant_Client_Names',
      'Revenue_INR',
    ],
    textCols: [1, 2, 3, 9],
    inrCols: [10],
  },
  receipts: {
    sheetName: 'Receipts',
    idField: 'Receipt_ID',
    headers: [
      'Receipt_ID',
      'Receipt_No',
      'Issue_Date',
      'Payment_ID',
      'Session_ID',
      'Client_ID',
      'Client_Name',
      'Session_Date',
      'Description',
      'Sessions_Count',
      'Amount',
      'Payment_Mode',
      'Reference_ID',
      'Created_At',
      'Line_Items',
    ],
    textCols: [1, 2, 3, 4, 5, 6, 8, 13, 14, 15],
    inrCols: [11],
  },
};

/**
 * Optional Push Notifications Config (for closed-app phone reminders via Cloudflare Worker)
 * Paste your deployed Cloudflare Worker URL below, save, then run `setupPushNotifications` once.
 */
var PUSH_WORKER_URL = 'https://practiceflow-push.tzakstan.workers.dev';
var PUSH_RELAY_SECRET = '';
var PUSH_SUBJECT_EMAIL = 'mailto:practiceflow@example.com';

var SECRET_PROP_KEY = 'PRACTICEFLOW_API_TOKEN';
var PUSH_SUB_SHEET = '_PushSubscriptions';
var PROP_PUSH_WORKER = 'PRACTICEFLOW_PUSH_WORKER_URL';
var PROP_PUSH_SECRET = 'PRACTICEFLOW_PUSH_RELAY_SECRET';
var PROP_VAPID_PUB = 'PRACTICEFLOW_VAPID_PUBLIC_KEY';
var PROP_VAPID_PRIV = 'PRACTICEFLOW_VAPID_PRIVATE_JWK';
var PROP_SENT_MAP = 'PRACTICEFLOW_SENT_REMINDERS';

/**
 * Creates the 4 database tabs if missing, applies calm sage headers,
 * freezes row 1, formats INR currency and plain-text date/phone columns,
 * and initializes an API secret token in ScriptProperties.
 */
function ensureSchemaSheet_(ss, def) {
  var sheet = ss.getSheetByName(def.sheetName);
  if (!sheet) {
    sheet = ss.insertSheet(def.sheetName);
  }

  var headers = def.headers;
  var headerRange = sheet.getRange(1, 1, 1, headers.length);
  var existingHeaders = headerRange.getValues()[0];
  var isEmpty = existingHeaders.every(function (cell) {
    return cell === '';
  });

  if (isEmpty) {
    headerRange.setValues([headers]);
  } else {
    // Backfill any newly added trailing schema columns on existing sheets
    for (var h = 0; h < headers.length; h++) {
      if (!existingHeaders[h]) {
        sheet.getRange(1, h + 1).setValue(headers[h]);
      }
    }
  }

  headerRange
    .setBackground('#46756C')
    .setFontColor('#FAF8F5')
    .setFontWeight('bold')
    .setVerticalAlignment('middle');
  sheet.setRowHeight(1, 34);
  sheet.setFrozenRows(1);

  var maxRows = Math.max(sheet.getMaxRows() - 1, 200);
  def.textCols.forEach(function (colIdx) {
    sheet.getRange(2, colIdx, maxRows, 1).setNumberFormat('@');
  });
  def.inrCols.forEach(function (colIdx) {
    sheet.getRange(2, colIdx, maxRows, 1).setNumberFormat('"₹"#,##0');
  });

  sheet.autoResizeColumns(1, headers.length);
  return sheet;
}

function setupDatabase() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();

  Object.keys(SCHEMA).forEach(function (entityKey) {
    ensureSchemaSheet_(ss, SCHEMA[entityKey]);
  });

  // Remove untouched default "Sheet1" if all 4 database sheets are present
  var defaultSheet = ss.getSheetByName('Sheet1');
  if (defaultSheet && ss.getSheets().length > 4 && defaultSheet.getLastRow() === 0) {
    ss.deleteSheet(defaultSheet);
  }

  // Ensure a secret token exists in ScriptProperties
  var props = PropertiesService.getScriptProperties();
  var token = props.getProperty(SECRET_PROP_KEY);
  if (!token) {
    token = 'pf_' + Utilities.getUuid().replace(/-/g, '').slice(0, 20);
    props.setProperty(SECRET_PROP_KEY, token);
  }

  Logger.log('Therapist Manager database setup complete.');
  Logger.log('Your API Secret Token (paste into Therapist Manager Settings): ' + token);
}

/**
 * Optional helper if you ever want to set your own custom API secret token.
 */
function setCustomApiToken(newToken) {
  if (!newToken || String(newToken).length < 6) {
    throw new Error('Token must be at least 6 characters.');
  }
  PropertiesService.getScriptProperties().setProperty(SECRET_PROP_KEY, String(newToken));
  Logger.log('Updated API Secret Token.');
}

/**
 * GET Endpoint
 * Supports:
 *   ?action=getAll&token=...
 *   ?action=list&entity=enquiries|clients|sessions|payments&token=...
 */
function doGet(e) {
  try {
    var params = (e && e.parameter) || {};
    verifyToken_(params.token);

    var action = params.action || 'getAll';
    var ss = SpreadsheetApp.getActiveSpreadsheet();

    if (action === 'ping') {
      var expectedSheets = Object.keys(SCHEMA).map(function (k) {
        return SCHEMA[k].sheetName;
      });
      var missingSheets = expectedSheets.filter(function (name) {
        return !ss.getSheetByName(name);
      });
      var pushProps = PropertiesService.getScriptProperties();
      return jsonResponse_({
        ok: missingSheets.length === 0,
        sheetsReady: missingSheets.length === 0,
        missingSheets: missingSheets,
        pushEnabled: Boolean(pushProps.getProperty(PROP_PUSH_WORKER) && pushProps.getProperty(PROP_VAPID_PUB)),
        error: missingSheets.length
          ? 'Missing tabs: ' + missingSheets.join(', ') + '. Run setupDatabase() in Apps Script.'
          : undefined,
      });
    }

    if (action === 'pushConfig') {
      var props = PropertiesService.getScriptProperties();
      var worker = props.getProperty(PROP_PUSH_WORKER) || '';
      var pub = props.getProperty(PROP_VAPID_PUB) || '';
      return jsonResponse_({
        ok: true,
        enabled: Boolean(worker && pub),
        publicKey: pub,
      });
    }

    if (action === 'getAll') {
      return jsonResponse_({
        ok: true,
        enquiries: readEntity_(ss, 'enquiries'),
        clients: readEntity_(ss, 'clients'),
        sessions: readEntity_(ss, 'sessions'),
        payments: readEntity_(ss, 'payments'),
        receipts: readEntity_(ss, 'receipts'),
      });
    }

    if (action === 'list' && SCHEMA[params.entity]) {
      return jsonResponse_({
        ok: true,
        records: readEntity_(ss, params.entity),
      });
    }

    return jsonResponse_({ ok: false, error: 'Unknown GET action.' });
  } catch (err) {
    return jsonResponse_({ ok: false, error: err.message || String(err) });
  }
}

/**
 * POST Endpoint
 * Accepts text/plain JSON payloads to avoid CORS preflight issues in browsers.
 * Supports:
 *   { token, action: 'batch', operations: [{ entity, type: 'upsert'|'delete', record }] }
 *   { token, action: 'upsert'|'delete', entity, record }
 */
function doPost(e) {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(10000);

    var raw = e && e.postData && e.postData.contents ? e.postData.contents : '{}';
    var body = JSON.parse(raw);
    verifyToken_(body.token);

    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var action = body.action || 'upsert';

    if (action === 'batch' && Array.isArray(body.operations)) {
      body.operations.forEach(function (op) {
        applyOperation_(ss, op);
      });
      SpreadsheetApp.flush();
      return jsonResponse_({ ok: true, count: body.operations.length });
    }

    if (action === 'upsert' || action === 'delete') {
      applyOperation_(ss, {
        entity: body.entity,
        type: action,
        record: body.record,
      });
      SpreadsheetApp.flush();
      return jsonResponse_({ ok: true });
    }

    if (action === 'savePushSub') {
      savePushSubscription_(ss, body.subscription || {});
      SpreadsheetApp.flush();
      return jsonResponse_({ ok: true });
    }

    if (action === 'removePushSub') {
      removePushSubscription_(ss, body.endpoint || '');
      SpreadsheetApp.flush();
      return jsonResponse_({ ok: true });
    }

    if (action === 'testPush') {
      var testRes = dispatchPushNotification_(ss, {
        title: 'Therapist Manager Reminder Test',
        body: 'Closed-app reminders are active on this phone.',
        tag: 'practiceflow-test',
        url: './',
      });
      return jsonResponse_({ ok: true, sent: testRes.sent || 0, failed: testRes.failed || 0 });
    }

    if (action === 'sendWeeklyPush') {
      var wkRes = sendWeeklyDigest_(ss, body.weekStart || '', body.weekEnd || '');
      return jsonResponse_({ ok: true, sent: wkRes.sent || 0, failed: wkRes.failed || 0 });
    }

    return jsonResponse_({ ok: false, error: 'Unknown POST action.' });
  } catch (err) {
    return jsonResponse_({ ok: false, error: err.message || String(err) });
  } finally {
    try {
      lock.releaseLock();
    } catch (ignore) {}
  }
}

// ---------------------------------------------------------------------------
// Internal Helpers
// ---------------------------------------------------------------------------

function verifyToken_(providedToken) {
  var expected = PropertiesService.getScriptProperties().getProperty(SECRET_PROP_KEY);
  if (!expected) {
    throw new Error('Backend token not initialized. Run setupDatabase() in Apps Script first.');
  }
  if (!providedToken || String(providedToken) !== String(expected)) {
    throw new Error('Unauthorized: invalid or missing API Secret Token.');
  }
}

function readEntity_(ss, entityKey) {
  var def = SCHEMA[entityKey];
  var sheet = ss.getSheetByName(def.sheetName);
  if (!sheet) return [];

  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return [];

  var tz = ss.getSpreadsheetTimeZone();
  var numCols = Math.min(def.headers.length, Math.max(sheet.getLastColumn(), 1));
  var values = sheet.getRange(2, 1, lastRow - 1, numCols).getValues();
  var records = [];

  for (var r = 0; r < values.length; r++) {
    var row = values[r];
    if (!row[0]) continue; // Skip blank rows

    var obj = {};
    for (var c = 0; c < def.headers.length; c++) {
      var header = def.headers[c];
      var val = c < row.length ? row[c] : '';

      if (val instanceof Date) {
        if (header === 'Time') {
          val = Utilities.formatDate(val, tz, 'HH:mm');
        } else {
          val = Utilities.formatDate(val, tz, 'yyyy-MM-dd');
        }
      } else if (def.inrCols.indexOf(c + 1) !== -1) {
        val = val === '' || val === null ? 0 : Number(val);
      } else if (val === null || val === undefined) {
        val = '';
      } else {
        val = String(val);
      }

      obj[header] = val;
    }
    records.push(obj);
  }

  return records;
}

function applyOperation_(ss, op) {
  if (!op || !SCHEMA[op.entity]) {
    throw new Error('Invalid entity in operation.');
  }
  var def = SCHEMA[op.entity];
  var sheet = ss.getSheetByName(def.sheetName);
  if (!sheet) {
    sheet = ensureSchemaSheet_(ss, def);
  }

  var record = op.record || {};
  var idVal = String(record[def.idField] || '').trim();
  if (!idVal) {
    throw new Error('Missing ' + def.idField);
  }

  var lastRow = sheet.getLastRow();
  var matchingRows = [];

  if (lastRow >= 2) {
    var idValues = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
    for (var i = 0; i < idValues.length; i++) {
      if (String(idValues[i][0]).trim() === idVal) {
        matchingRows.push(i + 2);
      }
    }
  }

  if (op.type === 'delete') {
    // Delete bottom-to-top so row indices never shift if duplicates ever existed
    for (var d = matchingRows.length - 1; d >= 0; d--) {
      sheet.deleteRow(matchingRows[d]);
    }
    return;
  }

  var existingRowIdx = matchingRows.length ? matchingRows[0] : -1;

  var rowValues = def.headers.map(function (header, idx) {
    var val = record[header];
    if (val === undefined || val === null) return '';
    if (def.inrCols.indexOf(idx + 1) !== -1) {
      var num = Number(val);
      return isNaN(num) ? 0 : Math.round(num);
    }
    if (typeof val === 'object') {
      return JSON.stringify(val);
    }
    return String(val);
  });

  // Backfill any newly added trailing headers (e.g., Duration, Notify_Before) on existing sheets
  var currentHeaders = sheet.getRange(1, 1, 1, def.headers.length).getValues()[0];
  for (var h = 0; h < def.headers.length; h++) {
    if (!currentHeaders[h]) {
      sheet.getRange(1, h + 1).setValue(def.headers[h]);
    }
  }

  if (existingRowIdx > 0) {
    var targetRange = sheet.getRange(existingRowIdx, 1, 1, def.headers.length);
    applyColumnFormats_(sheet, existingRowIdx, def);
    targetRange.setValues([rowValues]);
  } else {
    var newRowIdx = Math.max(lastRow + 1, 2);
    applyColumnFormats_(sheet, newRowIdx, def);
    sheet.getRange(newRowIdx, 1, 1, def.headers.length).setValues([rowValues]);
  }
}

function applyColumnFormats_(sheet, rowIdx, def) {
  def.textCols.forEach(function (colIdx) {
    sheet.getRange(rowIdx, colIdx).setNumberFormat('@');
  });
  def.inrCols.forEach(function (colIdx) {
    sheet.getRange(rowIdx, colIdx).setNumberFormat('"₹"#,##0');
  });
}

function jsonResponse_(payload) {
  return ContentService.createTextOutput(JSON.stringify(payload)).setMimeType(
    ContentService.MimeType.JSON
  );
}

// ---------------------------------------------------------------------------
// Closed-App Web Push Notifications (Cloudflare Worker Relay + 15m Trigger)
// ---------------------------------------------------------------------------

/**
 * One-time setup for closed-app phone notifications:
 *   1. Paste your deployed Cloudflare Worker URL into PUSH_WORKER_URL above.
 *   2. Save Code.gs, select `setupPushNotifications`, and click Run.
 */
function setupPushNotifications() {
  var props = PropertiesService.getScriptProperties();
  var workerUrl = (PUSH_WORKER_URL || props.getProperty(PROP_PUSH_WORKER) || '').replace(/\/+$/, '');
  if (!workerUrl) {
    throw new Error('Paste your Cloudflare Worker URL into PUSH_WORKER_URL at the top of Code.gs first.');
  }

  var relaySecret = PUSH_RELAY_SECRET || props.getProperty(PROP_PUSH_SECRET) || '';
  props.setProperty(PROP_PUSH_WORKER, workerUrl);
  if (relaySecret) {
    props.setProperty(PROP_PUSH_SECRET, relaySecret);
  }

  // Generate VAPID keys via the Worker once if not already saved
  if (!props.getProperty(PROP_VAPID_PUB) || !props.getProperty(PROP_VAPID_PRIV)) {
    var headers = {};
    if (relaySecret) headers['X-Relay-Secret'] = relaySecret;
    var res = UrlFetchApp.fetch(workerUrl + '/generate-vapid', {
      method: 'get',
      headers: headers,
      muteHttpExceptions: true,
    });
    if (res.getResponseCode() >= 400) {
      throw new Error('Could not generate VAPID keys from Worker: HTTP ' + res.getResponseCode() + ' ' + res.getContentText());
    }
    var keys = JSON.parse(res.getContentText());
    if (!keys.ok || !keys.publicKey || !keys.privateJwk) {
      throw new Error('Invalid VAPID key response from Worker.');
    }
    props.setProperty(PROP_VAPID_PUB, keys.publicKey);
    props.setProperty(PROP_VAPID_PRIV, JSON.stringify(keys.privateJwk));
  }

  // Ensure hidden _PushSubscriptions sheet exists
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  getOrCreatePushSheet_(ss);

  // Install 15-minute time-driven trigger (replace any prior duplicates)
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'sendScheduledReminders') {
      ScriptApp.deleteTrigger(t);
    }
  });
  ScriptApp.newTrigger('sendScheduledReminders')
    .timeBased()
    .everyMinutes(15)
    .create();

  Logger.log('Push notifications ready! Trigger set to every 15 minutes.');
}

function getOrCreatePushSheet_(ss) {
  var sheet = ss.getSheetByName(PUSH_SUB_SHEET);
  if (!sheet) {
    sheet = ss.insertSheet(PUSH_SUB_SHEET);
    sheet.getRange(1, 1, 1, 5).setValues([
      ['Endpoint', 'P256dh', 'Auth', 'Device_Label', 'Updated_At'],
    ]);
    sheet.setFrozenRows(1);
    try {
      sheet.hideSheet();
    } catch (ignore) {}
  }
  return sheet;
}

function savePushSubscription_(ss, sub) {
  var endpoint = String(sub.endpoint || '').trim();
  var p256dh = String(sub.p256dh || '').trim();
  var auth = String(sub.auth || '').trim();
  if (!endpoint || !p256dh || !auth) {
    throw new Error('Invalid push subscription payload.');
  }

  var sheet = getOrCreatePushSheet_(ss);
  var lastRow = sheet.getLastRow();
  var nowIso = new Date().toISOString();
  var rowVals = [endpoint, p256dh, auth, String(sub.deviceLabel || 'Phone'), nowIso];

  if (lastRow >= 2) {
    var endpoints = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
    for (var i = 0; i < endpoints.length; i++) {
      if (String(endpoints[i][0]).trim() === endpoint) {
        sheet.getRange(i + 2, 1, 1, 5).setValues([rowVals]);
        return;
      }
    }
  }
  sheet.getRange(Math.max(lastRow + 1, 2), 1, 1, 5).setValues([rowVals]);
}

function removePushSubscription_(ss, endpoint) {
  var target = String(endpoint || '').trim();
  if (!target) return;
  var sheet = ss.getSheetByName(PUSH_SUB_SHEET);
  if (!sheet) return;
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return;
  var endpoints = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
  for (var i = endpoints.length - 1; i >= 0; i--) {
    if (String(endpoints[i][0]).trim() === target) {
      sheet.deleteRow(i + 2);
    }
  }
}

function readPushSubscriptions_(ss) {
  var sheet = ss.getSheetByName(PUSH_SUB_SHEET);
  if (!sheet) return [];
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return [];
  var rows = sheet.getRange(2, 1, lastRow - 1, 5).getValues();
  var subs = [];
  for (var i = 0; i < rows.length; i++) {
    if (!rows[i][0] || !rows[i][1] || !rows[i][2]) continue;
    subs.push({
      endpoint: String(rows[i][0]).trim(),
      p256dh: String(rows[i][1]).trim(),
      auth: String(rows[i][2]).trim(),
    });
  }
  return subs;
}

function dispatchPushNotification_(ss, notification) {
  var props = PropertiesService.getScriptProperties();
  var workerUrl = (props.getProperty(PROP_PUSH_WORKER) || '').replace(/\/+$/, '');
  var pubKey = props.getProperty(PROP_VAPID_PUB) || '';
  var privRaw = props.getProperty(PROP_VAPID_PRIV) || '';
  if (!workerUrl || !pubKey || !privRaw) {
    throw new Error('Push Worker is not configured yet. Run setupPushNotifications() in Code.gs.');
  }

  var subs = readPushSubscriptions_(ss);
  if (!subs.length) {
    return { sent: 0, failed: 0 };
  }

  var headers = {};
  var relaySecret = props.getProperty(PROP_PUSH_SECRET) || '';
  if (relaySecret) headers['X-Relay-Secret'] = relaySecret;

  var res = UrlFetchApp.fetch(workerUrl + '/push', {
    method: 'post',
    contentType: 'application/json',
    headers: headers,
    payload: JSON.stringify({
      vapid: {
        publicKey: pubKey,
        privateJwk: JSON.parse(privRaw),
        subject: PUSH_SUBJECT_EMAIL,
      },
      subscriptions: subs,
      notification: notification,
    }),
    muteHttpExceptions: true,
  });

  if (res.getResponseCode() >= 400) {
    throw new Error('Push relay returned HTTP ' + res.getResponseCode());
  }

  var parsed = JSON.parse(res.getContentText() || '{}');
  if (Array.isArray(parsed.expiredEndpoints) && parsed.expiredEndpoints.length) {
    parsed.expiredEndpoints.forEach(function (ep) {
      removePushSubscription_(ss, ep);
    });
  }
  return parsed;
}

/**
 * Runs every 15 minutes via Apps Script trigger:
 *   1. Sends a Morning Practice Brief once daily between 08:00 and 08:45.
 *   2. Sends per-session reminders matching each session's Notify_Before setting
 *      (15 mins, 30 mins, 1 hr, 2 hrs, or 1 day before).
 *   3. Sends per-enquiry follow-up reminders matching each enquiry's Notify_Before setting
 *      (same morning or 1 day before).
 */
function sendScheduledReminders() {
  var props = PropertiesService.getScriptProperties();
  if (!props.getProperty(PROP_PUSH_WORKER) || !props.getProperty(PROP_VAPID_PUB)) return;

  var ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!readPushSubscriptions_(ss).length) return;

  var tz = ss.getSpreadsheetTimeZone();
  var now = new Date();
  var todayStr = Utilities.formatDate(now, tz, 'yyyy-MM-dd');
  var tomorrowDate = new Date(now.getTime() + 24 * 60 * 60 * 1000);
  var tomorrowStr = Utilities.formatDate(tomorrowDate, tz, 'yyyy-MM-dd');
  var hour = Number(Utilities.formatDate(now, tz, 'H'));
  var minute = Number(Utilities.formatDate(now, tz, 'm'));
  var nowMinutes = hour * 60 + minute;

  var sentMap = {};
  try {
    sentMap = JSON.parse(props.getProperty(PROP_SENT_MAP) || '{}');
  } catch (ignore) {}

  // Prune keys not from today so ScriptProperties stays compact
  var pruned = {};
  Object.keys(sentMap).forEach(function (k) {
    if (k.indexOf(todayStr) !== -1) pruned[k] = sentMap[k];
  });
  sentMap = pruned;

  var sessions = readEntity_(ss, 'sessions');
  var enquiries = readEntity_(ss, 'enquiries');
  var payments = readEntity_(ss, 'payments');

  var todaysScheduled = sessions.filter(function (s) {
    return s.Date === todayStr && s.Status === 'Scheduled';
  });

  // 1. Morning Brief (8:00 AM - 8:45 AM)
  var morningKey = 'morning:' + todayStr;
  if (!sentMap[morningKey] && nowMinutes >= 8 * 60 && nowMinutes <= 8 * 60 + 45) {
    var dueFollowUps = enquiries.filter(function (e) {
      return (e.Status === 'New' || e.Status === 'Contacted') && e.FollowUp_Date && e.FollowUp_Date <= todayStr;
    });
    var pendingTotal = 0;
    payments.forEach(function (p) {
      if (p.Status === 'Pending') pendingTotal += Number(p.Amount) || 0;
    });

    if (todaysScheduled.length || dueFollowUps.length || pendingTotal > 0) {
      var parts = [];
      if (todaysScheduled.length) parts.push(todaysScheduled.length + ' session' + (todaysScheduled.length > 1 ? 's' : '') + ' today');
      if (dueFollowUps.length) parts.push(dueFollowUps.length + ' follow-up' + (dueFollowUps.length > 1 ? 's' : '') + ' due');
      if (pendingTotal > 0) parts.push('₹' + Math.round(pendingTotal).toLocaleString('en-IN') + ' pending');

      dispatchPushNotification_(ss, {
        title: 'Good morning — Therapist Manager',
        body: parts.join(' · '),
        tag: morningKey,
        url: './',
      });
    }
    sentMap[morningKey] = true;
  }

  // 2. Per-Session Reminders supporting multi-select Notify_Before (e.g. "1440,60,15")
  sessions.forEach(function (ses) {
    if (ses.Status !== 'Scheduled' || !ses.Date || !ses.Time) return;
    var notifyRaw = String(ses.Notify_Before !== undefined && ses.Notify_Before !== '' ? ses.Notify_Before : '30').trim().toLowerCase();
    if (notifyRaw === '0' || notifyRaw === 'off' || notifyRaw === 'none') return;

    var tokens = notifyRaw.split(',');
    var timeMatch = String(ses.Time).match(/^(\d{1,2}):(\d{2})/);
    if (!timeMatch) return;
    var hhmm = ('0' + timeMatch[1]).slice(-2) + ':' + timeMatch[2];
    var sesDateObj;
    try {
      sesDateObj = Utilities.parseDate(ses.Date + ' ' + hhmm, tz, 'yyyy-MM-dd HH:mm');
    } catch (e) {
      return;
    }

    var diffMins = Math.round((sesDateObj.getTime() - now.getTime()) / 60000);

    tokens.forEach(function (tok) {
      var cleaned = String(tok || '').trim();
      if (!cleaned || cleaned === '0' || cleaned === 'off' || cleaned === 'none') return;
      var leadMins = Number(cleaned);
      if (isNaN(leadMins) || leadMins <= 0) return;

      var minWin = Math.max(0, leadMins - 15);
      var maxWin = leadMins + 15;
      var sesKey = 'ses:' + ses.Session_ID + ':' + leadMins + ':' + todayStr;

      if (!sentMap[sesKey] && diffMins >= minWin && diffMins <= maxWin) {
        var leadText =
          leadMins >= 1440
            ? 'Tomorrow'
            : leadMins >= 60
            ? 'In ~' + Math.round(diffMins / 60) + ' hr' + (Math.round(diffMins / 60) > 1 ? 's' : '')
            : 'In ~' + diffMins + ' mins';
        dispatchPushNotification_(ss, {
          title: leadText + ': ' + ses.Client_Name,
          body: (ses.Date === todayStr ? 'Today ' : ses.Date + ' ') + formatTime12_(ses.Time) + ' · ' + (ses.Mode || 'Session'),
          tag: sesKey,
          url: './',
        });
        sentMap[sesKey] = true;
      }
    });
  });

  // 3. Per-Enquiry Follow-up Reminders supporting multi-select (e.g. "2day,1day,morning")
  if (nowMinutes >= 8 * 60 && nowMinutes <= 9 * 60) {
    var twoDaysStr = Utilities.formatDate(new Date(now.getTime() + 48 * 60 * 60 * 1000), tz, 'yyyy-MM-dd');
    enquiries.forEach(function (enq) {
      if ((enq.Status !== 'New' && enq.Status !== 'Contacted') || !enq.FollowUp_Date) return;
      var notifyRaw = String(enq.Notify_Before || 'morning').trim().toLowerCase();
      if (notifyRaw === '0' || notifyRaw === 'off' || notifyRaw === 'none') return;

      notifyRaw.split(',').forEach(function (tok) {
        var notifyMode = String(tok || '').trim();
        if (!notifyMode || notifyMode === '0' || notifyMode === 'off' || notifyMode === 'none') return;

        var enqKey = 'enq:' + enq.Enquiry_ID + ':' + notifyMode + ':' + todayStr;
        if (sentMap[enqKey]) return;

        var shouldSend =
          (notifyMode === 'morning' && enq.FollowUp_Date === todayStr) ||
          (notifyMode === '1day' && enq.FollowUp_Date === tomorrowStr) ||
          (notifyMode === '2day' && enq.FollowUp_Date === twoDaysStr);

        if (shouldSend) {
          var prefix =
            notifyMode === '2day'
              ? 'Follow-up in 2 days: '
              : notifyMode === '1day'
              ? 'Follow-up tomorrow: '
              : 'Follow-up today: ';
          dispatchPushNotification_(ss, {
            title: prefix + enq.Name,
            body: enq.Brief_Concern || enq.Phone || 'Scheduled enquiry follow-up',
            tag: enqKey,
            url: './',
          });
          sentMap[enqKey] = true;
        }
      });
    });
  }

  // 4. Weekly Overview Digest (Sunday 7:00 PM - 7:45 PM)
  var dayOfWeek = Utilities.formatDate(now, tz, 'u'); // 1=Mon .. 7=Sun
  var weeklyKey = 'weekly:' + todayStr;
  if (dayOfWeek === '7' && !sentMap[weeklyKey] && nowMinutes >= 19 * 60 && nowMinutes <= 19 * 60 + 45) {
    sendWeeklyDigest_(ss, '', '');
    sentMap[weeklyKey] = true;
  }

  props.setProperty(PROP_SENT_MAP, JSON.stringify(sentMap));
}

function sendWeeklyDigest_(ss, startOverride, endOverride) {
  var tz = ss.getSpreadsheetTimeZone();
  var now = new Date();
  var todayStr = Utilities.formatDate(now, tz, 'yyyy-MM-dd');

  // Default to current Monday..Sunday week
  var isoDay = Number(Utilities.formatDate(now, tz, 'u')); // 1..7
  var monDate = new Date(now.getTime() - (isoDay - 1) * 86400000);
  var sunDate = new Date(monDate.getTime() + 6 * 86400000);
  var weekStart = startOverride || Utilities.formatDate(monDate, tz, 'yyyy-MM-dd');
  var weekEnd = endOverride || Utilities.formatDate(sunDate, tz, 'yyyy-MM-dd');

  var sessions = readEntity_(ss, 'sessions');
  var enquiries = readEntity_(ss, 'enquiries');
  var clients = readEntity_(ss, 'clients');

  var conducted = sessions.filter(function (s) {
    return s.Status === 'Done' && s.Date >= weekStart && s.Date <= weekEnd;
  }).length;
  var leads = enquiries.filter(function (e) {
    return e.Date >= weekStart && e.Date <= weekEnd;
  }).length;
  var converted = enquiries.filter(function (e) {
    return e.Status === 'Converted' && e.Date >= weekStart && e.Date <= weekEnd;
  }).length;
  var contacted = enquiries.filter(function (e) {
    return e.Status === 'Contacted' && e.Date >= weekStart && e.Date <= weekEnd;
  }).length;

  var dormantCount = 0;
  clients.forEach(function (c) {
    if (c.Status !== 'Active') return;
    var cSessions = sessions.filter(function (s) {
      return s.Client_ID === c.Client_ID && s.Status !== 'Cancelled' && s.Date;
    });
    var hasUpcoming = cSessions.some(function (s) {
      return s.Status === 'Scheduled' && s.Date >= todayStr;
    });
    if (hasUpcoming) return;
    if (!cSessions.length) {
      dormantCount += 1;
      return;
    }
    cSessions.sort(function (a, b) {
      return String(b.Date).localeCompare(String(a.Date));
    });
    var lastMs = Utilities.parseDate(cSessions[0].Date, tz, 'yyyy-MM-dd').getTime();
    var todayMs = Utilities.parseDate(todayStr, tz, 'yyyy-MM-dd').getTime();
    if (Math.round((todayMs - lastMs) / 86400000) >= 21) {
      dormantCount += 1;
    }
  });

  return dispatchPushNotification_(ss, {
    title: 'Weekly Overview (' + weekStart + ' to ' + weekEnd + ')',
    body:
      conducted +
      ' sessions · ' +
      leads +
      ' leads · ' +
      converted +
      ' converted · ' +
      contacted +
      ' contacted · ' +
      dormantCount +
      ' dormant',
    tag: 'weekly-' + weekStart,
    url: './?view=weekly',
  });
}

function formatTime12_(time24) {
  var m = String(time24 || '').match(/^(\d{1,2}):(\d{2})/);
  if (!m) return String(time24 || '');
  var h = Number(m[1]);
  var suffix = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  return h + ':' + m[2] + ' ' + suffix;
}
