const { Pool } = require('pg');
const fs = require('fs');

// TLS configuration for the database connection.
//
// Production requires verified TLS: set PGSSLROOTCERT to the server's CA
// certificate (a file path, or the PEM content itself — Railway exposes it
// in the Postgres service variables) so certificates are actually
// validated. rejectUnauthorized:false (the previous behavior) accepts any
// certificate and allows man-in-the-middle interception of credentials
// and data.
//
// Outside production, PGSSL_INSECURE=true opts into unverified TLS for
// ad-hoc connections to managed databases; plain local connections use no
// TLS at all.
// Resolve the database host from whichever connection style is configured.
function getDbHost() {
  if (process.env.PGHOST) return process.env.PGHOST;
  if (process.env.DATABASE_URL) {
    try {
      return new URL(process.env.DATABASE_URL).hostname;
    } catch (_) {
      return null;
    }
  }
  return null;
}

// Railway's private network (*.railway.internal) reaches Postgres without
// crossing the public internet, and Postgres there presents no TLS
// certificate — so a plaintext connection is the platform-recommended setup
// and forcing TLS fails. Public / proxy hosts (and loopback, per the
// fail-fast contract enforced in boot.test.js) are NOT exempt and still
// require verified TLS in production.
function isTrustedPrivateHost(host) {
  if (!host) return false;
  return host.endsWith('.railway.internal');
}

function getSslConfig() {
  const rootCert = process.env.PGSSLROOTCERT;
  if (rootCert) {
    const ca = rootCert.includes('-----BEGIN CERTIFICATE-----')
      ? rootCert
      : fs.readFileSync(rootCert, 'utf8');
    // PGSSL_VERIFY:
    //   verify-full (default) — validate the CA chain AND that the
    //     certificate matches the host we dialed.
    //   verify-ca — validate the chain against the CA but skip hostname
    //     matching (Postgres sslmode=verify-ca semantics). Needed for
    //     managed databases (e.g. Railway's TCP proxy) whose self-signed
    //     certificates don't carry the proxy hostname in their SANs.
    //     Never falls back automatically — downgrading is an explicit,
    //     visible choice.
    const mode = process.env.PGSSL_VERIFY || 'verify-full';
    if (mode !== 'verify-full' && mode !== 'verify-ca') {
      throw new Error(`Invalid PGSSL_VERIFY value "${mode}". Use "verify-full" (default) or "verify-ca".`);
    }
    const ssl = { ca, rejectUnauthorized: true };
    if (mode === 'verify-ca') {
      ssl.checkServerIdentity = () => undefined;
    }
    return ssl;
  }

  if (process.env.PGSSL_INSECURE === 'true') {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('PGSSL_INSECURE is not allowed in production. Set PGSSLROOTCERT to the database CA certificate instead.');
    }
    return { rejectUnauthorized: false };
  }

  // Railway private network: connect without TLS. This is the recommended
  // Railway setup — the app and Postgres talk over the private network where
  // no certificate is presented — so it is allowed even in production. Public
  // and loopback hosts fall through to the requirement below.
  if (isTrustedPrivateHost(getDbHost())) {
    return false;
  }

  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      'Database TLS is not configured. Set PGSSLROOTCERT to the CA certificate ' +
      '(file path or PEM content) of your PostgreSQL server so certificates can be verified, ' +
      'or connect over the private network (e.g. *.railway.internal) where TLS is not required.'
    );
  }

  // Local development: plain connection
  return false;
}

// Database connection configuration
function getConnectionConfig() {
  // Railway provides DATABASE_URL or individual PG* variables
  if (process.env.DATABASE_URL) {
    return {
      connectionString: process.env.DATABASE_URL,
      ssl: getSslConfig()
    };
  }

  // Fallback to individual environment variables
  if (process.env.PGHOST) {
    return {
      host: process.env.PGHOST,
      port: parseInt(process.env.PGPORT || '5432'),
      user: process.env.PGUSER,
      password: process.env.PGPASSWORD,
      database: process.env.PGDATABASE,
      ssl: getSslConfig()
    };
  }

  // Local development fallback
  return {
    host: 'localhost',
    port: 5432,
    user: 'postgres',
    password: 'postgres',
    database: 'wts_admin'
  };
}

const pool = new Pool({
  ...getConnectionConfig(),
  max: Number(process.env.PG_POOL_MAX) || 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 5000,
});

// Handle pool errors
pool.on('error', (err) => {
  console.error('Unexpected database pool error:', err);
});

// Database operations
const db = {
  // Underlying pool (shared with connect-pg-simple so the session store
  // uses the same TLS configuration)
  pool,

  // Query helper
  query: async (text, params) => {
    const start = Date.now();
    try {
      const result = await pool.query(text, params);
      const duration = Date.now() - start;
      if (process.env.NODE_ENV !== 'production') {
        console.log('Query executed:', { text: text.substring(0, 50), duration, rows: result.rowCount });
      }
      return result;
    } catch (error) {
      console.error('Database query error:', error.message);
      throw error;
    }
  },

  // Get a client from the pool
  getClient: async () => {
    return await pool.connect();
  },

  // Initialize database tables
  initialize: async () => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      // Boot-DDL serialization: CREATE TABLE IF NOT EXISTS is not
      // concurrency-safe in Postgres — two processes can both pass the
      // NOT EXISTS check and race to insert the same pg_type row
      // ("duplicate key value violates pg_type_typname_nsp_index").
      // Parallel test servers and rolling deploys boot concurrently, so
      // take a transaction-scoped advisory lock (auto-released at
      // COMMIT/ROLLBACK): initializers run one at a time and every
      // IF NOT EXISTS stays truthful. The key is arbitrary but must match
      // src/modules/whiteboard/migrations.js.
      await client.query('SELECT pg_advisory_xact_lock(727150001)');

      // Users table
      await client.query(`
        CREATE TABLE IF NOT EXISTS users (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          email VARCHAR(255) UNIQUE NOT NULL,
          password_hash VARCHAR(255),
          first_name VARCHAR(100),
          last_name VARCHAR(100),
          role VARCHAR(50) DEFAULT 'user',
          avatar_url TEXT,
          provider VARCHAR(50) DEFAULT 'local',
          provider_id VARCHAR(255),
          email_verified BOOLEAN DEFAULT FALSE,
          verification_token VARCHAR(255),
          reset_token VARCHAR(255),
          reset_token_expires TIMESTAMP,
          last_login TIMESTAMP,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
      `);

      // RBAC + vendor extensions for the localization platform.
      // Roles: superadmin/admin (full control plane — 'admin' is the legacy
      // name and stays a synonym), translator (vendor scoped to the i18n
      // module + assigned_languages), user (no admin surface access).
      // payout_metadata holds an AES-256-GCM envelope (see
      // src/lib/payout-gateway.js) — bank details are never stored in
      // plaintext, only the gateway name and a masked label are readable.
      await client.query(`
        DO $$
        BEGIN
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='users' AND column_name='assigned_languages') THEN
            ALTER TABLE users ADD COLUMN assigned_languages TEXT[] DEFAULT '{}';
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='users' AND column_name='is_vendor') THEN
            ALTER TABLE users ADD COLUMN is_vendor BOOLEAN DEFAULT FALSE;
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='users' AND column_name='payout_metadata') THEN
            ALTER TABLE users ADD COLUMN payout_metadata JSONB DEFAULT '{}'::jsonb;
          END IF;
        END $$;
      `);

      // User sessions table (for connect-pg-simple)
      await client.query(`
        CREATE TABLE IF NOT EXISTS user_sessions (
          sid VARCHAR NOT NULL PRIMARY KEY,
          sess JSON NOT NULL,
          expire TIMESTAMP(6) NOT NULL
        )
      `);
      await client.query(`
        CREATE INDEX IF NOT EXISTS IDX_session_expire ON user_sessions (expire)
      `);

      // Articles table
      await client.query(`
        CREATE TABLE IF NOT EXISTS articles (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          title VARCHAR(500) NOT NULL,
          slug VARCHAR(500) UNIQUE NOT NULL,
          content TEXT,
          excerpt TEXT,
          featured_image TEXT,
          published_url TEXT,
          category VARCHAR(100),
          tags TEXT[],
          seo_title VARCHAR(255),
          seo_description TEXT,
          seo_keywords TEXT[],
          status VARCHAR(50) DEFAULT 'draft',
          featured BOOLEAN DEFAULT FALSE,
          author_id UUID REFERENCES users(id),
          published_at TIMESTAMP,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
      `);

      // Add featured column if it doesn't exist (for existing tables)
      await client.query(`
        DO $$
        BEGIN
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='articles' AND column_name='featured') THEN
            ALTER TABLE articles ADD COLUMN featured BOOLEAN DEFAULT FALSE;
          END IF;
        END $$;
      `);

      // Add published_url column if it doesn't exist (for existing tables)
      await client.query(`
        DO $$
        BEGIN
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='articles' AND column_name='published_url') THEN
            ALTER TABLE articles ADD COLUMN published_url TEXT;
          END IF;
        END $$;
      `);

      // Add time_to_read column if it doesn't exist (for existing tables)
      await client.query(`
        DO $$
        BEGIN
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='articles' AND column_name='time_to_read') THEN
            ALTER TABLE articles ADD COLUMN time_to_read INTEGER;
          END IF;
        END $$;
      `);

      // Add article_code column if it doesn't exist (for existing tables)
      await client.query(`
        DO $$
        BEGIN
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='articles' AND column_name='article_code') THEN
            ALTER TABLE articles ADD COLUMN article_code TEXT;
          END IF;
        END $$;
      `);

      // Add article_images column if it doesn't exist (for existing tables)
      await client.query(`
        DO $$
        BEGIN
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='articles' AND column_name='article_images') THEN
            ALTER TABLE articles ADD COLUMN article_images JSONB DEFAULT '[]'::jsonb;
          END IF;
        END $$;
      `);

      // Add social preview / Open Graph / Twitter Card columns to articles
      await client.query(`
        DO $$
        BEGIN
          -- Open Graph fields
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='articles' AND column_name='og_title') THEN
            ALTER TABLE articles ADD COLUMN og_title VARCHAR(255);
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='articles' AND column_name='og_description') THEN
            ALTER TABLE articles ADD COLUMN og_description TEXT;
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='articles' AND column_name='og_image') THEN
            ALTER TABLE articles ADD COLUMN og_image TEXT;
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='articles' AND column_name='og_type') THEN
            ALTER TABLE articles ADD COLUMN og_type VARCHAR(50) DEFAULT 'article';
          END IF;
          -- Twitter Card fields
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='articles' AND column_name='twitter_card') THEN
            ALTER TABLE articles ADD COLUMN twitter_card VARCHAR(50) DEFAULT 'summary_large_image';
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='articles' AND column_name='twitter_title') THEN
            ALTER TABLE articles ADD COLUMN twitter_title VARCHAR(255);
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='articles' AND column_name='twitter_description') THEN
            ALTER TABLE articles ADD COLUMN twitter_description VARCHAR(500);
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='articles' AND column_name='twitter_image') THEN
            ALTER TABLE articles ADD COLUMN twitter_image TEXT;
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='articles' AND column_name='twitter_site') THEN
            ALTER TABLE articles ADD COLUMN twitter_site VARCHAR(100);
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='articles' AND column_name='twitter_creator') THEN
            ALTER TABLE articles ADD COLUMN twitter_creator VARCHAR(100);
          END IF;
          -- Additional SEO/social fields
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='articles' AND column_name='canonical_url') THEN
            ALTER TABLE articles ADD COLUMN canonical_url TEXT;
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='articles' AND column_name='robots_meta') THEN
            ALTER TABLE articles ADD COLUMN robots_meta VARCHAR(255) DEFAULT 'index, follow';
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='articles' AND column_name='schema_markup') THEN
            ALTER TABLE articles ADD COLUMN schema_markup JSONB;
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='articles' AND column_name='citations') THEN
            ALTER TABLE articles ADD COLUMN citations JSONB DEFAULT '[]'::jsonb;
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='articles' AND column_name='content_labels') THEN
            ALTER TABLE articles ADD COLUMN content_labels JSONB DEFAULT '{}'::jsonb;
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='articles' AND column_name='text_article') THEN
            ALTER TABLE articles ADD COLUMN text_article TEXT;
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='articles' AND column_name='audio_files') THEN
            ALTER TABLE articles ADD COLUMN audio_files JSONB DEFAULT '{}'::jsonb;
          END IF;
          -- SEO fix: word_count for thin content detection
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='articles' AND column_name='word_count') THEN
            ALTER TABLE articles ADD COLUMN word_count INTEGER;
          END IF;
          -- SEO fix: Person author fields
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='articles' AND column_name='author_type') THEN
            ALTER TABLE articles ADD COLUMN author_type VARCHAR(20) DEFAULT 'organization';
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='articles' AND column_name='author_name') THEN
            ALTER TABLE articles ADD COLUMN author_name VARCHAR(255);
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='articles' AND column_name='author_job_title') THEN
            ALTER TABLE articles ADD COLUMN author_job_title VARCHAR(255);
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='articles' AND column_name='author_url') THEN
            ALTER TABLE articles ADD COLUMN author_url TEXT;
          END IF;
          -- Slug rename history: public API answers old URLs via this list
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='articles' AND column_name='previous_slugs') THEN
            ALTER TABLE articles ADD COLUMN previous_slugs TEXT[] DEFAULT '{}';
          END IF;
        END $$;
      `);

      // SEO Terms table
      await client.query(`
        CREATE TABLE IF NOT EXISTS seo_terms (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          term VARCHAR(255) NOT NULL,
          definition TEXT,
          category VARCHAR(100),
          related_terms TEXT[],
          examples TEXT,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
      `);

      // Add new seo_terms columns
      await client.query(`
        DO $$
        BEGIN
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='seo_terms' AND column_name='slug') THEN
            ALTER TABLE seo_terms ADD COLUMN slug VARCHAR(255);
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='seo_terms' AND column_name='short_definition') THEN
            ALTER TABLE seo_terms ADD COLUMN short_definition TEXT;
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='seo_terms' AND column_name='bullets') THEN
            ALTER TABLE seo_terms ADD COLUMN bullets JSONB DEFAULT '[]'::jsonb;
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='seo_terms' AND column_name='video_url') THEN
            ALTER TABLE seo_terms ADD COLUMN video_url TEXT;
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='seo_terms' AND column_name='featured_image') THEN
            ALTER TABLE seo_terms ADD COLUMN featured_image TEXT;
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='seo_terms' AND column_name='article_link') THEN
            ALTER TABLE seo_terms ADD COLUMN article_link TEXT;
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='seo_terms' AND column_name='glossary_link') THEN
            ALTER TABLE seo_terms ADD COLUMN glossary_link TEXT;
          END IF;
        END $$;
      `);

      // AI Tools table
      await client.query(`
        CREATE TABLE IF NOT EXISTS ai_tools (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          name VARCHAR(255) NOT NULL,
          description TEXT,
          category VARCHAR(100),
          website_url TEXT,
          pricing_model VARCHAR(100),
          features TEXT[],
          pros TEXT[],
          cons TEXT[],
          rating DECIMAL(3,2),
          logo_url TEXT,
          status VARCHAR(50) DEFAULT 'active',
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
      `);
      // Mobile store deep links for public directory panel
      await client.query(`
        DO $$
        BEGIN
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='ai_tools' AND column_name='app_store_url') THEN
            ALTER TABLE ai_tools ADD COLUMN app_store_url TEXT;
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='ai_tools' AND column_name='play_store_url') THEN
            ALTER TABLE ai_tools ADD COLUMN play_store_url TEXT;
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='ai_tools' AND column_name='source') THEN
            ALTER TABLE ai_tools ADD COLUMN source VARCHAR(120);
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='ai_tools' AND column_name='slug') THEN
            ALTER TABLE ai_tools ADD COLUMN slug VARCHAR(255);
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='ai_tools' AND column_name='featured_image') THEN
            ALTER TABLE ai_tools ADD COLUMN featured_image TEXT;
          END IF;
        END $$;
      `);
      await client.query(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_ai_tools_slug_unique
        ON ai_tools (slug) WHERE slug IS NOT NULL AND slug <> '';
      `);
      // Backfill: slug was never written by the admin routes, so public
      // detail URLs were re-derived from the (mutable) name on every
      // request — renaming a tool silently moved its URL away from the
      // static page. Freeze the current name-derived slug once; idempotent
      // (only touches rows without a slug).
      {
        const unslugged = await client.query(`SELECT id, name FROM ai_tools WHERE slug IS NULL OR slug = ''`);
        for (const row of unslugged.rows) {
          const base = String(row.name || '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).join('-').slice(0, 80) || 'tool';
          let slug = base;
          for (let n = 2; (await client.query('SELECT 1 FROM ai_tools WHERE slug = $1 LIMIT 1', [slug])).rows.length; n++) {
            slug = `${base}-${n}`;
          }
          await client.query('UPDATE ai_tools SET slug = $1 WHERE id = $2', [slug, row.id]);
        }
      }

      // Glossary table
      await client.query(`
        CREATE TABLE IF NOT EXISTS glossary (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          term VARCHAR(255) NOT NULL,
          definition TEXT NOT NULL,
          category VARCHAR(100),
          related_terms TEXT[],
          letter CHAR(1),
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
      `);

      // Add new glossary columns
      await client.query(`
        DO $$
        BEGIN
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='glossary' AND column_name='slug') THEN
            ALTER TABLE glossary ADD COLUMN slug VARCHAR(255);
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='glossary' AND column_name='video_url') THEN
            ALTER TABLE glossary ADD COLUMN video_url TEXT;
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='glossary' AND column_name='featured_image') THEN
            ALTER TABLE glossary ADD COLUMN featured_image TEXT;
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='glossary' AND column_name='article_link') THEN
            ALTER TABLE glossary ADD COLUMN article_link TEXT;
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='glossary' AND column_name='bullets') THEN
            ALTER TABLE glossary ADD COLUMN bullets JSONB DEFAULT '[]'::jsonb;
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='glossary' AND column_name='example') THEN
            ALTER TABLE glossary ADD COLUMN example TEXT;
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='glossary' AND column_name='categories') THEN
            ALTER TABLE glossary ADD COLUMN categories TEXT[];
          END IF;
        END $$;
      `);

      // Affiliate Solutions table
      await client.query(`
        CREATE TABLE IF NOT EXISTS affiliate_solutions (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          name VARCHAR(255) NOT NULL,
          description TEXT,
          commission_rate VARCHAR(100),
          cookie_duration VARCHAR(100),
          payout_threshold DECIMAL(10,2),
          affiliate_url TEXT,
          category VARCHAR(100),
          status VARCHAR(50) DEFAULT 'active',
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
      `);

      // Agencies table
      await client.query(`
        CREATE TABLE IF NOT EXISTS agencies (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          name VARCHAR(255) NOT NULL,
          description TEXT,
          services TEXT[],
          contact_email VARCHAR(255),
          contact_phone VARCHAR(50),
          website_url TEXT,
          logo_url TEXT,
          location VARCHAR(255),
          status VARCHAR(50) DEFAULT 'active',
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
      `);

      // Products table
      await client.query(`
        CREATE TABLE IF NOT EXISTS products (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          name VARCHAR(255) NOT NULL,
          description TEXT,
          price DECIMAL(10,2),
          currency VARCHAR(10) DEFAULT 'USD',
          category VARCHAR(100),
          features TEXT[],
          image_url TEXT,
          status VARCHAR(50) DEFAULT 'active',
          stripe_product_id VARCHAR(255),
          stripe_price_id VARCHAR(255),
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
      `);

      // Add enhanced product fields for service page integration
      await client.query(`
        DO $$
        BEGIN
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='products' AND column_name='slug') THEN
            ALTER TABLE products ADD COLUMN slug VARCHAR(255);
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='products' AND column_name='service_page') THEN
            ALTER TABLE products ADD COLUMN service_page VARCHAR(100);
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='products' AND column_name='icon_class') THEN
            ALTER TABLE products ADD COLUMN icon_class VARCHAR(100) DEFAULT 'fas fa-box';
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='products' AND column_name='animation_class') THEN
            ALTER TABLE products ADD COLUMN animation_class VARCHAR(100) DEFAULT 'kinetic-pulse-float';
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='products' AND column_name='sort_order') THEN
            ALTER TABLE products ADD COLUMN sort_order INTEGER DEFAULT 0;
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='products' AND column_name='product_type') THEN
            ALTER TABLE products ADD COLUMN product_type VARCHAR(50) DEFAULT 'service';
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='products' AND column_name='download_url') THEN
            ALTER TABLE products ADD COLUMN download_url TEXT;
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='products' AND column_name='slide_in_title') THEN
            ALTER TABLE products ADD COLUMN slide_in_title VARCHAR(500);
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='products' AND column_name='slide_in_subtitle') THEN
            ALTER TABLE products ADD COLUMN slide_in_subtitle TEXT;
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='products' AND column_name='slide_in_content') THEN
            ALTER TABLE products ADD COLUMN slide_in_content TEXT;
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='products' AND column_name='slide_in_image') THEN
            ALTER TABLE products ADD COLUMN slide_in_image TEXT;
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='products' AND column_name='slide_in_video') THEN
            ALTER TABLE products ADD COLUMN slide_in_video TEXT;
          END IF;
          -- Related knowledge article (SEO / confidence): linked from product side panel title
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='products' AND column_name='article_url') THEN
            ALTER TABLE products ADD COLUMN article_url TEXT;
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='products' AND column_name='article_title') THEN
            ALTER TABLE products ADD COLUMN article_title VARCHAR(255);
          END IF;
          -- Side-panel teaser (drive full-article clicks): chapters / facts / sources
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='products' AND column_name='article_chapters') THEN
            ALTER TABLE products ADD COLUMN article_chapters TEXT[];
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='products' AND column_name='article_facts') THEN
            ALTER TABLE products ADD COLUMN article_facts TEXT[];
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='products' AND column_name='article_sources') THEN
            ALTER TABLE products ADD COLUMN article_sources TEXT[];
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='products' AND column_name='is_featured') THEN
            ALTER TABLE products ADD COLUMN is_featured BOOLEAN DEFAULT FALSE;
          END IF;
          -- Flexible pricing & billing options
          -- pricing_type: one_time (single purchase, uses the price column) or subscription (uses monthly/yearly prices)
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='products' AND column_name='pricing_type') THEN
            ALTER TABLE products ADD COLUMN pricing_type VARCHAR(50) DEFAULT 'one_time';
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='products' AND column_name='monthly_price') THEN
            ALTER TABLE products ADD COLUMN monthly_price DECIMAL(10,2);
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='products' AND column_name='yearly_price') THEN
            ALTER TABLE products ADD COLUMN yearly_price DECIMAL(10,2);
          END IF;
          -- Optional manual override for the displayed annual discount; if NULL it is computed from monthly vs yearly price
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='products' AND column_name='annual_discount_pct') THEN
            ALTER TABLE products ADD COLUMN annual_discount_pct INTEGER;
          END IF;
          -- Which billing period is selected by default on the product page ('monthly' or 'yearly')
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='products' AND column_name='default_billing') THEN
            ALTER TABLE products ADD COLUMN default_billing VARCHAR(20) DEFAULT 'monthly';
          END IF;
          -- Allow customers to switch between monthly/yearly on the product page
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='products' AND column_name='allow_billing_toggle') THEN
            ALTER TABLE products ADD COLUMN allow_billing_toggle BOOLEAN DEFAULT TRUE;
          END IF;
          -- Separate Stripe Price IDs for recurring billing periods
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='products' AND column_name='stripe_price_id_monthly') THEN
            ALTER TABLE products ADD COLUMN stripe_price_id_monthly VARCHAR(255);
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='products' AND column_name='stripe_price_id_yearly') THEN
            ALTER TABLE products ADD COLUMN stripe_price_id_yearly VARCHAR(255);
          END IF;
          -- Catalog taxonomy & lead-first commerce model
          -- subcategory: constrained child of service_page (see src/config/product-taxonomy.js)
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='products' AND column_name='subcategory') THEN
            ALTER TABLE products ADD COLUMN subcategory VARCHAR(120);
          END IF;
          -- purchase_mode: 'consult' (request a quote / book a call) or 'buy' (self-serve checkout)
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='products' AND column_name='purchase_mode') THEN
            ALTER TABLE products ADD COLUMN purchase_mode VARCHAR(20) DEFAULT 'consult';
          END IF;
          -- price_unit: how a one-time price is quoted ('fixed','hour','item','quantity')
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='products' AND column_name='price_unit') THEN
            ALTER TABLE products ADD COLUMN price_unit VARCHAR(30) DEFAULT 'fixed';
          END IF;
          -- industries: cross-cutting audience tags (from the "Ideal For" lines)
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='products' AND column_name='industries') THEN
            ALTER TABLE products ADD COLUMN industries TEXT[];
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='products' AND column_name='sku') THEN
            ALTER TABLE products ADD COLUMN sku VARCHAR(100);
          END IF;
          -- stripe_payment_link: a Stripe Payment Link (buy.stripe.com/...) for self-serve items
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='products' AND column_name='stripe_payment_link') THEN
            ALTER TABLE products ADD COLUMN stripe_payment_link TEXT;
          END IF;
          -- cta_form_type: which form_template the product's "Request a Quote" CTA
          -- opens. NULL falls back to the generic 'consultation' form. Kept as a
          -- plain column (not an FK) so deleting a form can't block product edits;
          -- the front end falls back if the referenced form is gone/inactive.
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='products' AND column_name='cta_form_type') THEN
            ALTER TABLE products ADD COLUMN cta_form_type VARCHAR(100);
          END IF;
          -- quantity_tiers: volume-discount pricing for pricing_type='tiered'.
          -- JSONB array of { min_qty, unit_price } sorted ascending by min_qty;
          -- the unit price applies from that quantity up to the next tier.
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='products' AND column_name='quantity_tiers') THEN
            ALTER TABLE products ADD COLUMN quantity_tiers JSONB DEFAULT '[]'::jsonb;
          END IF;
          -- setup_fee: optional one-time fee charged alongside the first
          -- subscription payment (e.g. onboarding or custom design work).
          -- Subscription products only; one-time products fold it into price.
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='products' AND column_name='setup_fee') THEN
            ALTER TABLE products ADD COLUMN setup_fee DECIMAL(10,2);
          END IF;
          -- setup_fee_label: what the fee is called on the product page and
          -- Stripe receipt (e.g. 'Custom design'). NULL renders as 'Setup fee'.
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='products' AND column_name='setup_fee_label') THEN
            ALTER TABLE products ADD COLUMN setup_fee_label VARCHAR(120);
          END IF;
          -- Stripe Price ID (one-time price) for the setup fee; when set it is
          -- used at checkout instead of ad-hoc price_data.
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='products' AND column_name='stripe_price_id_setup') THEN
            ALTER TABLE products ADD COLUMN stripe_price_id_setup VARCHAR(255);
          END IF;
          -- BCEL OnePay (Laos): URL of the merchant QR image customers scan in
          -- the BCEL One app. Setting it offers "Pay with BCEL OnePay" on the
          -- product page alongside (or instead of) Stripe.
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='products' AND column_name='bcel_qr_url') THEN
            ALTER TABLE products ADD COLUMN bcel_qr_url TEXT;
          END IF;
          -- LAK amount to show next to the BCEL QR (kip has no decimals and
          -- runs to millions, hence DECIMAL(14,0)). NULL shows the product's
          -- own currency with a "pay the LAK equivalent" note instead.
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='products' AND column_name='price_lak') THEN
            ALTER TABLE products ADD COLUMN price_lak DECIMAL(14,0);
          END IF;
          -- bcel_options: manual BCEL QR price points while there is no bank
          -- API — JSONB array of { label, lak, qr_url }, one entry per amount
          -- (e.g. "Yearly + design", "Yearly", "Monthly"). The customer picks
          -- the matching option in the payment modal. bcel_qr_url/price_lak
          -- mirror the first entry for backward compatibility.
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='products' AND column_name='bcel_options') THEN
            ALTER TABLE products ADD COLUMN bcel_options JSONB DEFAULT '[]'::jsonb;
          END IF;
          -- price_options: named variants for pricing_type='options'
          -- JSONB array of { key, label, sku, price, strategy, stripe_price_id, features, description }
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='products' AND column_name='price_options') THEN
            ALTER TABLE products ADD COLUMN price_options JSONB DEFAULT '[]'::jsonb;
          END IF;
        END $$;
      `);

      // Sidebar Items table (for editable sidebar navigation on public site)
      await client.query(`
        CREATE TABLE IF NOT EXISTS sidebar_items (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          label VARCHAR(255) NOT NULL,
          url VARCHAR(500),
          icon_class VARCHAR(100) DEFAULT 'fas fa-link',
          parent_id UUID REFERENCES sidebar_items(id) ON DELETE CASCADE,
          section VARCHAR(100) NOT NULL,
          sort_order INTEGER DEFAULT 0,
          is_visible BOOLEAN DEFAULT TRUE,
          open_in_new_tab BOOLEAN DEFAULT FALSE,
          css_class VARCHAR(255),
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
      `);

      // Add page-specific sidebar fields
      await client.query(`
        DO $$
        BEGIN
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='sidebar_items' AND column_name='page_url') THEN
            ALTER TABLE sidebar_items ADD COLUMN page_url VARCHAR(500);
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='sidebar_items' AND column_name='content_html') THEN
            ALTER TABLE sidebar_items ADD COLUMN content_html TEXT;
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='sidebar_items' AND column_name='button_label') THEN
            ALTER TABLE sidebar_items ADD COLUMN button_label VARCHAR(255) DEFAULT 'Help';
          END IF;
          -- action_type: what the floating button does when clicked.
          --   'panel' (default) — opens the slide-in HTML panel (legacy behaviour)
          --   'link'  — navigates to the url column (honouring open_in_new_tab)
          --   'modal' — opens the shared quote/contact modal for target_form_type
          -- This lets the hard-coded "Affiliate Application"/"leave a message" tab be
          -- reproduced as an admin-managed sidebar item instead of static markup.
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='sidebar_items' AND column_name='action_type') THEN
            ALTER TABLE sidebar_items ADD COLUMN action_type VARCHAR(20) DEFAULT 'panel';
          END IF;
          -- target_form_type: which form_template the 'modal' action opens. Kept as a
          -- plain column (not an FK) so deleting a form can't block sidebar edits; the
          -- front end falls back to whatever form is mounted if it's gone.
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='sidebar_items' AND column_name='target_form_type') THEN
            ALTER TABLE sidebar_items ADD COLUMN target_form_type VARCHAR(100);
          END IF;
        END $$;
      `);

      // Top navigation menus (header/footer) — admin-managed replacement for the
      // hard-coded nav markup duplicated across the static site. Mirrors the
      // sidebar_items pattern: a self-referencing parent_id supports dropdowns,
      // and `location` groups items into a named menu (e.g. 'header', 'footer').
      await client.query(`
        CREATE TABLE IF NOT EXISTS menu_items (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          label VARCHAR(255) NOT NULL,
          url VARCHAR(500),
          icon_class VARCHAR(100),
          parent_id UUID REFERENCES menu_items(id) ON DELETE CASCADE,
          location VARCHAR(100) NOT NULL DEFAULT 'header',
          sort_order INTEGER DEFAULT 0,
          is_visible BOOLEAN DEFAULT TRUE,
          open_in_new_tab BOOLEAN DEFAULT FALSE,
          css_class VARCHAR(255),
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
      `);
      await client.query(`CREATE INDEX IF NOT EXISTS idx_menu_items_location ON menu_items(location, is_visible)`);
      await client.query(`CREATE INDEX IF NOT EXISTS idx_menu_items_parent ON menu_items(parent_id)`);

      // Site settings — simple key/value store for editable, non-link content.
      // Used by Footer Settings (social URLs, contact details, copyright). The
      // footer's link columns themselves are managed as menu_items (location
      // 'footer' / 'footer-legal'); this table holds everything that isn't a link.
      await client.query(`
        CREATE TABLE IF NOT EXISTS site_settings (
          key VARCHAR(120) PRIMARY KEY,
          value TEXT,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
      `);

      // Footer variants — named footers (e.g. 'main', 'resources') that pages
      // can be assigned to. A variant's content is stored in the same places as
      // the default footer, namespaced by slug: link columns in menu_items at
      // location 'footer:<slug>' / 'footer-legal:<slug>' (the 'main' variant uses
      // the legacy 'footer' / 'footer-legal'), and social/contact/copyright in
      // site_settings keyed 'footer:<slug>:<field>' ('main' uses 'footer_<field>').
      await client.query(`
        CREATE TABLE IF NOT EXISTS footer_variants (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          slug VARCHAR(60) UNIQUE NOT NULL,
          name VARCHAR(120) NOT NULL,
          is_default BOOLEAN DEFAULT FALSE,
          sort_order INTEGER DEFAULT 0,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
      `);
      // Page → variant assignments (URL pattern, evaluated in sort order; exact
      // path or '/*' suffix wildcard; variant 'keep' leaves a page's footer as-is).
      await client.query(`
        CREATE TABLE IF NOT EXISTS footer_assignments (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          pattern VARCHAR(300) NOT NULL,
          variant_slug VARCHAR(60) NOT NULL,
          sort_order INTEGER DEFAULT 0,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
      `);
      // Ensure the default 'main' variant exists.
      await client.query(
        `INSERT INTO footer_variants (slug, name, is_default, sort_order)
         VALUES ('main', 'Main', TRUE, 0) ON CONFLICT (slug) DO NOTHING`
      );

      // Orders table (for Stripe payment tracking)
      await client.query(`
        CREATE TABLE IF NOT EXISTS orders (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          product_id UUID REFERENCES products(id),
          customer_email VARCHAR(255) NOT NULL,
          customer_name VARCHAR(255),
          amount DECIMAL(10,2) NOT NULL,
          currency VARCHAR(10) DEFAULT 'USD',
          stripe_session_id VARCHAR(255),
          stripe_payment_intent VARCHAR(255),
          status VARCHAR(50) DEFAULT 'pending',
          download_count INTEGER DEFAULT 0,
          metadata JSONB DEFAULT '{}',
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
      `);

      // Record the product SKU, purchased quantity and per-unit price on each
      // order so receipts/exports read "SKU × N at $X/ea" — important now that a
      // single product (one SKU) can be bought at volume-tiered quantities.
      await client.query(`
        DO $$
        BEGIN
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='orders' AND column_name='sku') THEN
            ALTER TABLE orders ADD COLUMN sku VARCHAR(100);
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='orders' AND column_name='quantity') THEN
            ALTER TABLE orders ADD COLUMN quantity INTEGER DEFAULT 1;
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='orders' AND column_name='unit_price') THEN
            ALTER TABLE orders ADD COLUMN unit_price DECIMAL(10,2);
          END IF;
          -- How the customer paid: 'stripe' (checkout session) or 'bcel_qr'
          -- (manual BCEL OnePay transfer, verified against the bank statement).
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='orders' AND column_name='payment_method') THEN
            ALTER TABLE orders ADD COLUMN payment_method VARCHAR(30) DEFAULT 'stripe';
          END IF;
          -- Customer-portal account this order belongs to. Linked lazily: on
          -- checkout when the email is known, and on portal login by email.
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='orders' AND column_name='customer_id') THEN
            ALTER TABLE orders ADD COLUMN customer_id UUID;
          END IF;
          -- amount was created NOT NULL but is legitimately unknown when a
          -- saved Stripe Price ID is charged (Stripe owns the amount), so
          -- those checkouts violated the constraint and failed to record.
          IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='orders' AND column_name='amount' AND is_nullable='NO') THEN
            ALTER TABLE orders ALTER COLUMN amount DROP NOT NULL;
          END IF;
          -- Invoice and receipt numbers are assigned automatically: an invoice
          -- when the order is recorded, a receipt when the payment completes.
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='orders' AND column_name='invoice_number') THEN
            ALTER TABLE orders ADD COLUMN invoice_number VARCHAR(40);
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='orders' AND column_name='receipt_number') THEN
            ALTER TABLE orders ADD COLUMN receipt_number VARCHAR(40);
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='orders' AND column_name='invoiced_at') THEN
            ALTER TABLE orders ADD COLUMN invoiced_at TIMESTAMP;
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='orders' AND column_name='receipt_issued_at') THEN
            ALTER TABLE orders ADD COLUMN receipt_issued_at TIMESTAMP;
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='orders' AND column_name='stripe_charge_id') THEN
            ALTER TABLE orders ADD COLUMN stripe_charge_id VARCHAR(255);
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='orders' AND column_name='stripe_receipt_url') THEN
            ALTER TABLE orders ADD COLUMN stripe_receipt_url TEXT;
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='orders' AND column_name='stripe_payment_status') THEN
            ALTER TABLE orders ADD COLUMN stripe_payment_status VARCHAR(40);
          END IF;
        END $$;
      `);
      await client.query(`CREATE SEQUENCE IF NOT EXISTS order_invoice_seq`);
      await client.query(`CREATE SEQUENCE IF NOT EXISTS order_receipt_seq`);
      await client.query(`CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_invoice_number ON orders (invoice_number) WHERE invoice_number IS NOT NULL`);
      await client.query(`CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_receipt_number ON orders (receipt_number) WHERE receipt_number IS NOT NULL`);

      // Trail of received (signature-verified) payment webhooks — powers the
      // admin Payments panel's "last webhook received" and per-event outcome
      // display. Best-effort writes; the webhook must acknowledge regardless.
      await client.query(`
        CREATE TABLE IF NOT EXISTS payment_webhook_events (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          event_type VARCHAR(60),
          stripe_session_id VARCHAR(255),
          outcome VARCHAR(200),
          received_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
      `);
      await client.query(`
        CREATE INDEX IF NOT EXISTS idx_webhook_events_received
        ON payment_webhook_events (received_at DESC)
      `);
      await client.query(`
        DO $$
        BEGIN
          IF EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_name='payment_webhook_events' AND column_name='event_type'
              AND character_maximum_length IS NOT NULL AND character_maximum_length < 80
          ) THEN
            ALTER TABLE payment_webhook_events ALTER COLUMN event_type TYPE VARCHAR(80);
          END IF;
          IF NOT EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_name='payment_webhook_events' AND column_name='stripe_object_id'
          ) THEN
            ALTER TABLE payment_webhook_events ADD COLUMN stripe_object_id VARCHAR(255);
          END IF;
        END $$;
      `);

      // Customer portal accounts — completely separate from the admin `users`
      // table. Passwordless: customers sign in via emailed magic links, so
      // there is no password column at all.
      await client.query(`
        CREATE TABLE IF NOT EXISTS customers (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          email VARCHAR(255) NOT NULL UNIQUE,
          name VARCHAR(255),
          status VARCHAR(30) DEFAULT 'active',
          last_login_at TIMESTAMP,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
      `);

      // Profile + optional password. password_hash stays NULL until the
      // customer chooses to set one in their profile — magic links always
      // keep working either way.
      await client.query(`
        DO $$
        BEGIN
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='customers' AND column_name='password_hash') THEN
            ALTER TABLE customers ADD COLUMN password_hash VARCHAR(255);
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='customers' AND column_name='company') THEN
            ALTER TABLE customers ADD COLUMN company VARCHAR(255);
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='customers' AND column_name='phone') THEN
            ALTER TABLE customers ADD COLUMN phone VARCHAR(50);
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='customers' AND column_name='role') THEN
            ALTER TABLE customers ADD COLUMN role VARCHAR(20) DEFAULT 'client';
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='customers' AND column_name='preferred_language') THEN
            ALTER TABLE customers ADD COLUMN preferred_language VARCHAR(8);
          END IF;
        END $$;
      `);

      // Finance board: one local copy of the billing objects the CMS needs
      // to show customers, invoices, quotes, subscriptions, adjustments,
      // and the ledger. Stripe remains the payment processor; these rows
      // keep the admin board readable without opening the Stripe Dashboard.
      await client.query(`
        CREATE TABLE IF NOT EXISTS finance_customers (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          customer_id UUID REFERENCES customers(id) ON DELETE SET NULL,
          stripe_customer_id VARCHAR(255) UNIQUE,
          email VARCHAR(255),
          name VARCHAR(255),
          company VARCHAR(255),
          phone VARCHAR(50),
          billing_line1 TEXT,
          billing_city VARCHAR(120),
          billing_country VARCHAR(80),
          payment_method_brand VARCHAR(40),
          payment_method_last4 VARCHAR(8),
          metadata JSONB DEFAULT '{}',
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
      `);
      await client.query(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_finance_customers_cms
        ON finance_customers (customer_id) WHERE customer_id IS NOT NULL
      `);
      await client.query(`
        CREATE TABLE IF NOT EXISTS finance_invoices (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          invoice_number VARCHAR(40) UNIQUE,
          customer_id UUID,
          finance_customer_id UUID REFERENCES finance_customers(id) ON DELETE SET NULL,
          order_id UUID,
          stripe_invoice_id VARCHAR(255) UNIQUE,
          stripe_payment_intent VARCHAR(255),
          stripe_charge_id VARCHAR(255),
          status VARCHAR(30) NOT NULL DEFAULT 'open',
          collection_method VARCHAR(40) NOT NULL DEFAULT 'charge_automatically',
          currency VARCHAR(10) DEFAULT 'USD',
          issue_date TIMESTAMP,
          due_date TIMESTAMP,
          payment_terms VARCHAR(80) DEFAULT 'Due on receipt',
          subtotal DECIMAL(12,2),
          tax_amount DECIMAL(12,2) DEFAULT 0,
          discount_amount DECIMAL(12,2) DEFAULT 0,
          total DECIMAL(12,2),
          amount_paid DECIMAL(12,2) DEFAULT 0,
          amount_due DECIMAL(12,2) DEFAULT 0,
          hosted_invoice_url TEXT,
          invoice_pdf TEXT,
          receipt_number VARCHAR(40),
          receipt_url TEXT,
          attempt_count INTEGER DEFAULT 0,
          next_payment_attempt TIMESTAMP,
          metadata JSONB DEFAULT '{}',
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
      `);
      await client.query(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_finance_invoices_order
        ON finance_invoices (order_id) WHERE order_id IS NOT NULL
      `);
      await client.query(`
        CREATE INDEX IF NOT EXISTS idx_finance_invoices_status
        ON finance_invoices (status, issue_date DESC)
      `);
      await client.query(`
        CREATE TABLE IF NOT EXISTS finance_invoice_items (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          invoice_id UUID NOT NULL REFERENCES finance_invoices(id) ON DELETE CASCADE,
          product_id UUID,
          description TEXT NOT NULL,
          quantity INTEGER DEFAULT 1,
          unit_amount DECIMAL(12,2),
          amount DECIMAL(12,2),
          tax_amount DECIMAL(12,2) DEFAULT 0,
          discount_amount DECIMAL(12,2) DEFAULT 0,
          metadata JSONB DEFAULT '{}'
        )
      `);
      await client.query(`
        CREATE TABLE IF NOT EXISTS finance_quotes (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          quote_number VARCHAR(40),
          customer_id UUID,
          finance_customer_id UUID REFERENCES finance_customers(id) ON DELETE SET NULL,
          stripe_quote_id VARCHAR(255) UNIQUE,
          status VARCHAR(30) DEFAULT 'draft',
          currency VARCHAR(10) DEFAULT 'USD',
          amount DECIMAL(12,2),
          description TEXT,
          accepted_invoice_id UUID,
          metadata JSONB DEFAULT '{}',
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
      `);
      await client.query(`
        CREATE TABLE IF NOT EXISTS finance_subscriptions (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          customer_id UUID,
          finance_customer_id UUID REFERENCES finance_customers(id) ON DELETE SET NULL,
          product_id UUID,
          stripe_subscription_id VARCHAR(255) UNIQUE,
          status VARCHAR(40) DEFAULT 'incomplete',
          interval VARCHAR(20),
          amount DECIMAL(12,2),
          currency VARCHAR(10) DEFAULT 'USD',
          current_period_start TIMESTAMP,
          current_period_end TIMESTAMP,
          cancel_at_period_end BOOLEAN DEFAULT FALSE,
          metadata JSONB DEFAULT '{}',
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
      `);
      await client.query(`
        CREATE TABLE IF NOT EXISTS finance_modifiers (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          kind VARCHAR(20) NOT NULL,
          stripe_id VARCHAR(255) UNIQUE,
          name VARCHAR(255),
          percent DECIMAL(8,4),
          amount DECIMAL(12,2),
          currency VARCHAR(10),
          active BOOLEAN DEFAULT TRUE,
          metadata JSONB DEFAULT '{}',
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
      `);
      await client.query(`
        CREATE TABLE IF NOT EXISTS finance_adjustments (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          kind VARCHAR(20) NOT NULL,
          stripe_id VARCHAR(255) UNIQUE,
          invoice_id UUID REFERENCES finance_invoices(id) ON DELETE SET NULL,
          stripe_charge_id VARCHAR(255),
          amount DECIMAL(12,2),
          currency VARCHAR(10) DEFAULT 'USD',
          status VARCHAR(40),
          reason TEXT,
          evidence_due_by TIMESTAMP,
          metadata JSONB DEFAULT '{}',
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
      `);
      await client.query(`
        CREATE TABLE IF NOT EXISTS finance_ledger (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          entry_group UUID NOT NULL,
          account VARCHAR(60) NOT NULL,
          debit DECIMAL(12,2) DEFAULT 0,
          credit DECIMAL(12,2) DEFAULT 0,
          currency VARCHAR(10) DEFAULT 'USD',
          description TEXT,
          source_type VARCHAR(40),
          source_id VARCHAR(80),
          occurred_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
      `);
      await client.query(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_finance_ledger_source
        ON finance_ledger (source_type, source_id, account)
        WHERE source_type IS NOT NULL AND source_id IS NOT NULL
      `);
      await client.query(`
        CREATE TABLE IF NOT EXISTS finance_audit_log (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          entity_type VARCHAR(40) NOT NULL,
          entity_id VARCHAR(80),
          action VARCHAR(60) NOT NULL,
          actor VARCHAR(120),
          details JSONB DEFAULT '{}',
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
      `);
      await client.query(`
        CREATE INDEX IF NOT EXISTS idx_finance_audit_created
        ON finance_audit_log (created_at DESC)
      `);
      await client.query(`
        CREATE TABLE IF NOT EXISTS finance_sync_state (
          key VARCHAR(60) PRIMARY KEY,
          value JSONB DEFAULT '{}',
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
      `);

      // Magic-link login tokens: single-use, short-lived, stored hashed so a
      // database leak cannot be replayed into a session.
      await client.query(`
        CREATE TABLE IF NOT EXISTS customer_login_tokens (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          customer_id UUID NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
          token_hash VARCHAR(64) NOT NULL UNIQUE,
          expires_at TIMESTAMP NOT NULL,
          used_at TIMESTAMP,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
      `);

      // Partner-program enrollments (affiliate | dropship | white_label):
      // one per (customer, program). Self-serve applications land as
      // 'pending' and a human flips them in the admin — capability, not
      // account creation, is the gated step. Program-specific data
      // (referral codes, branding, tiers) grows inside meta until a
      // program earns its own tables.
      // status: pending → active | rejected (re-applyable) | suspended.
      await client.query(`
        CREATE TABLE IF NOT EXISTS partner_enrollments (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          customer_id UUID NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
          program VARCHAR(30) NOT NULL,
          status VARCHAR(20) NOT NULL DEFAULT 'pending',
          note TEXT,
          admin_note TEXT,
          meta JSONB DEFAULT '{}'::jsonb,
          decided_by UUID REFERENCES users(id),
          decided_at TIMESTAMP,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          UNIQUE (customer_id, program)
        )
      `);
      await client.query(`
        CREATE INDEX IF NOT EXISTS idx_partner_enrollments_status ON partner_enrollments (status, created_at)
      `);

      // Services a signed-in customer saved to their plan ("Add to My
      // Services"). One row per customer/product; billing_period remembers
      // which option they were looking at.
      await client.query(`
        CREATE TABLE IF NOT EXISTS saved_services (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          customer_id UUID NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
          product_id UUID NOT NULL REFERENCES products(id) ON DELETE CASCADE,
          billing_period VARCHAR(20),
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          UNIQUE (customer_id, product_id)
        )
      `);

      // Cart columns (plan §5 1.0): saved_services is the cart's storage, so
      // a line can carry the chosen price option and quantity, and remember
      // that a combined quote was requested for it. orders.cart_id groups the
      // per-item order rows of one paid cart (one Stripe session, N rows).
      await client.query(`
        DO $$
        BEGIN
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='saved_services' AND column_name='option_key') THEN
            ALTER TABLE saved_services ADD COLUMN option_key VARCHAR(100);
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='saved_services' AND column_name='quantity') THEN
            ALTER TABLE saved_services ADD COLUMN quantity INTEGER;
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='saved_services' AND column_name='quote_requested_at') THEN
            ALTER TABLE saved_services ADD COLUMN quote_requested_at TIMESTAMP;
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='orders' AND column_name='cart_id') THEN
            ALTER TABLE orders ADD COLUMN cart_id UUID;
          END IF;
        END $$;
      `);
      await client.query(`
        CREATE INDEX IF NOT EXISTS idx_orders_cart ON orders (cart_id) WHERE cart_id IS NOT NULL
      `);

      // BCEL OnePay QR images uploaded in the admin product form. Stored in
      // the row (BYTEA — survives Railway's ephemeral filesystem) and served
      // publicly at /api/public/qr/:id, which becomes the bcel_options
      // qr_url so every existing consumer works unchanged.
      await client.query(`
        CREATE TABLE IF NOT EXISTS product_qr_images (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          product_id UUID NOT NULL REFERENCES products(id) ON DELETE CASCADE,
          label VARCHAR(80),
          mime VARCHAR(50) NOT NULL,
          data BYTEA NOT NULL,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
      `);
      await client.query(`
        CREATE INDEX IF NOT EXISTS idx_product_qr_images_product ON product_qr_images (product_id, created_at)
      `);

      // Files the team shares with a client (reports, designs, final assets).
      // Small files live in the row itself (BYTEA — survives Railway's
      // ephemeral filesystem across deploys); bigger things are linked via
      // external_url. Exactly one of the two is set per row.
      await client.query(`
        CREATE TABLE IF NOT EXISTS deliverables (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          customer_id UUID NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
          order_id UUID,
          title VARCHAR(200) NOT NULL,
          description TEXT,
          external_url TEXT,
          file_name VARCHAR(255),
          file_mime VARCHAR(120),
          file_size INTEGER,
          file_data BYTEA,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
      `);
      await client.query(`
        CREATE INDEX IF NOT EXISTS idx_deliverables_customer ON deliverables (customer_id, created_at DESC)
      `);

      // Deliverable category — adapted from NGO ops "Zone B reports" for WTS clients:
      // report | file | design | other. Portal Workspace surfaces category=report.
      await client.query(`
        DO $$
        BEGIN
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='deliverables' AND column_name='category') THEN
            ALTER TABLE deliverables ADD COLUMN category VARCHAR(40) DEFAULT 'file';
          END IF;
        END $$;
      `);

      // Client action items (HITL / meeting follow-ups — NGO F18 idea, thin for WTS).
      // Staff create; client can mark done. No AI pipeline yet.
      await client.query(`
        CREATE TABLE IF NOT EXISTS client_action_items (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          customer_id UUID NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
          title VARCHAR(280) NOT NULL,
          notes TEXT,
          status VARCHAR(20) NOT NULL DEFAULT 'open',
          due_date DATE,
          created_by UUID REFERENCES users(id),
          completed_at TIMESTAMP,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
      `);
      await client.query(`
        CREATE INDEX IF NOT EXISTS idx_client_action_items_customer
        ON client_action_items (customer_id, status, created_at DESC)
      `);

      // Price Models table
      await client.query(`
        CREATE TABLE IF NOT EXISTS price_models (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          name VARCHAR(255) NOT NULL,
          description TEXT,
          type VARCHAR(50),
          base_price DECIMAL(10,2),
          billing_cycle VARCHAR(50),
          features JSONB,
          limits JSONB,
          status VARCHAR(50) DEFAULT 'active',
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
      `);

      // Add enhanced pricing columns for subscription packages
      await client.query(`
        DO $$
        BEGIN
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='price_models' AND column_name='slug') THEN
            ALTER TABLE price_models ADD COLUMN slug VARCHAR(255);
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='price_models' AND column_name='highlight') THEN
            ALTER TABLE price_models ADD COLUMN highlight BOOLEAN DEFAULT FALSE;
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='price_models' AND column_name='badge_text') THEN
            ALTER TABLE price_models ADD COLUMN badge_text VARCHAR(100);
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='price_models' AND column_name='annual_discount_pct') THEN
            ALTER TABLE price_models ADD COLUMN annual_discount_pct INTEGER DEFAULT 20;
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='price_models' AND column_name='sort_order') THEN
            ALTER TABLE price_models ADD COLUMN sort_order INTEGER DEFAULT 0;
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='price_models' AND column_name='cta_text') THEN
            ALTER TABLE price_models ADD COLUMN cta_text VARCHAR(255) DEFAULT 'Choose Plan';
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='price_models' AND column_name='cta_url') THEN
            ALTER TABLE price_models ADD COLUMN cta_url TEXT;
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='price_models' AND column_name='icon_class') THEN
            ALTER TABLE price_models ADD COLUMN icon_class VARCHAR(100);
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='price_models' AND column_name='upsell_text') THEN
            ALTER TABLE price_models ADD COLUMN upsell_text TEXT;
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='price_models' AND column_name='upsell_target_id') THEN
            ALTER TABLE price_models ADD COLUMN upsell_target_id UUID;
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='price_models' AND column_name='pay_as_you_go_text') THEN
            ALTER TABLE price_models ADD COLUMN pay_as_you_go_text VARCHAR(255);
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='price_models' AND column_name='trial_days') THEN
            ALTER TABLE price_models ADD COLUMN trial_days INTEGER DEFAULT 0;
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='price_models' AND column_name='currency') THEN
            ALTER TABLE price_models ADD COLUMN currency VARCHAR(10) DEFAULT 'USD';
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='price_models' AND column_name='stripe_price_id_monthly') THEN
            ALTER TABLE price_models ADD COLUMN stripe_price_id_monthly VARCHAR(255);
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='price_models' AND column_name='stripe_price_id_yearly') THEN
            ALTER TABLE price_models ADD COLUMN stripe_price_id_yearly VARCHAR(255);
          END IF;
        END $$;
      `);

      // Pricing Features catalog (manages the feature list & categories for comparison)
      await client.query(`
        CREATE TABLE IF NOT EXISTS pricing_features (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          category_name VARCHAR(255) NOT NULL,
          category_icon VARCHAR(100) DEFAULT 'fas fa-cog',
          feature_key VARCHAR(100) NOT NULL UNIQUE,
          feature_name VARCHAR(255) NOT NULL,
          feature_description TEXT,
          sort_order INTEGER DEFAULT 0,
          category_sort_order INTEGER DEFAULT 0,
          status VARCHAR(50) DEFAULT 'active',
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
      `);

      // Microsites table
      await client.query(`
        CREATE TABLE IF NOT EXISTS microsites (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          name VARCHAR(255) NOT NULL,
          slug VARCHAR(255) UNIQUE NOT NULL,
          description TEXT,
          purpose VARCHAR(100) DEFAULT 'landing',
          status VARCHAR(50) DEFAULT 'draft',
          primary_domain VARCHAR(255),
          github_repo VARCHAR(255),
          github_branch VARCHAR(100) DEFAULT 'main',
          deploy_platform VARCHAR(50),
          deploy_url TEXT,
          deploy_webhook TEXT,
          env_vars JSONB DEFAULT '{}',
          seo_title VARCHAR(255),
          seo_description TEXT,
          seo_keywords TEXT[],
          og_title VARCHAR(255),
          og_description TEXT,
          og_image TEXT,
          schema_markup JSONB,
          robots_txt TEXT,
          sitemap_url TEXT,
          analytics_id VARCHAR(100),
          template VARCHAR(100),
          settings JSONB DEFAULT '{}',
          ssl_status VARCHAR(50) DEFAULT 'unknown',
          last_deployed_at TIMESTAMP,
          author_id UUID REFERENCES users(id),
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
      `);

      // Microsite Domains table
      await client.query(`
        CREATE TABLE IF NOT EXISTS microsite_domains (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          microsite_id UUID REFERENCES microsites(id) ON DELETE CASCADE,
          domain VARCHAR(255) NOT NULL,
          type VARCHAR(50) DEFAULT 'primary',
          ssl_status VARCHAR(50) DEFAULT 'pending',
          dns_verified BOOLEAN DEFAULT FALSE,
          expires_at DATE,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
      `);

      // Microsite Deployments table
      await client.query(`
        CREATE TABLE IF NOT EXISTS microsite_deployments (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          microsite_id UUID REFERENCES microsites(id) ON DELETE CASCADE,
          status VARCHAR(50) DEFAULT 'pending',
          trigger VARCHAR(50) DEFAULT 'manual',
          commit_sha VARCHAR(100),
          commit_message TEXT,
          build_log TEXT,
          duration_seconds INTEGER,
          deployed_by UUID REFERENCES users(id),
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
      `);

      // Notifications table
      await client.query(`
        CREATE TABLE IF NOT EXISTS notifications (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          user_id UUID REFERENCES users(id),
          type VARCHAR(50) DEFAULT 'info',
          title VARCHAR(255) NOT NULL,
          message TEXT,
          link TEXT,
          read BOOLEAN DEFAULT FALSE,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
      `);

      // Activity Logs table
      await client.query(`
        CREATE TABLE IF NOT EXISTS activity_logs (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          user_id UUID REFERENCES users(id),
          action VARCHAR(100) NOT NULL,
          entity_type VARCHAR(100),
          entity_id UUID,
          details JSONB,
          ip_address VARCHAR(45),
          user_agent TEXT,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
      `);

      // Form Submissions table (consultation, free-support, affiliate, white-label)
      await client.query(`
        CREATE TABLE IF NOT EXISTS form_submissions (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          form_type VARCHAR(100) NOT NULL,
          name VARCHAR(255) NOT NULL,
          email VARCHAR(255) NOT NULL,
          company VARCHAR(255),
          phone VARCHAR(50),
          message TEXT,
          status VARCHAR(50) DEFAULT 'new',
          metadata JSONB DEFAULT '{}',
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
      `);

      // Form Templates table (dynamic form builder)
      await client.query(`
        CREATE TABLE IF NOT EXISTS form_templates (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          form_type VARCHAR(100) UNIQUE NOT NULL,
          title VARCHAR(255) NOT NULL,
          subtitle TEXT,
          fields JSONB DEFAULT '[]',
          submit_button_text VARCHAR(100) DEFAULT 'Submit',
          success_message TEXT DEFAULT 'Thank you! Your request has been submitted successfully.',
          status VARCHAR(50) DEFAULT 'active',
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
      `);

      // Seed the core front-end forms as editable templates so every modal form
      // on the site is controllable from the admin (Message Board → Forms).
      // Idempotent: ON CONFLICT keeps any edits an admin has already made — this
      // only fills in a form that doesn't exist yet, it never overwrites.
      const BASE_FORM_TEMPLATES = [
        {
          form_type: 'general-inquiry',
          title: 'Send Us a Message',
          subtitle: "Have a question? Send us a message and we'll get back to you shortly.",
          submit: 'Send Message',
          success: "Thank you! Your message has been sent — we'll be in touch soon.",
          fields: [
            { name: 'name', label: 'Your Name', type: 'text', placeholder: 'Your Name', required: true },
            { name: 'email', label: 'Your Email', type: 'email', placeholder: 'Your Email', required: true },
            { name: 'company', label: 'Company', type: 'text', placeholder: 'Company (optional)', required: false },
            { name: 'message', label: 'Message', type: 'textarea', placeholder: 'How can we help?', required: true },
          ],
        },
        {
          form_type: 'consultation',
          title: 'Request a Quote',
          subtitle: "Tell us what you need — we'll tailor a plan and quote.",
          submit: 'Request a Quote',
          success: "Thank you! We've received your request and will reply with a tailored quote.",
          fields: [
            { name: 'name', label: 'Your Name', type: 'text', placeholder: 'Your Name', required: true },
            { name: 'email', label: 'Your Email', type: 'email', placeholder: 'Your Email', required: true },
            { name: 'company', label: 'Company', type: 'text', placeholder: 'Company (optional)', required: false },
            { name: 'phone', label: 'Phone', type: 'tel', placeholder: 'Phone (optional)', required: false },
            { name: 'service', label: 'Service of Interest', type: 'text', placeholder: 'Which service?', required: false },
            { name: 'message', label: 'Details', type: 'textarea', placeholder: 'Tell us about your project...', required: false },
          ],
        },
        {
          form_type: 'affiliate',
          title: 'Apply for Affiliate Program',
          subtitle: "Let's discuss how we can help your business grow. Fill out the form below and we'll get back to you shortly.",
          submit: 'Submit Request',
          success: "Thank you for applying! We'll review your application and get back to you.",
          fields: [
            { name: 'name', label: 'Your Name', type: 'text', placeholder: 'Your Name', required: true },
            { name: 'email', label: 'Your Email', type: 'email', placeholder: 'Your Email', required: true },
            { name: 'company', label: 'Company Name', type: 'text', placeholder: 'Company Name', required: false },
            { name: 'service', label: 'Service of Interest', type: 'select', placeholder: 'Select a Service of Interest', required: true,
              options: ['Digital Marketing Strategy', 'SEO Content Creation', 'Social Media Management', 'Web Development', 'Graphic Design', 'App Development', 'AI Marketing Hub'] },
            { name: 'message', label: 'Message', type: 'textarea', placeholder: 'Tell us about your project...', required: false },
          ],
        },
        {
          form_type: 'contact',
          title: 'Contact Us',
          subtitle: "We'd love to hear from you. Send us a message and we'll respond as soon as we can.",
          submit: 'Send',
          success: "Thank you for reaching out — we'll be in touch shortly.",
          fields: [
            { name: 'name', label: 'Your Name', type: 'text', placeholder: 'Your Name', required: true },
            { name: 'email', label: 'Your Email', type: 'email', placeholder: 'Your Email', required: true },
            { name: 'company', label: 'Company', type: 'text', placeholder: 'Company (optional)', required: false },
            { name: 'phone', label: 'Phone', type: 'tel', placeholder: 'Phone (optional)', required: false },
            { name: 'message', label: 'Message', type: 'textarea', placeholder: 'Your message...', required: true },
          ],
        },
      ];
      for (const t of BASE_FORM_TEMPLATES) {
        await client.query(
          `INSERT INTO form_templates (form_type, title, subtitle, fields, submit_button_text, success_message, status)
           VALUES ($1, $2, $3, $4, $5, $6, 'active')
           ON CONFLICT (form_type) DO NOTHING`,
          [t.form_type, t.title, t.subtitle, JSON.stringify(t.fields), t.submit, t.success]
        );
      }

      // Form buttons table (linked buttons for form templates)
      await client.query(`
        CREATE TABLE IF NOT EXISTS form_buttons (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          form_type VARCHAR(100) NOT NULL REFERENCES form_templates(form_type) ON UPDATE CASCADE ON DELETE CASCADE,
          button_label VARCHAR(255) NOT NULL DEFAULT 'Submit',
          page_url VARCHAR(500),
          style_preset VARCHAR(50) DEFAULT 'primary',
          custom_css TEXT,
          custom_js TEXT,
          rel_nofollow BOOLEAN DEFAULT false,
          rel_noopener BOOLEAN DEFAULT true,
          rel_noreferrer BOOLEAN DEFAULT false,
          target_blank BOOLEAN DEFAULT false,
          sort_order INTEGER DEFAULT 0,
          status VARCHAR(50) DEFAULT 'active',
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
      `);

      // Optional product association for a button (Stage 2 of button targeting):
      // when set, clicking the button opens the form pre-tagged with this
      // product so the lead is attributed to it. Stored as the product slug
      // (stable) plus a denormalized display name for the front end.
      await client.query(`
        DO $$
        BEGIN
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='form_buttons' AND column_name='product_slug') THEN
            ALTER TABLE form_buttons ADD COLUMN product_slug VARCHAR(255);
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='form_buttons' AND column_name='product_name') THEN
            ALTER TABLE form_buttons ADD COLUMN product_name VARCHAR(500);
          END IF;
          -- placement: 'inline' (rendered into a page button slot) or 'sticky'
          -- (rendered as a floating side tab on the right edge of every page).
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='form_buttons' AND column_name='placement') THEN
            ALTER TABLE form_buttons ADD COLUMN placement VARCHAR(20) DEFAULT 'inline';
          END IF;
        END $$;
      `);

      // Image folders table
      await client.query(`
        CREATE TABLE IF NOT EXISTS image_folders (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          name VARCHAR(255) NOT NULL,
          slug VARCHAR(255) NOT NULL,
          parent_id UUID REFERENCES image_folders(id) ON DELETE CASCADE,
          description TEXT,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
      `);

      // Images table
      await client.query(`
        CREATE TABLE IF NOT EXISTS images (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          original_filename VARCHAR(500) NOT NULL,
          filename VARCHAR(500) NOT NULL,
          file_path TEXT NOT NULL,
          file_size INTEGER,
          mime_type VARCHAR(100),
          width INTEGER,
          height INTEGER,
          alt_text TEXT,
          title VARCHAR(500),
          description TEXT,
          category VARCHAR(100) DEFAULT 'general',
          tags TEXT[],
          cdn_url TEXT,
          folder_id UUID REFERENCES image_folders(id) ON DELETE SET NULL,
          status VARCHAR(50) DEFAULT 'active',
          uploaded_by UUID REFERENCES users(id),
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
      `);

      // Guides (E-Guides) table
      await client.query(`
        CREATE TABLE IF NOT EXISTS guides (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          title VARCHAR(500) NOT NULL,
          slug VARCHAR(500) UNIQUE NOT NULL,
          short_description TEXT,
          long_content TEXT,
          category VARCHAR(100),
          icon VARCHAR(100),
          image_url TEXT,
          pdf_url TEXT,
          video_url TEXT,
          status VARCHAR(50) DEFAULT 'draft',
          author_id UUID REFERENCES users(id),
          published_at TIMESTAMP,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
      `);

      // Add folder_id column to images if it doesn't exist (for existing tables)
      await client.query(`
        DO $$
        BEGIN
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='images' AND column_name='folder_id') THEN
            ALTER TABLE images ADD COLUMN folder_id UUID REFERENCES image_folders(id) ON DELETE SET NULL;
          END IF;
        END $$;
      `);

      // Execution telemetry table (written by POST /api/webhooks/telemetry).
      // Previously this table had no schema here, so every ingest failed.
      await client.query(`
        CREATE TABLE IF NOT EXISTS execution_telemetry (
          id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
          automation_id TEXT NOT NULL,
          execution_status VARCHAR(50) DEFAULT 'unknown',
          error_log TEXT,
          anomaly_score NUMERIC,
          latency_ms INTEGER,
          executed_at TIMESTAMP NOT NULL,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
      `);
      await client.query(`
        CREATE INDEX IF NOT EXISTS idx_execution_telemetry_automation_executed
          ON execution_telemetry (automation_id, executed_at DESC)
      `);

      // ------------------------------------------------------------------
      // Localization platform: polymorphic translations + vendor payouts
      // ------------------------------------------------------------------

      // One row per (entity, target language). content_payload maps the
      // entity's translatable columns to translated values; source_hash is
      // the sha256 of the English source at translation time so the AI
      // batch loop can skip unchanged content (diff-only processing).
      // Status machine: pending → translating → requires_review →
      // published | rejected (rejected returns to translating).
      // translator_id NULL + ai_model set = machine translation; a human
      // vendor taking over (manual override) claims translator_id and
      // ai_model is kept as provenance of the draft.
      await client.query(`
        CREATE TABLE IF NOT EXISTS translations (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          entity_type VARCHAR(50) NOT NULL,
          entity_id UUID NOT NULL,
          target_language VARCHAR(8) NOT NULL,
          content_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
          source_hash VARCHAR(64),
          status VARCHAR(30) NOT NULL DEFAULT 'pending',
          translator_id UUID REFERENCES users(id),
          ai_model VARCHAR(100),
          word_count INTEGER,
          review_note TEXT,
          payout_amount DECIMAL(12,4),
          payout_currency VARCHAR(3) DEFAULT 'USD',
          reviewed_by UUID REFERENCES users(id),
          reviewed_at TIMESTAMP,
          published_at TIMESTAMP,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          UNIQUE(entity_type, entity_id, target_language)
        )
      `);

      // Payout rate cards. Resolution picks the most specific active row:
      // (translator, language) > (translator, any) > (any, language) >
      // (any, any). rate_type: per_word (amount = rate × word_count),
      // per_article / fixed (amount = rate per published translation).
      await client.query(`
        CREATE TABLE IF NOT EXISTS payout_rates (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          translator_id UUID REFERENCES users(id) ON DELETE CASCADE,
          target_language VARCHAR(8),
          rate_type VARCHAR(20) NOT NULL DEFAULT 'per_word',
          rate_amount DECIMAL(12,4) NOT NULL DEFAULT 0,
          currency VARCHAR(3) DEFAULT 'USD',
          min_payout DECIMAL(12,2) DEFAULT 0,
          is_active BOOLEAN DEFAULT TRUE,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
      `);

      // Internal vendor ledger. Credits are written by the publish hook
      // (requires_review → published) inside the same transaction as the
      // status change. status: available → requested (bundled into a
      // payout_request) → paid | back to available on cancel.
      await client.query(`
        CREATE TABLE IF NOT EXISTS payout_ledger (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          translator_id UUID NOT NULL REFERENCES users(id),
          translation_id UUID REFERENCES translations(id),
          payout_request_id UUID,
          amount DECIMAL(12,4) NOT NULL,
          currency VARCHAR(3) DEFAULT 'USD',
          type VARCHAR(30) DEFAULT 'translation_credit',
          status VARCHAR(30) DEFAULT 'available',
          description TEXT,
          metadata JSONB DEFAULT '{}'::jsonb,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          paid_at TIMESTAMP
        )
      `);

      // Disbursement requests raised by vendors against their available
      // balance. bank_metadata_snapshot stores the encrypted envelope the
      // vendor had on file at request time (never plaintext) so later
      // profile edits can't redirect an in-flight payout. gateway: wise |
      // stripe_connect | manual.
      await client.query(`
        CREATE TABLE IF NOT EXISTS payout_requests (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          translator_id UUID NOT NULL REFERENCES users(id),
          amount DECIMAL(12,4) NOT NULL,
          currency VARCHAR(3) DEFAULT 'USD',
          status VARCHAR(30) DEFAULT 'requested',
          gateway VARCHAR(50),
          gateway_reference TEXT,
          bank_metadata_snapshot JSONB,
          note TEXT,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          completed_at TIMESTAMP
        )
      `);

      // Static site pages as translatable entities. `segments` maps stable
      // segment keys (sha1 of the normalized English text — computed by
      // scripts/lib/html-l10n.js at the repo root) to the English strings
      // extracted from the page. Stored as JSON (not JSONB) so key order
      // follows page order — the vendor workspace renders fields in
      // reading order. Rows are written by wts-admin/scripts/sync-site-pages.js;
      // translations rows reference them with entity_type = 'page'.
      await client.query(`
        CREATE TABLE IF NOT EXISTS site_pages (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          path VARCHAR(300) UNIQUE NOT NULL,
          title VARCHAR(500),
          segments JSON NOT NULL DEFAULT '{}',
          segment_count INTEGER DEFAULT 0,
          word_count INTEGER DEFAULT 0,
          tier INTEGER DEFAULT 2,
          status VARCHAR(30) DEFAULT 'active',
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
      `);
      await client.query(`
        CREATE INDEX IF NOT EXISTS idx_site_pages_status_tier ON site_pages (status, tier)
      `);

      // ------------------------------------------------------------------
      // Workforce platform: native verification, leads CRM, engagement
      // ------------------------------------------------------------------

      // Human verification layer on translations (the Content Verifier
      // role): a native speaker claims a drafted row, fixes light issues
      // directly, and approves it (status 'verified') before the admin
      // publishes. ai_draft_payload snapshots the draft at claim time so
      // edit compensation can be measured against what the verifier
      // actually changed. Character counts are the pay meter — Lao and
      // Thai have no word breaks, so verification pay is per 1,000
      // characters of target text.
      await client.query(`
        DO $$
        BEGIN
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='translations' AND column_name='verifier_id') THEN
            ALTER TABLE translations ADD COLUMN verifier_id UUID REFERENCES users(id);
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='translations' AND column_name='verified_by') THEN
            ALTER TABLE translations ADD COLUMN verified_by UUID REFERENCES users(id);
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='translations' AND column_name='verified_at') THEN
            ALTER TABLE translations ADD COLUMN verified_at TIMESTAMP;
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='translations' AND column_name='ai_draft_payload') THEN
            ALTER TABLE translations ADD COLUMN ai_draft_payload JSONB;
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='translations' AND column_name='target_char_count') THEN
            ALTER TABLE translations ADD COLUMN target_char_count INTEGER;
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='translations' AND column_name='edited_chars') THEN
            ALTER TABLE translations ADD COLUMN edited_chars INTEGER;
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='translations' AND column_name='edited_segments') THEN
            ALTER TABLE translations ADD COLUMN edited_segments INTEGER;
          END IF;
        END $$;
      `);

      // Per-section verification state for the verify editor: one JSONB
      // map per row, field key → { verified, verified_at, verified_by,
      // edited, chars }. Lets a worker sign off a long item one section
      // at a time (progress persists across reloads/reassignment, each
      // sign-off is stamped for audit) while the final "Mark Verified"
      // validates completeness server-side. Deliberately NOT a new status
      // in the row state machine — that machine gates publishing and
      // payouts, and a partially-verified row still simply
      // requires_review; progress lives here instead.
      await client.query(`
        DO $$
        BEGIN
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='translations' AND column_name='section_status') THEN
            ALTER TABLE translations ADD COLUMN section_status JSONB;
          END IF;
        END $$;
      `);

      // AI draft provenance. English is always the canonical source;
      // ai_source_strategy records HOW the draft was produced ('direct'
      // EN→target, or 'th_pivot' — EN as authority with the entity's
      // verified Thai attached as a style reference for Lao). ai_pivot_ref
      // stores which Thai revision guided the draft ({language,
      // translation_id, source_hash, updated_at, fields}) so review can
      // flag drafts whose reference has since been re-verified.
      await client.query(`
        DO $$
        BEGIN
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='translations' AND column_name='ai_source_strategy') THEN
            ALTER TABLE translations ADD COLUMN ai_source_strategy VARCHAR(30);
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='translations' AND column_name='ai_pivot_ref') THEN
            ALTER TABLE translations ADD COLUMN ai_pivot_ref JSONB;
          END IF;
        END $$;
      `);

      // Team structure: position labels from the role briefs and a
      // manager chain (e.g. Cascade Coordinator managing associates).
      await client.query(`
        DO $$
        BEGIN
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='users' AND column_name='position') THEN
            ALTER TABLE users ADD COLUMN position VARCHAR(60);
          END IF;
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='users' AND column_name='manager_id') THEN
            ALTER TABLE users ADD COLUMN manager_id UUID REFERENCES users(id);
          END IF;
        END $$;
      `);

      // One person, several hats: positions[] lets the same worker be e.g.
      // translator (FR) + content verifier (Lao) + engagement associate at
      // once. Pay already resolves per ACTION (payout_rates by work_type,
      // comp_rates by work_type), so multiple positions means multiple ways
      // to earn with no schema change to the money tables. The legacy
      // single `position` column stays mirrored to positions[1] for old
      // readers. Backfill is a no-op after the first boot.
      await client.query(`
        DO $$
        BEGIN
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='users' AND column_name='positions') THEN
            ALTER TABLE users ADD COLUMN positions TEXT[];
          END IF;
        END $$;
      `);
      await client.query(`
        UPDATE users SET positions = ARRAY[position]
        WHERE position IS NOT NULL AND positions IS NULL
      `);

      // payout_rates grows a work_type axis so translating, verifying and
      // editing pay differently, and a per-1000-character rate type for
      // scripts without word breaks.
      await client.query(`
        DO $$
        BEGIN
          IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='payout_rates' AND column_name='work_type') THEN
            ALTER TABLE payout_rates ADD COLUMN work_type VARCHAR(30) DEFAULT 'translation';
          END IF;
        END $$;
      `);

      // Compensation rates for non-translation work units (from the
      // position briefs, all amounts editable): lead data entry,
      // call-verified directory records, qualified leads (marginal
      // volume tiers), conversion bonuses (percent with a floor, or
      // flat), community responses, cascade shares. tiers example:
      // [{"min":1,"max":20,"rate":20000},{"min":21,"max":50,"rate":28000},{"min":51,"rate":35000}]
      await client.query(`
        CREATE TABLE IF NOT EXISTS comp_rates (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          user_id UUID REFERENCES users(id) ON DELETE CASCADE,
          work_type VARCHAR(40) NOT NULL,
          rate_amount DECIMAL(14,2) DEFAULT 0,
          currency VARCHAR(3) DEFAULT 'LAK',
          tiers JSONB,
          bonus_percent DECIMAL(6,3),
          bonus_floor DECIMAL(14,2),
          is_active BOOLEAN DEFAULT TRUE,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
      `);

      // Leads CRM — the single system of record from the Lead Verifier
      // brief: only entered, de-duplicated, real records count and pay.
      // status: new → entered (clean data entry) → call_verified
      // (directory record confirmed by phone) → qualified (warm,
      // contactable) → converted (closed sale) | junk (pays nothing).
      await client.query(`
        CREATE TABLE IF NOT EXISTS leads (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          source VARCHAR(40) DEFAULT 'manual',
          name VARCHAR(255),
          phone VARCHAR(60),
          email VARCHAR(255),
          company VARCHAR(255),
          category VARCHAR(120),
          interest TEXT,
          status VARCHAR(30) DEFAULT 'new',
          assigned_to UUID REFERENCES users(id),
          entered_by UUID REFERENCES users(id),
          notes TEXT,
          sale_value DECIMAL(14,2),
          form_submission_id UUID,
          entered_at TIMESTAMP,
          call_verified_at TIMESTAMP,
          qualified_at TIMESTAMP,
          converted_at TIMESTAMP,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
      `);

      // Engagement / cascade work log (Tracks B + cascade brief): each
      // row is one community response or one cascade share with proof.
      // Admin approval credits the ledger; rejected rows pay nothing.
      await client.query(`
        CREATE TABLE IF NOT EXISTS engagement_logs (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          user_id UUID NOT NULL REFERENCES users(id),
          track VARCHAR(30) NOT NULL,
          reference_url TEXT,
          group_name VARCHAR(255),
          wave INTEGER,
          note TEXT,
          status VARCHAR(20) DEFAULT 'pending',
          reviewed_by UUID REFERENCES users(id),
          reviewed_at TIMESTAMP,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
      `);

      await client.query(`
        CREATE INDEX IF NOT EXISTS idx_comp_rates_lookup ON comp_rates (work_type, user_id, is_active);
        CREATE INDEX IF NOT EXISTS idx_leads_status ON leads (status, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_leads_assigned ON leads (assigned_to, status);
        CREATE INDEX IF NOT EXISTS idx_leads_phone ON leads (phone);
        CREATE INDEX IF NOT EXISTS idx_engagement_user ON engagement_logs (user_id, status, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_engagement_status ON engagement_logs (status, created_at DESC);
      `);

      // Money-integrity guarantees enforced by the database, not just the
      // application checks:
      //  - one credit per (work unit, work type): concurrent approvals
      //    collapse into a single ledger row (creditWork treats the
      //    unique violation as already-credited)
      //  - one lead per form submission: concurrent imports can't
      //    duplicate
      //  - the phone-dedupe lookup matches its normalized expression so
      //    Postgres can use an index for it
      await client.query(`
        CREATE UNIQUE INDEX IF NOT EXISTS uq_payout_ledger_work_reference
          ON payout_ledger ((metadata->>'reference_id'), (metadata->>'work_type'))
          WHERE metadata->>'reference_id' IS NOT NULL;
        CREATE UNIQUE INDEX IF NOT EXISTS uq_leads_form_submission
          ON leads (form_submission_id) WHERE form_submission_id IS NOT NULL;
        CREATE INDEX IF NOT EXISTS idx_leads_phone_normalized
          ON leads (regexp_replace(COALESCE(phone, ''), '[^0-9]', '', 'g'));
      `);

      await client.query(`
        CREATE INDEX IF NOT EXISTS idx_translations_status ON translations (status);
        CREATE INDEX IF NOT EXISTS idx_translations_translator ON translations (translator_id);
        CREATE INDEX IF NOT EXISTS idx_translations_entity ON translations (entity_type, entity_id);
        CREATE INDEX IF NOT EXISTS idx_translations_lang_status ON translations (target_language, status);
        CREATE INDEX IF NOT EXISTS idx_payout_rates_lookup ON payout_rates (translator_id, target_language, is_active);
        CREATE INDEX IF NOT EXISTS idx_payout_ledger_translator ON payout_ledger (translator_id, status);
        CREATE INDEX IF NOT EXISTS idx_payout_ledger_request ON payout_ledger (payout_request_id);
        CREATE INDEX IF NOT EXISTS idx_payout_requests_translator ON payout_requests (translator_id, status);
      `);

      // Indexes for slug lookups, foreign keys and common sort/filter
      // columns. UNIQUE columns (articles.slug, guides.slug,
      // microsites.slug, users.email) already have implicit indexes.
      await client.query(`
        CREATE INDEX IF NOT EXISTS idx_users_provider ON users (provider, provider_id);
        CREATE INDEX IF NOT EXISTS idx_users_reset_token ON users (reset_token);

        CREATE INDEX IF NOT EXISTS idx_articles_status_published_at ON articles (status, published_at DESC);
        CREATE INDEX IF NOT EXISTS idx_articles_category ON articles (category);
        CREATE INDEX IF NOT EXISTS idx_articles_created_at ON articles (created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_articles_author_id ON articles (author_id);

        CREATE INDEX IF NOT EXISTS idx_guides_status_published_at ON guides (status, published_at DESC);
        CREATE INDEX IF NOT EXISTS idx_guides_category ON guides (category);
        CREATE INDEX IF NOT EXISTS idx_guides_author_id ON guides (author_id);

        CREATE INDEX IF NOT EXISTS idx_glossary_slug ON glossary (slug);
        CREATE INDEX IF NOT EXISTS idx_glossary_letter ON glossary (letter);
        CREATE INDEX IF NOT EXISTS idx_glossary_term ON glossary (term);

        CREATE INDEX IF NOT EXISTS idx_seo_terms_slug ON seo_terms (slug);
        CREATE INDEX IF NOT EXISTS idx_seo_terms_category ON seo_terms (category);
        CREATE INDEX IF NOT EXISTS idx_seo_terms_term ON seo_terms (term);

        CREATE INDEX IF NOT EXISTS idx_ai_tools_status_category ON ai_tools (status, category);
        CREATE INDEX IF NOT EXISTS idx_ai_tools_name ON ai_tools (name);

        CREATE INDEX IF NOT EXISTS idx_products_slug ON products (slug);
        CREATE INDEX IF NOT EXISTS idx_products_status_service_page ON products (status, service_page);
        CREATE INDEX IF NOT EXISTS idx_products_category ON products (category);

        CREATE INDEX IF NOT EXISTS idx_price_models_status_sort ON price_models (status, sort_order);
        CREATE INDEX IF NOT EXISTS idx_price_models_slug ON price_models (slug);
        CREATE INDEX IF NOT EXISTS idx_pricing_features_status_sort ON pricing_features (status, category_sort_order, sort_order);

        CREATE INDEX IF NOT EXISTS idx_sidebar_items_section_visible ON sidebar_items (section, is_visible);
        CREATE INDEX IF NOT EXISTS idx_sidebar_items_parent_id ON sidebar_items (parent_id);

        CREATE INDEX IF NOT EXISTS idx_orders_stripe_session_id ON orders (stripe_session_id);
        CREATE INDEX IF NOT EXISTS idx_orders_product_id ON orders (product_id);

        CREATE INDEX IF NOT EXISTS idx_notifications_user_read ON notifications (user_id, read);
        CREATE INDEX IF NOT EXISTS idx_notifications_user_created ON notifications (user_id, created_at DESC);

        CREATE INDEX IF NOT EXISTS idx_activity_logs_created_at ON activity_logs (created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_activity_logs_user_id ON activity_logs (user_id);

        CREATE INDEX IF NOT EXISTS idx_form_submissions_created_at ON form_submissions (created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_form_submissions_form_type ON form_submissions (form_type);
        CREATE INDEX IF NOT EXISTS idx_form_buttons_form_type_status ON form_buttons (form_type, status);

        CREATE INDEX IF NOT EXISTS idx_microsites_status ON microsites (status);
        CREATE INDEX IF NOT EXISTS idx_microsite_domains_microsite_id ON microsite_domains (microsite_id);
        CREATE INDEX IF NOT EXISTS idx_microsite_deployments_microsite_created ON microsite_deployments (microsite_id, created_at DESC);

        CREATE INDEX IF NOT EXISTS idx_images_file_path ON images (file_path);
        CREATE INDEX IF NOT EXISTS idx_images_folder_id ON images (folder_id);
        CREATE INDEX IF NOT EXISTS idx_images_status_created ON images (status, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_images_category ON images (category);
        CREATE INDEX IF NOT EXISTS idx_image_folders_parent_id ON image_folders (parent_id);
      `);

      // WhatsApp Cloud API inbox/outbox for terminal agent bridge
      await client.query(`
        CREATE TABLE IF NOT EXISTS whatsapp_messages (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          direction VARCHAR(8) NOT NULL CHECK (direction IN ('in', 'out')),
          wa_message_id VARCHAR(128),
          from_phone VARCHAR(32),
          to_phone VARCHAR(32),
          contact_name VARCHAR(255),
          message_type VARCHAR(32) DEFAULT 'text',
          body TEXT,
          raw JSONB,
          status VARCHAR(32) DEFAULT 'received',
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );
        CREATE INDEX IF NOT EXISTS idx_whatsapp_messages_created ON whatsapp_messages (created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_whatsapp_messages_direction ON whatsapp_messages (direction, created_at DESC);
        CREATE UNIQUE INDEX IF NOT EXISTS idx_whatsapp_messages_wa_id
          ON whatsapp_messages (wa_message_id);
      `);

      // FAQ platform (docs/FAQ_BACKEND_MIGRATION_PLAN.md): categories,
      // canonical-English Q&As, and per-page placements. pinned = the
      // server-rendered, JSON-LD-bearing set; unpinned rows form the
      // "Ask another question" pool. Translations ride the generic
      // translations table (entity_type 'faq' / 'faq_category'). The slug
      // is the stable public anchor (#faq-<slug>) — frozen at creation,
      // never re-derived from the question.
      await client.query(`
        CREATE TABLE IF NOT EXISTS faq_categories (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          slug VARCHAR(120) UNIQUE NOT NULL,
          name VARCHAR(255) NOT NULL,
          description TEXT,
          sort_order INTEGER DEFAULT 0,
          status VARCHAR(20) DEFAULT 'active',
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );
        CREATE TABLE IF NOT EXISTS faqs (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          category_id UUID REFERENCES faq_categories(id) ON DELETE SET NULL,
          slug VARCHAR(160) UNIQUE NOT NULL,
          question TEXT NOT NULL,
          answer_html TEXT NOT NULL,
          status VARCHAR(20) DEFAULT 'draft',
          sort_order INTEGER DEFAULT 0,
          created_by UUID REFERENCES users(id),
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );
        CREATE INDEX IF NOT EXISTS idx_faqs_status_category ON faqs (status, category_id);
        CREATE TABLE IF NOT EXISTS faq_placements (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          page_path VARCHAR(300) NOT NULL,
          faq_id UUID NOT NULL REFERENCES faqs(id) ON DELETE CASCADE,
          pinned BOOLEAN DEFAULT FALSE,
          sort_order INTEGER DEFAULT 0,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          UNIQUE (page_path, faq_id)
        );
        CREATE INDEX IF NOT EXISTS idx_faq_placements_page ON faq_placements (page_path);
      `);

      // Automation API keys (src/routes/automation-api.js): one row per
      // integration/partner. Only a salted PBKDF2 digest of the key is
      // stored — the plaintext is shown once at creation and never again;
      // key_prefix narrows the lookup to candidate rows. scopes entries:
      // '*', '*:read', '<entity>', '<entity>:read'.
      await client.query(`
        CREATE TABLE IF NOT EXISTS api_keys (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          name VARCHAR(255) NOT NULL,
          key_hash VARCHAR(255) NOT NULL,
          key_salt VARCHAR(64) NOT NULL,
          key_prefix VARCHAR(16) NOT NULL,
          scopes TEXT[] NOT NULL DEFAULT '{}',
          status VARCHAR(20) DEFAULT 'active',
          expires_at TIMESTAMP,
          last_used_at TIMESTAMP,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );
        CREATE INDEX IF NOT EXISTS idx_api_keys_prefix ON api_keys (key_prefix);
      `);

      await client.query('COMMIT');
      console.log('Database tables initialized successfully');

      // Admin bootstrap: promote any existing users whose email is listed in
      // ADMIN_EMAILS (comma-separated) to the admin role. Idempotent and safe
      // to run on every boot — it only touches accounts that already exist and
      // aren't admin yet. Failures are logged but never block startup, so a bad
      // value can't turn into a deploy-failing crash loop.
      if (process.env.ADMIN_EMAILS) {
        try {
          const emails = process.env.ADMIN_EMAILS
            .split(',')
            .map((e) => e.trim().toLowerCase())
            .filter(Boolean);
          if (emails.length) {
            const promoted = await client.query(
              `UPDATE users SET role = 'admin', updated_at = CURRENT_TIMESTAMP
               WHERE lower(email) = ANY($1::text[])
                 AND (role IS NULL OR role NOT IN ('admin', 'superadmin'))
               RETURNING email`,
              [emails]
            );
            if (promoted.rows.length) {
              console.log('Admin bootstrap promoted:', promoted.rows.map((r) => r.email).join(', '));
            }
          }
        } catch (e) {
          console.warn('Admin bootstrap (ADMIN_EMAILS) failed:', e.message);
        }
      }

      // Auto-link repairs: reconcile glossary slugs with the static pages and
      // clean nested/dead auto-links out of stored content. Idempotent (zero
      // writes once clean) and never allowed to block startup.
      try {
        const hygiene = await require('./link-hygiene-migration').run(client);
        if (hygiene.slugsRenamed || hygiene.rowsCleaned) {
          console.log(`Link hygiene: ${hygiene.slugsRenamed} glossary slugs renamed, ${hygiene.rowsCleaned} rows cleaned`);
        }
      } catch (e) {
        console.warn('Link hygiene migration failed:', e.message);
      }

      // Rewrite leftover .website public URLs to the live .com domain.
      // Idempotent: Instagram handles that contain ".website" are left alone
      // because rewriteSiteUrl only changes the site hostname.
      try {
        const { rewriteSiteUrl, rewriteGlossaryAsset, rewriteGlossaryArticleLink } = require('../src/lib/canonical-site-url');
        const menuRows = await client.query(`SELECT id, url FROM menu_items WHERE url ILIKE '%wordsthatsells.website%'`);
        for (const row of menuRows.rows) {
          const next = rewriteSiteUrl(row.url);
          if (next && next !== row.url) {
            await client.query(`UPDATE menu_items SET url = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2`, [next, row.id]);
          }
        }
        const articleRows = await client.query(
          `SELECT id, published_url, canonical_url FROM articles
           WHERE published_url ILIKE '%wordsthatsells.website%' OR canonical_url ILIKE '%wordsthatsells.website%'`
        );
        for (const row of articleRows.rows) {
          await client.query(
            `UPDATE articles SET published_url = $1, canonical_url = $2, updated_at = CURRENT_TIMESTAMP WHERE id = $3`,
            [rewriteSiteUrl(row.published_url), rewriteSiteUrl(row.canonical_url), row.id]
          );
        }
        const glossaryRows = await client.query(
          `SELECT id, slug, article_link, featured_image, video_url FROM glossary
           WHERE COALESCE(article_link, '') <> ''
              OR COALESCE(featured_image, '') <> ''
              OR COALESCE(video_url, '') <> ''`
        );
        for (const row of glossaryRows.rows) {
          const articleLink = rewriteGlossaryArticleLink(row.article_link, row.slug);
          const image = rewriteGlossaryAsset(row.featured_image) || '';
          const video = rewriteGlossaryAsset(row.video_url) || '';
          if (articleLink !== (row.article_link || '') || image !== (row.featured_image || '') || video !== (row.video_url || '')) {
            await client.query(
              `UPDATE glossary SET article_link = $1, featured_image = $2, video_url = $3, updated_at = CURRENT_TIMESTAMP WHERE id = $4`,
              [articleLink || null, image || null, video || null, row.id]
            );
          }
        }
        const seedTerms = require('./glossary_seed_data.json');
        const seedByTerm = new Map(seedTerms.map((term) => [term.term, term]));
        const contentRows = await client.query(
          `SELECT id, term, bullets, example, video_url, featured_image, categories FROM glossary`
        );
        for (const row of contentRows.rows) {
          const seed = seedByTerm.get(row.term);
          if (!seed) continue;
          const bulletsEmpty = !Array.isArray(row.bullets) || row.bullets.length === 0;
          const exampleEmpty = !row.example;
          const videoEmpty = !row.video_url;
          const categoriesEmpty = !Array.isArray(row.categories) || row.categories.length === 0;
          const image = rewriteGlossaryAsset(row.featured_image || seed.featured_image) || seed.featured_image || '';
          if (!bulletsEmpty && !exampleEmpty && !videoEmpty && !categoriesEmpty && image === (row.featured_image || '')) continue;
          await client.query(
            `UPDATE glossary SET
               bullets = CASE WHEN $1 THEN $2::jsonb ELSE bullets END,
               example = CASE WHEN $3 THEN $4 ELSE example END,
               video_url = CASE WHEN $5 THEN $6 ELSE video_url END,
               featured_image = $7,
               categories = CASE WHEN $8 THEN $9::text[] ELSE categories END,
               updated_at = CURRENT_TIMESTAMP
             WHERE id = $10`,
            [
              bulletsEmpty,
              JSON.stringify(seed.bullets || []),
              exampleEmpty,
              seed.example || '',
              videoEmpty,
              rewriteGlossaryAsset(seed.video_url || '') || seed.video_url || '',
              image || null,
              categoriesEmpty,
              seed.categories || [],
              row.id,
            ]
          );
        }
        const seoRows = await client.query(
          `SELECT id, slug, article_link, glossary_link, featured_image, video_url FROM seo_terms`
        );
        for (const row of seoRows.rows) {
          const articleLink = rewriteGlossaryArticleLink(row.article_link, row.slug);
          const glossaryLink = rewriteGlossaryAsset(row.glossary_link) || '';
          const image = rewriteGlossaryAsset(row.featured_image) || '';
          const video = rewriteGlossaryAsset(row.video_url) || '';
          if (
            articleLink !== (row.article_link || '')
            || glossaryLink !== (row.glossary_link || '')
            || image !== (row.featured_image || '')
            || video !== (row.video_url || '')
          ) {
            await client.query(
              `UPDATE seo_terms SET article_link = $1, glossary_link = $2, featured_image = $3, video_url = $4, updated_at = CURRENT_TIMESTAMP WHERE id = $5`,
              [articleLink || null, glossaryLink || null, image || null, video || null, row.id]
            );
          }
        }
        const settingRows = await client.query(`SELECT key, value FROM site_settings WHERE value ILIKE '%wordsthatsells.website%'`);
        for (const row of settingRows.rows) {
          const next = rewriteSiteUrl(row.value);
          if (next && next !== row.value) {
            await client.query(`UPDATE site_settings SET value = $1, updated_at = CURRENT_TIMESTAMP WHERE key = $2`, [next, row.key]);
          }
        }
      } catch (e) {
        console.warn('Canonical .com URL rewrite failed:', e.message);
      }
    } catch (error) {
      await client.query('ROLLBACK');
      console.error('Database initialization error:', error);
      throw error;
    } finally {
      client.release();
    }
  },

  // Close pool
  close: async () => {
    await pool.end();
  }
};

module.exports = db;
