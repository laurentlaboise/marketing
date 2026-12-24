const express = require('express');
const { ensureAuthenticated } = require('../middleware/auth');
const db = require('../../database/db');
const rateLimit = require('express-rate-limit');
const { loadGoogleDashboardStats } = require('../lib/google-reporting');

const router = express.Router();

const dashboardLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 100,
});

router.use(dashboardLimiter);
router.use(ensureAuthenticated);

const emptyStats = {
  articles: 0, aiTools: 0, products: 0, glossary: 0, faqs: 0, seoTerms: 0, images: 0,
  microsites: 0, drafts: 0, activeSites: 0, unreadNotifications: 0, customers: 0,
  newSubmissions: 0, pendingOrders: 0, paidOrders: 0, leads: 0
};

router.get('/', async (req, res) => {
  if (req.user && req.user.role === 'translator') {
    return res.redirect('/translations/workspace');
  }
  if (req.user && req.user.is_vendor === true && !['admin', 'superadmin'].includes(req.user.role)) {
    return res.redirect('/workforce/my');
  }

  if (!req.user || !['admin', 'superadmin'].includes(req.user.role)) {
    return res.render('dashboard/index', {
      title: 'Dashboard - WTS Admin',
      stats: emptyStats,
      recentActivity: [],
      recentArticles: [],
      recentSubmissions: [],
      recentOrders: [],
      activeMicrosites: [],
      google: { status: { ga4: { configured: false }, searchConsole: { configured: false }, adsense: { configured: false } } },
      currentPage: 'dashboard',
      error: 'Your account does not have admin access. Contact an administrator to request access.'
    });
  }

  try {
    const stats = await Promise.all([
      db.query('SELECT COUNT(*) FROM articles'),
      db.query('SELECT COUNT(*) FROM ai_tools'),
      db.query('SELECT COUNT(*) FROM products'),
      db.query('SELECT COUNT(*) FROM glossary'),
      db.query('SELECT COUNT(*) FROM seo_terms'),
      db.query("SELECT COUNT(*) FROM images WHERE status = 'active'").catch(() => ({ rows: [{ count: 0 }] })),
      db.query("SELECT COUNT(*) FROM microsites").catch(() => ({ rows: [{ count: 0 }] })),
      db.query("SELECT COUNT(*) FROM articles WHERE status = 'draft'").catch(() => ({ rows: [{ count: 0 }] })),
      db.query("SELECT COUNT(*) FROM microsites WHERE status = 'active'").catch(() => ({ rows: [{ count: 0 }] })),
      db.query("SELECT COUNT(*) FROM notifications WHERE user_id = $1 AND read = false", [req.user.id]).catch(() => ({ rows: [{ count: 0 }] })),
      db.query('SELECT COUNT(*) FROM customers').catch(() => ({ rows: [{ count: 0 }] })),
      db.query("SELECT COUNT(*) FROM form_submissions WHERE status = 'new'").catch(() => ({ rows: [{ count: 0 }] })),
      db.query("SELECT COUNT(*) FROM orders WHERE status IN ('pending', 'processing', 'awaiting_payment')").catch(() => ({ rows: [{ count: 0 }] })),
      db.query("SELECT COUNT(*) FROM orders WHERE status IN ('paid', 'completed', 'succeeded')").catch(() => ({ rows: [{ count: 0 }] })),
      db.query('SELECT COUNT(*) FROM faqs').catch(() => ({ rows: [{ count: 0 }] })),
      db.query("SELECT COUNT(*) FROM leads WHERE status = 'new'").catch(() => ({ rows: [{ count: 0 }] }))
    ]);

    const recentActivity = await db.query(`
      SELECT al.*, u.first_name, u.last_name, u.email
      FROM activity_logs al
      LEFT JOIN users u ON al.user_id = u.id
      ORDER BY al.created_at DESC
      LIMIT 10
    `);

    const recentArticles = await db.query(`
      SELECT id, title, status, created_at
      FROM articles
      ORDER BY created_at DESC
      LIMIT 5
    `);

    const recentSubmissions = await db.query(`
      SELECT id, form_type, name, email, status, created_at
      FROM form_submissions
      ORDER BY created_at DESC
      LIMIT 6
    `).catch(() => ({ rows: [] }));

    const recentOrders = await db.query(`
      SELECT id, customer_name, customer_email, amount, currency, status, created_at
      FROM orders
      ORDER BY created_at DESC
      LIMIT 6
    `).catch(() => ({ rows: [] }));

    const activeMicrosites = await db.query(`
      SELECT id, name, primary_domain, status, deploy_platform, last_deployed_at
      FROM microsites
      ORDER BY updated_at DESC
      LIMIT 4
    `).catch(() => ({ rows: [] }));

    const google = await loadGoogleDashboardStats();

    res.render('dashboard/index', {
      title: 'Dashboard - WTS Admin',
      stats: {
        articles: parseInt(stats[0].rows[0].count),
        aiTools: parseInt(stats[1].rows[0].count),
        products: parseInt(stats[2].rows[0].count),
        glossary: parseInt(stats[3].rows[0].count),
        seoTerms: parseInt(stats[4].rows[0].count),
        images: parseInt(stats[5].rows[0].count),
        microsites: parseInt(stats[6].rows[0].count),
        drafts: parseInt(stats[7].rows[0].count),
        activeSites: parseInt(stats[8].rows[0].count),
        unreadNotifications: parseInt(stats[9].rows[0].count),
        customers: parseInt(stats[10].rows[0].count),
        newSubmissions: parseInt(stats[11].rows[0].count),
        pendingOrders: parseInt(stats[12].rows[0].count),
        paidOrders: parseInt(stats[13].rows[0].count),
        faqs: parseInt(stats[14].rows[0].count),
        leads: parseInt(stats[15].rows[0].count)
      },
      recentActivity: recentActivity.rows,
      recentArticles: recentArticles.rows,
      recentSubmissions: recentSubmissions.rows,
      recentOrders: recentOrders.rows,
      activeMicrosites: activeMicrosites.rows,
      google,
      currentPage: 'dashboard'
    });
  } catch (error) {
    console.error('Dashboard error:', error);
    res.render('dashboard/index', {
      title: 'Dashboard - WTS Admin',
      stats: emptyStats,
      recentActivity: [],
      recentArticles: [],
      recentSubmissions: [],
      recentOrders: [],
      activeMicrosites: [],
      google: { status: { ga4: { configured: false }, searchConsole: { configured: false }, adsense: { configured: false } } },
      currentPage: 'dashboard',
      error: 'Failed to load dashboard data'
    });
  }
});

router.get('/profile', (req, res) => {
  res.render('dashboard/profile', {
    title: 'Profile - WTS Admin',
    currentPage: 'profile'
  });
});

router.post('/profile', async (req, res) => {
  const { firstName, lastName, email } = req.body;

  try {
    await db.query(
      'UPDATE users SET first_name = $1, last_name = $2, email = $3, updated_at = CURRENT_TIMESTAMP WHERE id = $4',
      [firstName, lastName, email.toLowerCase(), req.user.id]
    );
    req.session.successMessage = 'Profile updated successfully';
    res.redirect('/dashboard/profile');
  } catch (error) {
    console.error('Profile update error:', error);
    req.session.errorMessage = 'Failed to update profile';
    res.redirect('/dashboard/profile');
  }
});

router.get('/settings', (req, res) => {
  res.render('dashboard/settings', {
    title: 'Settings - WTS Admin',
    currentPage: 'settings'
  });
});

module.exports = router;
