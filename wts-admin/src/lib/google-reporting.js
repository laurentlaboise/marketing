/**
 * Read-only Google figures for the admin dashboard.
 * Live numbers appear only when Railway already has a service account and
 * property IDs. Missing credentials produce a dated connection status, never
 * fake traffic.
 */

const crypto = require('crypto');
const fs = require('fs');

const MEASUREMENT_ID = 'G-LMRKC1VBBB';
const PUBLISHER_ID = 'pub-8300153677207733';
const DEFAULT_SEARCH_CONSOLE_SITE = 'sc-domain:wordsthatsells.com';
const REPORT_TIMEZONE = 'Asia/Vientiane';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';

function isoDateInZone(date, timeZone) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

function reportDateRange(now = new Date()) {
  const end = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const start = new Date(end.getTime() - 27 * 24 * 60 * 60 * 1000);
  const startDate = isoDateInZone(start, REPORT_TIMEZONE);
  const endDate = isoDateInZone(end, REPORT_TIMEZONE);
  return {
    label: 'Last 28 days',
    timezone: REPORT_TIMEZONE,
    startDate,
    endDate,
    display: `${startDate} to ${endDate}`,
  };
}

function loadServiceAccount() {
  const raw = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
  if (raw && raw.trim()) {
    try {
      return JSON.parse(raw);
    } catch (error) {
      return null;
    }
  }
  const credPath = process.env.GOOGLE_APPLICATION_CREDENTIALS;
  if (credPath && fs.existsSync(credPath)) {
    try {
      return JSON.parse(fs.readFileSync(credPath, 'utf8'));
    } catch (error) {
      return null;
    }
  }
  return null;
}

function loadAdsenseOAuth() {
  const clientId = (process.env.GOOGLE_CLIENT_ID || '').trim();
  const clientSecret = (process.env.GOOGLE_CLIENT_SECRET || '').trim();
  const refreshToken = (process.env.GOOGLE_REPORTING_REFRESH_TOKEN || '').trim();
  if (!clientId || !clientSecret || !refreshToken) return null;
  return { clientId, clientSecret, refreshToken };
}

function googleReportingStatus() {
  const serviceAccount = loadServiceAccount();
  const hasAccount = Boolean(serviceAccount && serviceAccount.client_email && serviceAccount.private_key);
  const adsenseOAuth = loadAdsenseOAuth();
  return {
    ga4: {
      configured: Boolean(hasAccount),
      measurementId: MEASUREMENT_ID,
      propertyId: process.env.GA4_PROPERTY_ID || '371395227',
    },
    searchConsole: {
      configured: Boolean(hasAccount),
      siteUrl: process.env.SEARCH_CONSOLE_SITE_URL || DEFAULT_SEARCH_CONSOLE_SITE,
    },
    adsense: {
      configured: Boolean(adsenseOAuth || hasAccount),
      publisherId: PUBLISHER_ID,
    },
    ads: {
      configured: false,
      note: 'Ads tiles stay hidden until a campaign is approved to spend.',
    },
  };
}

function b64url(value) {
  return Buffer.from(value)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

async function getAccessToken(serviceAccount, scopes) {
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = b64url(JSON.stringify({
    iss: serviceAccount.client_email,
    scope: scopes.join(' '),
    aud: TOKEN_URL,
    iat: now,
    exp: now + 3600,
  }));
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(`${header}.${claim}`);
  const jwt = `${header}.${claim}.${b64url(signer.sign(serviceAccount.private_key))}`;
  const response = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: jwt,
    }),
  });
  if (!response.ok) {
    throw new Error(`Google token request failed (${response.status})`);
  }
  const payload = await response.json();
  if (!payload.access_token) {
    throw new Error('Google token response missing access_token');
  }
  return payload.access_token;
}

async function getRefreshTokenAccessToken(oauth) {
  const response = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: oauth.clientId,
      client_secret: oauth.clientSecret,
      refresh_token: oauth.refreshToken,
      grant_type: 'refresh_token',
    }),
  });
  if (!response.ok) {
    throw new Error(`Google refresh token request failed (${response.status})`);
  }
  const payload = await response.json();
  if (!payload.access_token) {
    throw new Error('Google refresh token response missing access_token');
  }
  return payload.access_token;
}

async function googleJson(url, token, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
  });
  if (!response.ok) {
    throw new Error(`Google API request failed (${response.status})`);
  }
  return response.json();
}

function metricValue(report, index) {
  const row = report && report.rows && report.rows[0];
  const value = row && row.metricValues && row.metricValues[index] && row.metricValues[index].value;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

async function fetchGa4Stats(token, propertyId, range) {
  const report = await googleJson(
    `https://analyticsdata.googleapis.com/v1beta/properties/${encodeURIComponent(propertyId)}:runReport`,
    token,
    {
      method: 'POST',
      body: JSON.stringify({
        dateRanges: [{ startDate: range.startDate, endDate: range.endDate }],
        metrics: [
          { name: 'activeUsers' },
          { name: 'sessions' },
          { name: 'screenPageViews' },
        ],
      }),
    }
  );
  return {
    connected: true,
    users: metricValue(report, 0),
    sessions: metricValue(report, 1),
    pageViews: metricValue(report, 2),
  };
}

async function fetchSearchConsoleStats(token, siteUrl, range) {
  const report = await googleJson(
    `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(siteUrl)}/searchAnalytics/query`,
    token,
    {
      method: 'POST',
      body: JSON.stringify({
        startDate: range.startDate,
        endDate: range.endDate,
        dimensions: [],
      }),
    }
  );
  const row = report && report.rows && report.rows[0] ? report.rows[0] : {};
  return {
    connected: true,
    clicks: Number(row.clicks) || 0,
    impressions: Number(row.impressions) || 0,
    ctr: Number(row.ctr) || 0,
    position: Number(row.position) || 0,
  };
}

async function fetchAdsenseStats(token, accountId, range) {
  const account = accountId.startsWith('accounts/') ? accountId : `accounts/${accountId}`;
  const params = new URLSearchParams({
    dateRange: 'CUSTOM',
    startDate: range.startDate,
    endDate: range.endDate,
  });
  params.append('metrics', 'ESTIMATED_EARNINGS');
  params.append('metrics', 'PAGE_VIEWS');
  params.append('metrics', 'CLICKS');
  const report = await googleJson(
    `https://adsense.googleapis.com/v2/${account}/reports:generate?${params.toString()}`,
    token
  );
  const totals = (report && report.totals && report.totals.cells) || [];
  return {
    connected: true,
    earnings: totals[0] && totals[0].value ? totals[0].value : '0',
    pageViews: totals[1] && totals[1].value ? Number(totals[1].value) || 0 : 0,
    clicks: totals[2] && totals[2].value ? Number(totals[2].value) || 0 : 0,
  };
}

function disconnected(range) {
  return { connected: false, range };
}

async function loadGoogleDashboardStats() {
  const status = googleReportingStatus();
  const range = reportDateRange();
  const result = {
    status,
    range,
    ga4: disconnected(range),
    searchConsole: disconnected(range),
    adsense: disconnected(range),
  };

  const serviceAccount = loadServiceAccount();
  const adsenseOAuth = loadAdsenseOAuth();
  if (!serviceAccount && !adsenseOAuth) return result;

  if (serviceAccount) {
    try {
      const token = await getAccessToken(serviceAccount, [
        'https://www.googleapis.com/auth/analytics.readonly',
        'https://www.googleapis.com/auth/webmasters.readonly',
      ]);

      if (status.ga4.configured) {
        try {
          result.ga4 = { ...(await fetchGa4Stats(token, status.ga4.propertyId, range)), range };
        } catch (error) {
          result.ga4 = { connected: false, range, error: 'GA4 figures unavailable' };
        }
      }

      if (status.searchConsole.configured) {
        try {
          result.searchConsole = {
            ...(await fetchSearchConsoleStats(token, status.searchConsole.siteUrl, range)),
            range,
          };
        } catch (error) {
          result.searchConsole = { connected: false, range, error: 'Search Console figures unavailable' };
        }
      }
    } catch (error) {
      result.ga4 = { connected: false, range, error: 'Google reporting login failed' };
      result.searchConsole = { connected: false, range, error: 'Google reporting login failed' };
    }
  }

  if (status.adsense.configured) {
    try {
      const adsenseToken = adsenseOAuth
        ? await getRefreshTokenAccessToken(adsenseOAuth)
        : await getAccessToken(serviceAccount, ['https://www.googleapis.com/auth/adsense.readonly']);
      result.adsense = {
        ...(await fetchAdsenseStats(adsenseToken, process.env.ADSENSE_ACCOUNT_ID || PUBLISHER_ID, range)),
        range,
      };
    } catch (error) {
      result.adsense = { connected: false, range, error: 'AdSense figures unavailable' };
    }
  }

  return result;
}

module.exports = {
  googleReportingStatus,
  loadGoogleDashboardStats,
  reportDateRange,
};
