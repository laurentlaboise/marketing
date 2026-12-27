const { test } = require('node:test');
const assert = require('node:assert/strict');
const { googleReportingStatus, loadGoogleDashboardStats, reportDateRange } = require('../src/lib/google-reporting');

test('Google dashboard stays disconnected until Railway has reporting credentials', async () => {
  const previous = {
    json: process.env.GOOGLE_SERVICE_ACCOUNT_JSON,
    creds: process.env.GOOGLE_APPLICATION_CREDENTIALS,
    ga4: process.env.GA4_PROPERTY_ID,
    refresh: process.env.GOOGLE_REPORTING_REFRESH_TOKEN,
  };
  delete process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
  delete process.env.GOOGLE_APPLICATION_CREDENTIALS;
  delete process.env.GA4_PROPERTY_ID;
  delete process.env.GOOGLE_REPORTING_REFRESH_TOKEN;
  try {
    const status = googleReportingStatus();
    assert.equal(status.ga4.configured, false);
    assert.equal(status.ga4.measurementId, 'G-LMRKC1VBBB');
    assert.equal(status.adsense.publisherId, 'pub-8300153677207733');
    assert.equal(status.ads.configured, false);
    const range = reportDateRange(new Date('2026-12-25T03:00:00+07:00'));
    assert.equal(range.label, 'Last 28 days');
    assert.equal(range.timezone, 'Asia/Vientiane');
    assert.equal(range.endDate, '2026-12-24');
    assert.equal(range.startDate, '2026-11-27');
    const stats = await loadGoogleDashboardStats();
    assert.equal(stats.ga4.connected, false);
    assert.equal(stats.searchConsole.connected, false);
    assert.equal(stats.adsense.connected, false);
    assert.equal(stats.range.label, 'Last 28 days');
  } finally {
    if (previous.json === undefined) delete process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
    else process.env.GOOGLE_SERVICE_ACCOUNT_JSON = previous.json;
    if (previous.creds === undefined) delete process.env.GOOGLE_APPLICATION_CREDENTIALS;
    else process.env.GOOGLE_APPLICATION_CREDENTIALS = previous.creds;
    if (previous.ga4 === undefined) delete process.env.GA4_PROPERTY_ID;
    else process.env.GA4_PROPERTY_ID = previous.ga4;
    if (previous.refresh === undefined) delete process.env.GOOGLE_REPORTING_REFRESH_TOKEN;
    else process.env.GOOGLE_REPORTING_REFRESH_TOKEN = previous.refresh;
  }
});
