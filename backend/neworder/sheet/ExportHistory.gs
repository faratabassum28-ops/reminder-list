/**
 * ONE-TIME export of every New Order FMS tab, for the website import.
 * Add as a NEW file in the sheet's Apps Script project, run  exportNewOrderHistory  once, then download the file from the logged link.
 * It only reads the sheet; the file stays private in your Google Drive (delete it after importing: it holds student details).
 */
function exportNewOrderHistory() {
  var ss = SpreadsheetApp.getActive(), out = { exportedAt: new Date().getTime(), tabs: {} };
  // every tab, hidden ones too
  ss.getSheets().forEach(function (sh) {
    out.tabs[sh.getName()] = sh.getDataRange().getValues().map(function (row) {
      return row.map(function (v) { return v instanceof Date ? { d: v.getTime() } : v; });
    });
  });
  var file = DriveApp.createFile("new-order-history.json", JSON.stringify(out), MimeType.PLAIN_TEXT);
  Logger.log(file.getUrl());
}
