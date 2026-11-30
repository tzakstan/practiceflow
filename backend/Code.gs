/**
 * PracticeFlow — Google Apps Script Backend
 * ---------------------------------------------------------------------------
 * Backs the PracticeFlow PWA with 4 structured Google Sheets tabs:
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
};

var SECRET_PROP_KEY = 'PRACTICEFLOW_API_TOKEN';

/**
 * Creates the 4 database tabs if missing, applies calm sage headers,
 * freezes row 1, formats INR currency and plain-text date/phone columns,
 * and initializes an API secret token in ScriptProperties.
 */
function setupDatabase() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();

  Object.keys(SCHEMA).forEach(function (entityKey) {
    var def = SCHEMA[entityKey];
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
    }

    // Format header row cleanly and freeze row 1
    headerRange
      .setBackground('#46756C')
      .setFontColor('#FAF8F5')
      .setFontWeight('bold')
      .setVerticalAlignment('middle');
    sheet.setRowHeight(1, 34);
    sheet.setFrozenRows(1);

    // Prevent Google Sheets from reformatting phone numbers, YYYY-MM-DD dates, or HH:mm times
    var maxRows = Math.max(sheet.getMaxRows() - 1, 200);
    def.textCols.forEach(function (colIdx) {
      sheet.getRange(2, colIdx, maxRows, 1).setNumberFormat('@');
    });

    // Format fee / payment amounts in Indian Rupees (INR)
    def.inrCols.forEach(function (colIdx) {
      sheet.getRange(2, colIdx, maxRows, 1).setNumberFormat('"₹"#,##0');
    });

    sheet.autoResizeColumns(1, headers.length);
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

  Logger.log('PracticeFlow database setup complete.');
  Logger.log('Your API Secret Token (paste into PracticeFlow Settings): ' + token);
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
      return jsonResponse_({
        ok: missingSheets.length === 0,
        sheetsReady: missingSheets.length === 0,
        missingSheets: missingSheets,
        error: missingSheets.length
          ? 'Missing tabs: ' + missingSheets.join(', ') + '. Run setupDatabase() in Apps Script.'
          : undefined,
      });
    }

    if (action === 'getAll') {
      return jsonResponse_({
        ok: true,
        enquiries: readEntity_(ss, 'enquiries'),
        clients: readEntity_(ss, 'clients'),
        sessions: readEntity_(ss, 'sessions'),
        payments: readEntity_(ss, 'payments'),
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
  var values = sheet.getRange(2, 1, lastRow - 1, def.headers.length).getValues();
  var records = [];

  for (var r = 0; r < values.length; r++) {
    var row = values[r];
    if (!row[0]) continue; // Skip blank rows

    var obj = {};
    for (var c = 0; c < def.headers.length; c++) {
      var header = def.headers[c];
      var val = row[c];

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
    throw new Error('Sheet "' + def.sheetName + '" not found. Run setupDatabase() first.');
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
    return String(val);
  });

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
