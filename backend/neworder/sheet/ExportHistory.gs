/**
 * ONE-TIME export of the New Order FMS workflow tabs, for the website import.
 * Add as a NEW file in the sheet's Apps Script project, run  exportNewOrderHistory  once, then download the file from the logged link.
 * It only reads the sheet; the file stays private in your Google Drive (delete it after importing: it holds student details).
 */
function exportNewOrderHistory() {
  var tabs = ["OnboardingFMS2.0", "Due_Payment_Reminder2.0", "Old_Payment_Reminder2.0", "Batch_Shifting2.0", "Invite_a_friend",
    "Accountability_Calls", "Onboarding_FMS_super_referal", "Due_Payment_Verification", "Holidays"];
  var ss = SpreadsheetApp.getActive(), out = { exportedAt: new Date().getTime(), tabs: {} };
  tabs.forEach(function (name) {
    var sh = ss.getSheetByName(name);
    if (!sh) throw new Error('Tab "' + name + '" not found');
    out.tabs[name] = sh.getDataRange().getValues().map(function (row) {
      return row.map(function (v) { return v instanceof Date ? { d: v.getTime() } : v; });
    });
  });
  var file = DriveApp.createFile("new-order-history.json", JSON.stringify(out), MimeType.PLAIN_TEXT);
  Logger.log(file.getUrl());
}
