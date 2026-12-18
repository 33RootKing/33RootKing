#!/usr/bin/env node
/**
 * Regenerates the profile banner, link cards, repository cards and the
 * matching README blocks from live GitHub data.
 *
 * Runs locally with `node scripts/generate-profile.mjs` and in GitHub Actions
 * through `.github/workflows/update-profile.yml`.
 */

import { mkdir, readFile, readdir, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const API = (process.env.GITHUB_API_URL || 'https://api.github.com').replace(/\/+$/, '');
const USERNAME = process.env.PROFILE_USER || '33RootKing';
const TOKEN = process.env.GITHUB_TOKEN || '';
const MAX_WORK_REPOS = 6;

const TELEGRAM_USER = { handle: '@love4xmr', username: 'love4xmr' };
const TELEGRAM_CHANNEL = { handle: '@niggaroot', username: 'niggaroot' };

// Descriptions shown on the selected-work cards. Repos without an override
// use their public GitHub description.
const DESCRIPTION_OVERRIDES = {
  'exodus-wallet-injection': 'Windows / Electron reverse engineering and automation proof of concept',
};

const LANGUAGE_COLORS = {
  Go: '#00add8',
  JavaScript: '#f7df1e',
  TypeScript: '#3178c6',
  Python: '#3776ab',
  Bash: '#4eaa25',
  Shell: '#89e051',
  Rust: '#dea584',
  C: '#555555',
  'C++': '#f34b7d',
  'C#': '#178600',
  HTML: '#e34c26',
  CSS: '#563d7c',
  Batchfile: '#c1f12e',
};

const FONT = `'Segoe UI', -apple-system, BlinkMacSystemFont, 'Helvetica Neue', Arial, sans-serif`;

const NARROW = new Set(['i', 'l', 'I', 'j', 't', 'f', 'r', '.', ',', ':', ';', '!', '|', "'", '-']);
const WIDE = new Set(['m', 'w', 'M', 'W']);

function esc(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function estimateWidth(text, fontSize, bold = false) {
  let em = 0;
  for (const ch of String(text)) {
    if (ch === ' ') em += 0.28;
    else if (NARROW.has(ch)) em += 0.34;
    else if (WIDE.has(ch)) em += 0.82;
    else if (/[0-9]/.test(ch)) em += 0.58;
    else if (/[A-Z]/.test(ch)) em += 0.66;
    else em += 0.55;
  }
  return em * fontSize * (bold ? 1 : 0.98);
}

function wrapText(text, maxChars, maxLines = 2) {
  const words = String(text).replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  const lines = [];
  let current = '';
  for (const word of words) {
    if (!current) current = word;
    else if (`${current} ${word}`.length <= maxChars) current += ` ${word}`;
    else {
      lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);
  if (!lines.length) return [''];
  if (lines.length <= maxLines) return lines;
  const clipped = lines.slice(0, maxLines);
  let last = clipped[maxLines - 1];
  if (last.length >= maxChars) last = last.slice(0, maxChars - 1).trimEnd();
  clipped[maxLines - 1] = `${last}…`;
  return clipped;
}

function fitText(text, maxWidth, startSize, minSize, bold = true) {
  let size = startSize;
  while (size > minSize && estimateWidth(text, size, bold) > maxWidth) size -= 1;
  let out = String(text);
  if (estimateWidth(out, size, bold) > maxWidth) {
    while (out.length > 1 && estimateWidth(`${out}…`, size, bold) > maxWidth) out = out.slice(0, -1);
    out = `${out.trimEnd()}…`;
  }
  return { text: out, size };
}

async function api(path) {
  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': `${USERNAME}-profile-updater`,
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (TOKEN) headers.Authorization = `Bearer ${TOKEN}`;
  const response = await fetch(`${API}${path}`, { headers });
  if (!response.ok) {
    const body = await response.text();
    throw new Error(`GitHub API ${path} failed (${response.status}): ${body.slice(0, 300)}`);
  }
  return response.json();
}

async function fetchAllRepos(username) {
  const repos = [];
  for (let page = 1; page <= 10; page += 1) {
    const batch = await api(`/users/${encodeURIComponent(username)}/repos?per_page=100&page=${page}&sort=updated`);
    repos.push(...batch);
    if (batch.length < 100) break;
  }
  return repos;
}

async function fetchAvatar(user) {
  const url = new URL(user.avatar_url);
  url.searchParams.set('s', '460');
  try {
    const response = await fetch(url, { headers: { 'User-Agent': `${USERNAME}-profile-updater` } });
    if (!response.ok) throw new Error(`avatar request failed (${response.status})`);
    const mime = (response.headers.get('content-type') || 'image/jpeg').split(';')[0].trim();
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length < 500) throw new Error('avatar response was too small');
    return { mime, base64: buffer.toString('base64') };
  } catch (error) {
    const existing = await readFile(join(ROOT, 'assets/banner.svg'), 'utf8').catch(() => '');
    const match = existing.match(/href="data:(image\/[a-zA-Z0-9.+-]+);base64,([^"]+)"/);
    if (match) {
      console.warn(`Avatar fetch failed (${error.message}); keeping the previous avatar.`);
      return { mime: match[1], base64: match[2] };
    }
    throw error;
  }
}

async function fetchViews(username) {
  const url = `https://komarev.com/ghpvc/?username=${encodeURIComponent(username)}&label=views&color=111111&style=flat-square`;
  try {
    const response = await fetch(url, { headers: { 'User-Agent': `${USERNAME}-profile-updater` } });
    if (!response.ok) throw new Error(`views request failed (${response.status})`);
    const svg = await response.text();
    const texts = [...svg.matchAll(/<text[^>]*>([^<]+)<\/text>/g)].map((match) => match[1].trim());
    const values = texts.filter((text) => text && text.toLowerCase() !== 'views');
    const count = values[values.length - 1];
    if (!count || !/^[0-9][0-9,.]*[kKmM]?$/.test(count)) throw new Error(`unexpected views value ${JSON.stringify(count)}`);
    return count;
  } catch (error) {
    const existing = await readFile(join(ROOT, 'assets/banner.svg'), 'utf8').catch(() => '');
    const match = existing.match(/<!-- views:([^ ]+) -->/);
    if (match) {
      console.warn(`Views fetch failed (${error.message}); keeping the previous count (${match[1]}).`);
      return match[1];
    }
    console.warn(`Views fetch failed (${error.message}); using 0.`);
    return '0';
  }
}

const STACK = ['Go', 'JavaScript', 'TypeScript', 'Python', 'Bash', 'Bun', 'Git', 'GitHub Actions', 'Windows', 'Linux'];

function renderBanner(displayName, avatar, views = '0') {
  const width = 896;
  const height = 224;
  const name = String(displayName).trim() || USERNAME;
  const nameText = fitText(name, 500, 60, 34, true);
  const cx = 95;
  const cy = 82;
  const imageX = cx - 48;
  const imageY = cy - 48;
  const textX = 168;
  const nameBaseline = Number((cy + nameText.size * 0.35).toFixed(1));
  const viewsText = String(views || '0');
  const pillW = Math.max(132, Math.round(84 + Math.max(estimateWidth('VIEWS', 11.5, true) + 5, estimateWidth(viewsText, 30, true))));
  const pillX = width - 40 - pillW;
  const round = (n) => Number(n.toFixed(1));

  const chipH = 30;
  const chipY = 170;
  const chipGap = 8;
  const chips = STACK.map((label) => ({ label, width: Math.round(estimateWidth(label, 12.5, true) + 28) }));
  const chipsWidth = chips.reduce((sum, chip) => sum + chip.width, 0) + chipGap * (chips.length - 1);
  let chipX = (width - chipsWidth) / 2;
  const stackSvg = chips
    .map((chip) => {
      const x = chipX;
      chipX += chip.width + chipGap;
      return `<rect x="${round(x)}" y="${chipY}" width="${chip.width}" height="${chipH}" rx="15" fill="#09090b" stroke="#27272a"/><text x="${round(x + chip.width / 2)}" y="${chipY + 19.5}" text-anchor="middle" fill="#d4d4d8" font-family="${FONT}" font-size="12.5" font-weight="600">${esc(chip.label)}</text>`;
    })
    .join('\n    ');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-labelledby="bannerTitle bannerDesc">
  <title id="bannerTitle">${esc(name)}</title>
  <desc id="bannerDesc">${esc(name)} profile banner with avatar, stack and ${esc(viewsText)} views</desc>
  <!-- views:${esc(viewsText)} -->
  <defs>
    <clipPath id="frame"><rect width="${width}" height="${height}" rx="20"/></clipPath>
    <clipPath id="avatarClip"><circle cx="${cx}" cy="${cy}" r="48"/></clipPath>
    <radialGradient id="halo" cx="50%" cy="50%" r="50%">
      <stop offset="0" stop-color="#27272a" stop-opacity="0.55"/>
      <stop offset="1" stop-color="#000000" stop-opacity="0"/>
    </radialGradient>
    <style>
      .identity { animation: rise .9s cubic-bezier(.2,.7,.2,1) both; }
      .name { animation: rise .9s cubic-bezier(.2,.7,.2,1) .12s both; }
      .views { animation: rise .9s cubic-bezier(.2,.7,.2,1) .2s both; }
      .stack { animation: rise .9s cubic-bezier(.2,.7,.2,1) .28s both; }
      @keyframes rise {
        from { opacity: 0; transform: translateY(9px); }
        to { opacity: 1; transform: translateY(0); }
      }
      @media (prefers-reduced-motion: reduce) {
        .identity, .name, .views, .stack { animation: none; }
      }
    </style>
  </defs>
  <g clip-path="url(#frame)">
    <rect width="${width}" height="${height}" fill="#000000"/>
    <circle cx="${cx}" cy="${cy}" r="170" fill="url(#halo)"/>
    <path fill="#08080a">
      <animate attributeName="d" dur="18s" repeatCount="indefinite" calcMode="spline" keyTimes="0;0.333;0.667;1" keySplines=".2 0 .2 1;.2 0 .2 1;.2 0 .2 1"
        values="M0 176 Q224 208 448 184 T896 182 L896 224 L0 224 Z;M0 186 Q224 158 448 178 T896 196 L896 224 L0 224 Z;M0 192 Q224 210 448 188 T896 172 L896 224 L0 224 Z;M0 176 Q224 208 448 184 T896 182 L896 224 L0 224 Z"/>
    </path>
    <path fill="#0f0f12" opacity=".9">
      <animate attributeName="d" dur="18s" begin="-9s" repeatCount="indefinite" calcMode="spline" keyTimes="0;0.333;0.667;1" keySplines=".2 0 .2 1;.2 0 .2 1;.2 0 .2 1"
        values="M0 190 Q224 168 448 194 T896 188 L896 224 L0 224 Z;M0 198 Q224 216 448 180 T896 200 L896 224 L0 224 Z;M0 180 Q224 200 448 198 T896 174 L896 224 L0 224 Z;M0 190 Q224 168 448 194 T896 188 L896 224 L0 224 Z"/>
    </path>
  </g>
  <rect x="0.5" y="0.5" width="895" height="223" rx="19.5" fill="none" stroke="#1f1f23"/>
  <g class="identity">
    <circle cx="${cx}" cy="${cy}" r="55" fill="none" stroke="#16161a" stroke-width="1"/>
    <circle cx="${cx}" cy="${cy}" r="50" fill="#09090b" stroke="#27272a" stroke-width="1.5"/>
    <image x="${imageX}" y="${imageY}" width="96" height="96" href="data:${avatar.mime};base64,${avatar.base64}" preserveAspectRatio="xMidYMid slice" clip-path="url(#avatarClip)"/>
  </g>
  <text class="name" x="${textX}" y="${nameBaseline}" fill="#ffffff" font-family="${FONT}" font-size="${nameText.size}" font-weight="700" letter-spacing="-1.6">${esc(nameText.text)}</text>
  <g class="views">
    <rect x="${pillX}" y="50" width="${pillW}" height="64" rx="32" fill="#09090b" stroke="#27272a"/>
    <g transform="translate(${pillX + 18}, 68) scale(1.17)" fill="none" stroke="#a1a1aa" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
      <path d="M2 12s3.5-6.3 10-6.3S22 12 22 12s-3.5 6.3-10 6.3S2 12 2 12z"/>
      <circle cx="12" cy="12" r="2.8"/>
    </g>
    <text x="${pillX + 56}" y="74" fill="#a1a1aa" font-family="${FONT}" font-size="11.5" font-weight="600" letter-spacing="1.2">VIEWS</text>
    <text x="${pillX + 56}" y="101" fill="#ffffff" font-family="${FONT}" font-size="30" font-weight="700">${esc(viewsText)}</text>
  </g>
  <g class="stack">
    ${stackSvg}
  </g>
</svg>`;
}

const ICONS = {
  github: `<g transform="translate(23,21)" fill="#ffffff"><path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12"/></g>`,
  telegram: `<g transform="translate(23,21)" fill="#ffffff"><path d="M11.944 0A12 12 0 000 12a12 12 0 0012 12 12 12 0 0012-12A12 12 0 0012 0a12 12 0 00-.056 0zm4.962 7.224c.1-.002.321.023.465.14a.506.506 0 01.171.325c.016.093.036.306.02.472-.18 1.898-.962 6.502-1.36 8.627-.168.9-.499 1.201-.82 1.23-.696.065-1.225-.46-1.9-.902-1.056-.693-1.653-1.124-2.678-1.8-1.185-.78-.417-1.21.258-1.91.177-.184 3.247-2.977 3.307-3.23.007-.032.014-.15-.056-.212s-.174-.041-.249-.024c-.106.024-1.793 1.14-5.061 3.345-.48.33-.913.49-1.302.48-.428-.008-1.252-.241-1.865-.44-.752-.245-1.349-.374-1.297-.789.027-.216.325-.437.893-.663 3.498-1.524 5.83-2.529 6.998-3.014 3.332-1.386 4.025-1.627 4.476-1.635z"/></g>`,
  channel: `<g transform="translate(23,21)" fill="none" stroke="#ffffff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 11l18-5v12L3 14v-3z"/><path d="M11.6 16.8a3 3 0 11-5.8-1.6"/></g>`,
};

function renderLinkCard({ icon, label, handle }) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="280" height="66" viewBox="0 0 280 66" role="img" aria-label="${esc(`${label} ${handle}`)}">
  <rect x="0.5" y="0.5" width="279" height="65" rx="16" fill="#000000" stroke="#1f1f23"/>
  <circle cx="35" cy="33" r="19" fill="#09090b" stroke="#27272a"/>
  ${ICONS[icon]}
  <text x="66" y="27" fill="#a1a1aa" font-family="${FONT}" font-size="10.5" font-weight="600" letter-spacing="1">${esc(label.toUpperCase())}</text>
  <text x="66" y="48" fill="#ffffff" font-family="${FONT}" font-size="17" font-weight="600">${esc(handle)}</text>
</svg>`;
}

const EXODUS_ICON_REPOS = new Set(['exodus-wallet-injection']);

const EXODUS_DEFS = `<linearGradient id="exodusGrad" x1="256.9" y1="320.6" x2="171.3" y2="-32.9" gradientUnits="userSpaceOnUse">
      <stop stop-color="#0B46F9"/>
      <stop offset="1" stop-color="#BBFBE0"/>
    </linearGradient>`;

const EXODUS_PATHS = `<path d="M298.203 83.7645L170.449 0V46.8332L252.405 100.089L242.763 130.598H170.449V169.402H242.763L252.405 199.911L170.449 253.167V300L298.203 216.503L277.313 150.134L298.203 83.7645Z" fill="url(#exodusGrad)"/><path d="M59.3007 169.402H131.346V130.598H59.0329L49.6589 100.089L131.346 46.8332V0L3.59253 83.7645L24.4831 150.134L3.59253 216.503L131.614 300V253.167L49.6589 199.911L59.3007 169.402Z" fill="url(#exodusGrad)"/>`;

function renderRepoIcon(repo, variant) {
  if (EXODUS_ICON_REPOS.has(repo.name.toLowerCase())) {
    if (variant === 'feature') return `<g transform="translate(46 64) scale(.16)">${EXODUS_PATHS}</g>`;
    return `<g transform="translate(36 42) scale(.1133)">${EXODUS_PATHS}</g>`;
  }
  if (variant === 'feature') {
    return `<rect x="52" y="74" width="36" height="28" rx="6" fill="none" stroke="#ffffff" stroke-width="2.2"/>
  <path d="M60 83l5 5-5 5" fill="none" stroke="#ffffff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M70 93h8" fill="none" stroke="#a1a1aa" stroke-width="2.2" stroke-linecap="round"/>`;
  }
  return `<g transform="translate(9.6 4.44) scale(.62)">
    <rect x="52" y="74" width="36" height="28" rx="6" fill="none" stroke="#ffffff" stroke-width="2.6"/>
    <path d="M60 83l5 5-5 5" fill="none" stroke="#ffffff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="M70 93h8" fill="none" stroke="#a1a1aa" stroke-width="2.6" stroke-linecap="round"/>
  </g>`;
}

function repoMeta(repo) {
  const key = repo.name.toLowerCase();
  const rawDescription = DESCRIPTION_OVERRIDES[key] ?? repo.description ?? 'No description provided';
  const description = String(rawDescription).replace(/\s+/g, ' ').trim() || 'No description provided';
  const archived = Boolean(repo.archived);
  const status = archived ? 'archived' : 'in development';
  const stars = Number(repo.stargazers_count || 0);
  const starsText = `${stars} star${stars === 1 ? '' : 's'}`;
  const language = repo.language || '';
  const color = LANGUAGE_COLORS[language] || '#a1a1aa';
  return { description, archived, status, stars, starsText, language, color };
}

function renderFeatureCard(repo) {
  const meta = repoMeta(repo);
  const hasExodusIcon = EXODUS_ICON_REPOS.has(repo.name.toLowerCase());
  const title = fitText(repo.name, 640, 27, 18, true);
  const descLines = wrapText(meta.description, 76, 2);
  const descY = descLines.length === 1 ? [98] : [85, 103];
  const pillW = Math.round(estimateWidth(meta.status, 12.5, true) + 54);
  const starCx = 132 + pillW + 23;
  const starTextX = starCx + 17;
  const langDotX = Math.round(starTextX + estimateWidth(meta.starsText, 13, true) + 25);
  const dot = meta.archived
    ? `<circle cx="147" cy="136" r="3" fill="#71717a"/>`
    : `<circle class="dot" cx="147" cy="136" r="3" fill="#ffffff"/>`;
  const lang = meta.language
    ? `<circle cx="${langDotX}" cy="136" r="4" fill="${meta.color}"/>\n  <text x="${langDotX + 12}" y="140.5" fill="#a1a1aa" font-family="${FONT}" font-size="13" font-weight="500">${esc(meta.language)}</text>`
    : '';

  const descSvg = descLines
    .map((line, i) => `<text x="132" y="${descY[i]}" fill="#a1a1aa" font-family="${FONT}" font-size="15.5" font-weight="400">${esc(line)}</text>`)
    .join('\n  ');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="896" height="176" viewBox="0 0 896 176" role="img" aria-labelledby="workTitle workDesc">
  <title id="workTitle">${esc(repo.name)}</title>
  <desc id="workDesc">${esc(`${meta.status}. ${meta.description}. ${meta.starsText}.`)}</desc>
  <defs>
    <clipPath id="cardClip"><rect width="896" height="176" rx="20"/></clipPath>
    <radialGradient id="cardHalo" cx="50%" cy="50%" r="50%">
      <stop offset="0" stop-color="#1c1c20" stop-opacity=".55"/>
      <stop offset="1" stop-color="#000000" stop-opacity="0"/>
    </radialGradient>
    ${hasExodusIcon ? EXODUS_DEFS : ''}
    <style>
      .dot { animation: pulse 2.6s ease-in-out infinite; }
      @keyframes pulse { 50% { opacity: .3; } }
      @media (prefers-reduced-motion: reduce) { .dot { animation: none; } }
    </style>
  </defs>
  <g clip-path="url(#cardClip)">
    <rect width="896" height="176" fill="#000000"/>
    <circle cx="70" cy="88" r="170" fill="url(#cardHalo)"/>
  </g>
  <rect x="0.5" y="0.5" width="895" height="175" rx="19.5" fill="none" stroke="#1f1f23"/>

  <rect x="32" y="50" width="76" height="76" rx="18" fill="#09090b" stroke="#27272a"/>
  ${renderRepoIcon(repo, 'feature')}

  <text x="132" y="${descLines.length === 1 ? 64 : 55}" fill="#ffffff" font-family="${FONT}" font-size="${title.size}" font-weight="700" letter-spacing="-.4">${esc(title.text)}</text>
  ${descSvg}

  <rect x="132" y="122" width="${pillW}" height="28" rx="14" fill="#0b0b0d" stroke="#27272a"/>
  ${dot}
  <text x="156" y="140.5" fill="${meta.archived ? '#a1a1aa' : '#d4d4d8'}" font-family="${FONT}" font-size="12.5" font-weight="600">${esc(meta.status)}</text>

  <g transform="translate(${starCx - 294} 0)"><path d="M294 129.5l2.28 4.62 5.1.74-3.69 3.6.87 5.08L294 141.14l-4.56 2.4.87-5.08-3.69-3.6 5.1-.74z" fill="#ffffff"/></g>
  <text x="${starTextX}" y="140.5" fill="#a1a1aa" font-family="${FONT}" font-size="13" font-weight="500">${esc(meta.starsText)}</text>

  ${lang}

  <circle cx="848" cy="88" r="19" fill="#09090b" stroke="#27272a"/>
  <path d="M842 94l12-12M845 82h9v9" fill="none" stroke="#ffffff" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
</svg>`;
}

function renderGridCard(repo) {
  const meta = repoMeta(repo);
  const hasExodusIcon = EXODUS_ICON_REPOS.has(repo.name.toLowerCase());
  const title = fitText(repo.name, 380, 20, 15, true);
  const descLines = wrapText(meta.description, 50, 2);
  const pillW = Math.round(estimateWidth(meta.status, 11.5, true) + 40);
  const pillX = 436 - 28 - pillW;
  const starTextX = 52;
  const langDotX = Math.round(starTextX + estimateWidth(meta.starsText, 12.5, true) + 20);
  const dot = meta.archived
    ? `<circle cx="${pillX + 13}" cy="59" r="3" fill="#71717a"/>`
    : `<circle class="dot" cx="${pillX + 13}" cy="59" r="3" fill="#ffffff"/>`;
  const lang = meta.language
    ? `<circle cx="${langDotX}" cy="192" r="4" fill="${meta.color}"/>\n  <text x="${langDotX + 12}" y="196.5" fill="#a1a1aa" font-family="${FONT}" font-size="12.5" font-weight="500">${esc(meta.language)}</text>`
    : '';
  const descSvg = descLines
    .map((line, i) => `<text x="28" y="${142 + i * 17}" fill="#a1a1aa" font-family="${FONT}" font-size="13.5" font-weight="400">${esc(line)}</text>`)
    .join('\n  ');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="436" height="218" viewBox="0 0 436 218" role="img" aria-labelledby="workTitle workDesc">
  <title id="workTitle">${esc(repo.name)}</title>
  <desc id="workDesc">${esc(`${meta.status}. ${meta.description}. ${meta.starsText}.`)}</desc>
  <defs>
    <clipPath id="cardClip"><rect width="436" height="218" rx="20"/></clipPath>
    <radialGradient id="cardHalo" cx="50%" cy="50%" r="50%">
      <stop offset="0" stop-color="#1c1c20" stop-opacity=".55"/>
      <stop offset="1" stop-color="#000000" stop-opacity="0"/>
    </radialGradient>
    ${hasExodusIcon ? EXODUS_DEFS : ''}
    <style>
      .dot { animation: pulse 2.6s ease-in-out infinite; }
      @keyframes pulse { 50% { opacity: .3; } }
      @media (prefers-reduced-motion: reduce) { .dot { animation: none; } }
    </style>
  </defs>
  <g clip-path="url(#cardClip)">
    <rect width="436" height="218" fill="#000000"/>
    <circle cx="60" cy="70" r="130" fill="url(#cardHalo)"/>
  </g>
  <rect x="0.5" y="0.5" width="435" height="217" rx="19.5" fill="none" stroke="#1f1f23"/>

  <rect x="28" y="34" width="50" height="50" rx="13" fill="#09090b" stroke="#27272a"/>
  ${renderRepoIcon(repo, 'grid')}

  <rect x="${pillX}" y="47" width="${pillW}" height="24" rx="12" fill="#0b0b0d" stroke="#27272a"/>
  ${dot}
  <text x="${pillX + 21}" y="63.5" fill="${meta.archived ? '#a1a1aa' : '#d4d4d8'}" font-family="${FONT}" font-size="11.5" font-weight="600">${esc(meta.status)}</text>

  <text x="28" y="116" fill="#ffffff" font-family="${FONT}" font-size="${title.size}" font-weight="700" letter-spacing="-.3">${esc(title.text)}</text>
  ${descSvg}

  <g transform="translate(-259 57)"><path d="M294 129.5l2.28 4.62 5.1.74-3.69 3.6.87 5.08L294 141.14l-4.56 2.4.87-5.08-3.69-3.6 5.1-.74z" fill="#ffffff"/></g>
  <text x="${starTextX}" y="196.5" fill="#a1a1aa" font-family="${FONT}" font-size="12.5" font-weight="500">${esc(meta.starsText)}</text>

  ${lang}

  <circle cx="398" cy="192" r="15" fill="#09090b" stroke="#27272a"/>
  <path d="M393 197l10-10M395 187h8v8" fill="none" stroke="#ffffff" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
</svg>`;
}

function slugify(name) {
  return String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'repo';
}

function markerBlock(name, body) {
  return `<!-- ${name}:start -->\n\n${body.trim()}\n\n<!-- ${name}:end -->`;
}

function replaceBlock(markdown, name, body) {
  const start = `<!-- ${name}:start -->`;
  const end = `<!-- ${name}:end -->`;
  const pattern = new RegExp(`${start.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[\\s\\S]*?${end.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`);
  if (!pattern.test(markdown)) throw new Error(`README.md is missing ${start} / ${end} markers.`);
  return markdown.replace(pattern, () => markerBlock(name, body));
}

async function main() {
  const user = await api(`/users/${encodeURIComponent(USERNAME)}`);
  const displayName = (user.name || user.login || USERNAME).trim();
  const login = user.login || USERNAME;
  const repos = await fetchAllRepos(login);
  const avatar = await fetchAvatar(user);
  const views = await fetchViews(login);

  const workRepos = repos
    .filter((repo) => !repo.fork && !repo.private && repo.name.toLowerCase() !== login.toLowerCase())
    .sort((a, b) => (b.stargazers_count || 0) - (a.stargazers_count || 0) || new Date(b.pushed_at || 0) - new Date(a.pushed_at || 0) || a.name.localeCompare(b.name))
    .slice(0, MAX_WORK_REPOS);

  // Banner
  await mkdir(join(ROOT, 'assets'), { recursive: true });
  await writeFile(join(ROOT, 'assets/banner.svg'), `${renderBanner(displayName, avatar, views)}\n`, 'utf8');

  // Link cards
  await mkdir(join(ROOT, 'assets/links'), { recursive: true });
  const links = [
    { icon: 'github', label: 'GitHub', handle: `@${login}`, href: `https://github.com/${login}`, file: 'github.svg' },
    { icon: 'telegram', label: 'Telegram', handle: TELEGRAM_USER.handle, href: `https://t.me/${TELEGRAM_USER.username}`, file: 'telegram.svg' },
    { icon: 'channel', label: 'Telegram channel', handle: TELEGRAM_CHANNEL.handle, href: `https://t.me/${TELEGRAM_CHANNEL.username}`, file: 'telegram-channel.svg' },
  ];
  for (const link of links) {
    await writeFile(join(ROOT, 'assets/links', link.file), `${renderLinkCard(link)}\n`, 'utf8');
  }

  // Repository cards
  const workDir = join(ROOT, 'assets/selected-work');
  await mkdir(workDir, { recursive: true });
  const layout = workRepos.length <= 1 ? 'feature' : 'grid';
  const generated = [];
  for (const repo of workRepos) {
    const file = `${slugify(repo.name)}.svg`;
    const meta = repoMeta(repo);
    const svg = layout === 'feature' ? renderFeatureCard(repo) : renderGridCard(repo);
    await writeFile(join(workDir, file), `${svg}\n`, 'utf8');
    generated.push({ repo, file, meta });
  }
  const keep = new Set(generated.map((item) => item.file));
  for (const existing of await readdir(workDir).catch(() => [])) {
    if (existing.endsWith('.svg') && !keep.has(existing)) await unlink(join(workDir, existing));
  }

  // README blocks
  let markdown = await readFile(join(ROOT, 'README.md'), 'utf8');

  const bannerBody = `<div align="center">
  <a href="https://github.com/${esc(login)}">
    <img width="100%" src="assets/banner.svg" alt="${esc(displayName)}" />
  </a>
</div>`;
  markdown = replaceBlock(markdown, 'banner', bannerBody);

  const linksBody = `<p align="center">
${links.map((link) => `  <a href="${esc(link.href)}"><img src="assets/links/${link.file}" alt="${esc(`${link.label} — ${link.handle}`)}" /></a>`).join('\n')}
</p>`;
  markdown = replaceBlock(markdown, 'connect', linksBody);

  let workBody = `<h3 align="center">selected work</h3>`;
  if (layout === 'feature') {
    const item = generated[0];
    workBody += `\n<p align="center">
  <a href="${esc(item.repo.html_url)}">
    <img width="100%" src="assets/selected-work/${item.file}" alt="${esc(`${item.repo.name} — ${item.meta.status} — ${item.meta.starsText}`)}" />
  </a>
</p>`;
  } else if (generated.length > 1) {
    const rows = [];
    for (let i = 0; i < generated.length; i += 2) {
      const pair = generated.slice(i, i + 2);
      rows.push(`<p align="center">
${pair
  .map(
    (item) =>
      `  <a href="${esc(item.repo.html_url)}"><img align="top" width="48%" src="assets/selected-work/${item.file}" alt="${esc(`${item.repo.name} — ${item.meta.status} — ${item.meta.starsText}`)}" /></a>`,
  )
  .join('\n')}
</p>`);
    }
    workBody += `\n${rows.join('\n')}`;
  } else {
    workBody += `\n<p align="center"><sub>No public repositories yet.</sub></p>`;
  }
  markdown = replaceBlock(markdown, 'work', workBody);

  await writeFile(join(ROOT, 'README.md'), markdown.replace(/\r\n/g, '\n'), 'utf8');
  console.log(`Updated profile for ${displayName} (@${login}): ${generated.length} selected-work card(s), layout=${layout}.`);
}

main().catch((error) => {
  console.error(error.stack || error.message || String(error));
  process.exit(1);
});
