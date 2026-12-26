#!/usr/bin/env node
/**
 * Remove unverified ratings from English AI tool pages and add source notes.
 * Does not regenerate pages from seed copy.
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const DIR = path.join(ROOT, 'en/resources/ai-tools');
const GENERIC = /(?:capabilities for teams|Web access for collaboration|Fits marketing|Integrates into modern SaaS|Actively maintained product|Regular product updates from the vendor|Widely recognized in the AI ecosystem|Strong product momentum|Useful for SEA digital marketing|Recognized among top tools|Useful for digital marketing and ops|Scales from individual to team|Pricing can (?:increase|grow)|May need onboarding|Advanced features may need onboarding|Outputs still need human|AI outputs still need human review|Core .+ capabilities for teams and freelancers)/i;

const CHECKED = {
  chatgpt: {
    model: 'Freemium',
    detail: 'Free plan $0/month. Paid Go plan $8/month.',
    url: 'https://chatgpt.com/pricing'
  },
  claude: {
    model: 'Freemium',
    detail: 'Free plan $0. Pro $20/month, or $17/month billed annually.',
    url: 'https://claude.com/pricing'
  },
  gemini: {
    model: 'Freemium',
    detail: 'Free plan $0. Google AI Plus $4.99/month US list price.',
    url: 'https://gemini.google/subscriptions/'
  },
  'microsoft-copilot': {
    model: 'Freemium',
    detail: 'Free Copilot chat is available. Microsoft 365 Personal regular price $9.99/month includes higher Copilot usage.',
    url: 'https://www.microsoft.com/en-us/microsoft-copilot/for-individuals'
  },
  perplexity: {
    model: 'Freemium',
    detail: 'Free plan available. Pro $17/month billed annually.',
    url: 'https://www.perplexity.ai/pro'
  },
  grok: {
    model: 'Freemium',
    detail: 'Free plan $0/month. Plus $8/month.',
    url: 'https://grok.com/pricing'
  },
  zapier: {
    model: 'Freemium',
    detail: 'Free plan $0/month. Professional from $19.99/month billed annually.',
    url: 'https://zapier.com/pricing'
  },
  make: {
    model: 'Freemium',
    detail: 'Free plan $0/month. Core listed from $12/month.',
    url: 'https://www.make.com/en/pricing'
  },
  n8n: {
    model: 'Freemium',
    detail: 'Community self-hosted edition is available. Cloud Starter $20/month billed annually.',
    url: 'https://n8n.io/pricing/'
  }
};

function stripAggregateRating(html) {
  return html.replace(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/, (full, json) => {
    try {
      const data = JSON.parse(json);
      if (data && data.aggregateRating) delete data.aggregateRating;
      return `<script type="application/ld+json">${JSON.stringify(data)}</script>`;
    } catch {
      return full.replace(/,"aggregateRating":\{[^}]*\}/, '');
    }
  });
}

function dropGenericSection(html, heading) {
  const re = new RegExp(`\\s*<section>\\s*<h2>${heading}<\\/h2>[\\s\\S]*?<\\/section>`, 'i');
  const match = html.match(re);
  if (!match) return html;
  if (GENERIC.test(match[0])) return html.replace(re, '');
  return html;
}

function dropGenericCols(html) {
  const re = /\s*<section class="cols">[\s\S]*?<\/section>/i;
  const match = html.match(re);
  if (match && GENERIC.test(match[0])) return html.replace(re, '');
  return html;
}

function reviewBlock(slug) {
  const checked = CHECKED[slug];
  const source = checked
    ? `Source: <a href="${checked.url}" target="_blank" rel="noopener noreferrer">official pricing page</a>. Checked 26 December 2026.`
    : 'Source: vendor listing. This page has not been rechecked against the official pricing page in the 26 December 2026 directory pass.';
  return `
    <section>
      <h2>Review and sources</h2>
      <div class="card">
        <p>Curated and reviewed by <a href="/en/company/laurent-laboise/">Laurent Laboise</a>, founder of WordsThatSells. This listing is based on the vendor website and public documentation. It is not a hands-on lab test and it does not use a star rating.</p>
        <p>${source} Outbound links are not affiliate links.</p>
      </div>
    </section>
`;
}

function patchFile(file, slug) {
  let html = fs.readFileSync(file, 'utf8');
  if (/Moved permanently/.test(html)) return false;
  html = stripAggregateRating(html);
  html = html.replace(/\s*<span class="badge neutral"><i class="fas fa-star"[^>]*>[\s\S]*?<\/span>/g, '');
  html = dropGenericSection(html, 'Key features');
  html = dropGenericCols(html);

  const checked = CHECKED[slug];
  if (checked) {
    html = html.replace(
      /<section>\s*<h2>Pricing<\/h2>\s*<div class="card">[\s\S]*?<\/div>\s*<\/section>/,
      `<section>
      <h2>Pricing</h2>
      <div class="card">
        <p><strong>Listed model:</strong> ${checked.model}. ${checked.detail}</p>
        <p>Checked on 26 December 2026 against <a href="${checked.url}" target="_blank" rel="noopener noreferrer">${checked.url}</a>. Confirm the live page before buying; taxes and region can change the amount.</p>
      </div>
    </section>`
    );
  }

  if (!html.includes('Review and sources')) {
    html = html.replace(/(\s*<section>\s*<h2>Related )/, `${reviewBlock(slug)}$1`);
  }

  fs.writeFileSync(file, html);
  return true;
}

let patched = 0;
for (const ent of fs.readdirSync(DIR, { withFileTypes: true })) {
  if (!ent.isDirectory()) continue;
  const file = path.join(DIR, ent.name, 'index.html');
  if (!fs.existsSync(file)) continue;
  if (patchFile(file, ent.name)) patched += 1;
}
console.log(`[patch-ai-tool-trust] patched ${patched} English tool pages`);
