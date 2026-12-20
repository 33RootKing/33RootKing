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

const STACK_ICONS = {
  go: `<path d="M1.811 10.231c-.047 0-.058-.023-.035-.059l.246-.315c.023-.035.081-.058.128-.058h4.172c.046 0 .058.035.035.07l-.199.303c-.023.036-.082.07-.117.07zM.047 11.306c-.047 0-.059-.023-.035-.058l.245-.316c.023-.035.082-.058.129-.058h5.328c.047 0 .07.035.058.07l-.093.28c-.012.047-.058.07-.105.07zm2.828 1.075c-.047 0-.059-.035-.035-.07l.163-.292c.023-.035.07-.07.117-.07h2.337c.047 0 .07.035.07.082l-.023.28c0 .047-.047.082-.082.082zm12.129-2.36c-.736.187-1.239.327-1.963.514-.176.046-.187.058-.34-.117-.174-.199-.303-.327-.548-.444-.737-.362-1.45-.257-2.115.175-.795.514-1.204 1.274-1.192 2.22.011.935.654 1.706 1.577 1.835.795.105 1.46-.175 1.987-.77.105-.13.198-.27.315-.434H10.47c-.245 0-.304-.152-.222-.35.152-.362.432-.97.596-1.274a.315.315 0 01.292-.187h4.253c-.023.316-.023.631-.07.947a4.983 4.983 0 01-.958 2.29c-.841 1.11-1.94 1.8-3.33 1.986-1.145.152-2.209-.07-3.143-.77-.865-.655-1.356-1.52-1.484-2.595-.152-1.274.222-2.419.993-3.424.83-1.086 1.928-1.776 3.272-2.02 1.098-.2 2.15-.07 3.096.571.62.41 1.063.97 1.356 1.648.07.105.023.164-.117.2m3.868 6.461c-1.064-.024-2.034-.328-2.852-1.029a3.665 3.665 0 01-1.262-2.255c-.21-1.32.152-2.489.947-3.529.853-1.122 1.881-1.706 3.272-1.95 1.192-.21 2.314-.095 3.33.595.923.63 1.496 1.484 1.648 2.605.198 1.578-.257 2.863-1.344 3.962-.771.783-1.718 1.273-2.805 1.495-.315.06-.63.07-.934.106zm2.78-4.72c-.011-.153-.011-.27-.034-.387-.21-1.157-1.274-1.81-2.384-1.554-1.087.245-1.788.935-2.045 2.033-.21.912.234 1.835 1.075 2.21.643.28 1.285.244 1.905-.07.923-.48 1.425-1.228 1.484-2.233z"/>`,
  javascript: `<path d="M0 0h24v24H0V0zm22.034 18.276c-.175-1.095-.888-2.015-3.003-2.873-.736-.345-1.554-.585-1.797-1.14-.091-.33-.105-.51-.046-.705.15-.646.915-.84 1.515-.66.39.12.75.42.976.9 1.034-.676 1.034-.676 1.755-1.125-.27-.42-.404-.601-.586-.78-.63-.705-1.469-1.065-2.834-1.034l-.705.089c-.676.165-1.32.525-1.71 1.005-1.14 1.291-.811 3.541.569 4.471 1.365 1.02 3.361 1.244 3.616 2.205.24 1.17-.87 1.545-1.966 1.41-.811-.18-1.26-.586-1.755-1.336l-1.83 1.051c.21.48.45.689.81 1.109 1.74 1.756 6.09 1.666 6.871-1.004.029-.09.24-.705.074-1.65l.046.067zm-8.983-7.245h-2.248c0 1.938-.009 3.864-.009 5.805 0 1.232.063 2.363-.138 2.711-.33.689-1.18.601-1.566.48-.396-.196-.597-.466-.83-.855-.063-.105-.11-.196-.127-.196l-1.825 1.125c.305.63.75 1.172 1.324 1.517.855.51 2.004.675 3.207.405.783-.226 1.458-.691 1.811-1.411.51-.93.402-2.07.397-3.346.012-2.054 0-4.109 0-6.179l.004-.056z"/>`,
  typescript: `<path d="M1.125 0C.502 0 0 .502 0 1.125v21.75C0 23.498.502 24 1.125 24h21.75c.623 0 1.125-.502 1.125-1.125V1.125C24 .502 23.498 0 22.875 0zm17.363 9.75c.612 0 1.154.037 1.627.111a6.38 6.38 0 0 1 1.306.34v2.458a3.95 3.95 0 0 0-.643-.361 5.093 5.093 0 0 0-.717-.26 5.453 5.453 0 0 0-1.426-.2c-.3 0-.573.028-.819.086a2.1 2.1 0 0 0-.623.242c-.17.104-.3.229-.393.374a.888.888 0 0 0-.14.49c0 .196.053.373.156.529.104.156.252.304.443.444s.423.276.696.41c.273.135.582.274.926.416.47.197.892.407 1.266.628.374.222.695.473.963.753.268.279.472.598.614.957.142.359.214.776.214 1.253 0 .657-.125 1.21-.373 1.656a3.033 3.033 0 0 1-1.012 1.085 4.38 4.38 0 0 1-1.487.596c-.566.12-1.163.18-1.79.18a9.916 9.916 0 0 1-1.84-.164 5.544 5.544 0 0 1-1.512-.493v-2.63a5.033 5.033 0 0 0 3.237 1.2c.333 0 .624-.03.872-.09.249-.06.456-.144.623-.25.166-.108.29-.234.373-.38a1.023 1.023 0 0 0-.074-1.089 2.12 2.12 0 0 0-.537-.5 5.597 5.597 0 0 0-.807-.444 27.72 27.72 0 0 0-1.007-.436c-.918-.383-1.602-.852-2.053-1.405-.45-.553-.676-1.222-.676-2.005 0-.614.123-1.141.369-1.582.246-.441.58-.804 1.004-1.089a4.494 4.494 0 0 1 1.47-.629 7.536 7.536 0 0 1 1.77-.201zm-15.113.188h9.563v2.166H9.506v9.646H6.789v-9.646H3.375z"/>`,
  python: `<path fill="#3776AB" d="M63.391 1.988c-4.222.02-8.252.379-11.8 1.007-10.45 1.846-12.346 5.71-12.346 12.837v9.411h24.693v3.137H29.977c-7.176 0-13.46 4.313-15.426 12.521-2.268 9.405-2.368 15.275 0 25.096 1.755 7.311 5.947 12.519 13.124 12.519h8.491V67.234c0-8.151 7.051-15.34 15.426-15.34h24.665c6.866 0 12.346-5.654 12.346-12.548V15.833c0-6.693-5.646-11.72-12.346-12.837-4.244-.706-8.645-1.027-12.866-1.008zM50.037 9.557c2.55 0 4.634 2.117 4.634 4.721 0 2.593-2.083 4.69-4.634 4.69-2.56 0-4.633-2.097-4.633-4.69-.001-2.604 2.073-4.721 4.633-4.721z" transform="translate(0 10.26)"/><path fill="#FFD43B" d="M91.682 28.38v10.966c0 8.5-7.208 15.655-15.426 15.655H51.591c-6.756 0-12.346 5.783-12.346 12.549v23.515c0 6.691 5.818 10.628 12.346 12.547 7.816 2.297 15.312 2.713 24.665 0 6.216-1.801 12.346-5.423 12.346-12.547v-9.412H63.938v-3.138h37.012c7.176 0 9.852-5.005 12.348-12.519 2.578-7.735 2.467-15.174 0-25.096-1.774-7.145-5.161-12.521-12.348-12.521h-9.268zM77.809 87.927c2.561 0 4.634 2.097 4.634 4.692 0 2.602-2.074 4.719-4.634 4.719-2.55 0-4.633-2.117-4.633-4.719 0-2.595 2.083-4.692 4.633-4.692z" transform="translate(0 10.26)"/>`,
  bash: `<path d="M21.038 4.9l-7.577-4.498C13.009.134 12.505 0 12 0c-.505 0-1.009.134-1.462.403L2.961 4.9C2.057 5.437 1.5 6.429 1.5 7.503v8.995c0 1.073.557 2.066 1.462 2.603l7.577 4.497c.452.268.956.402 1.461.402.505 0 1.009-.134 1.461-.402l7.577-4.497c.904-.537 1.462-1.529 1.462-2.603V7.503c0-1.074-.557-2.066-1.462-2.603zM15.17 18.946l.013.646c.001.078-.05.167-.111.198l-.383.22c-.061.031-.111-.007-.112-.085l-.007-.635c-.328.136-.66.169-.872.084-.04-.016-.057-.075-.041-.142l.139-.584c.011-.046.036-.092.069-.121a.21.21 0 01.036-.026c.022-.011.043-.014.062-.006.229.077.521.041.802-.101.357-.181.596-.545.592-.907-.003-.328-.181-.465-.613-.468-.55.001-1.064-.107-1.072-.917-.007-.667.34-1.361.889-1.8l-.007-.652c-.001-.08.048-.168.111-.2l.37-.236c.061-.031.111.007.112.087l.006.653c.273-.109.511-.138.726-.088.047.012.067.076.048.151l-.144.578a.267.267 0 01-.065.116.157.157 0 01-.038.028c-.019.01-.038.013-.057.009-.098-.022-.332-.073-.699.113-.385.195-.52.53-.517.778.003.297.155.387.681.396.7.012 1.003.318 1.01 1.023-.005.666-.374 1.41-.94 1.865zM19.143 17.859c0 .06-.008.116-.058.145l-1.916 1.164c-.05.029-.09.004-.09-.056v-.494c0-.06.037-.093.087-.122l1.887-1.129c.05-.029.09-.004.09.056v.436zM20.459 6.797l-7.168 4.427c-.894.523-1.553 1.109-1.553 2.187v8.833c0 .645.26 1.063.66 1.184-.131.023-.264.039-.398.039-.42 0-.833-.114-1.197-.33L3.226 18.64c-.741-.44-1.201-1.261-1.201-2.142V7.503c0-.881.46-1.702 1.201-2.142l7.577-4.498c.363-.216.777-.33 1.197-.33.419 0 .833.114 1.197.33l7.577 4.498c.624.371 1.046 1.013 1.164 1.732-.506-.536-1.072-.682-1.733-.296z"/>`,
  bun: `<path d="M12 22.596c6.628 0 12-4.338 12-9.688 0-3.318-2.057-6.248-5.219-7.986-1.286-.715-2.297-1.357-3.139-1.89C14.058 2.025 13.08 1.404 12 1.404c-1.097 0-2.334.785-3.966 1.821a49.92 49.92 0 0 1-2.816 1.697C2.057 6.66 0 9.59 0 12.908c0 5.35 5.372 9.687 12 9.687v.001zM10.599 4.715c.334-.759.503-1.58.498-2.409 0-.145.202-.187.23-.029.658 2.783-.902 4.162-2.057 4.624-.124.048-.199-.121-.103-.209a5.763 5.763 0 0 0 1.432-1.977zm2.058-.102a5.82 5.82 0 0 0-.782-2.306v-.016c-.069-.123.086-.263.185-.172 1.962 2.111 1.307 4.067.556 5.051-.082.103-.23-.003-.189-.126a5.85 5.85 0 0 0 .23-2.431zm1.776-.561a5.727 5.727 0 0 0-1.612-1.806v-.014c-.112-.085-.024-.274.114-.218 2.595 1.087 2.774 3.18 2.459 4.407a.116.116 0 0 1-.049.071.11.11 0 0 1-.153-.026.122.122 0 0 1-.022-.083 5.891 5.891 0 0 0-.737-2.331zm-5.087.561c-.617.546-1.282.76-2.063 1-.117 0-.195-.078-.156-.181 1.752-.909 2.376-1.649 2.999-2.778 0 0 .155-.118.188.085 0 .304-.349 1.329-.968 1.874zm4.945 11.237a2.957 2.957 0 0 1-.937 1.553c-.346.346-.8.565-1.286.62a2.178 2.178 0 0 1-1.327-.62 2.955 2.955 0 0 1-.925-1.553.244.244 0 0 1 .064-.198.234.234 0 0 1 .193-.069h3.965a.226.226 0 0 1 .19.07c.05.053.073.125.063.197zm-5.458-2.176a1.862 1.862 0 0 1-2.384-.245 1.98 1.98 0 0 1-.233-2.447c.207-.319.503-.566.848-.713a1.84 1.84 0 0 1 1.092-.11c.366.075.703.261.967.531a1.98 1.98 0 0 1 .408 2.114 1.931 1.931 0 0 1-.698.869v.001zm8.495.005a1.86 1.86 0 0 1-2.381-.253 1.964 1.964 0 0 1-.547-1.366c0-.384.11-.76.32-1.079.207-.319.503-.567.849-.713a1.844 1.844 0 0 1 1.093-.108c.367.076.704.262.968.534a1.98 1.98 0 0 1 .4 2.117 1.932 1.932 0 0 1-.702.868z"/>`,
  git: `<path d="M13.09 23.549a1.54 1.54 0 0 1-2.18 0L.451 13.089a1.54 1.54 0 0 1 0-2.179l7.191-7.19 2.733 2.733a1.85 1.85 0 0 0 .964 2.326v6.66a1.849 1.849 0 1 0 1.54 0V8.957l2.508 2.508a1.85 1.85 0 1 0 1.09-1.09l-2.634-2.634a1.85 1.85 0 0 0-2.378-2.377L8.73 2.63 10.91.451a1.54 1.54 0 0 1 2.179 0l10.459 10.46a1.54 1.54 0 0 1 0 2.179z"/>`,
  windows: `<path d="M2 4.6L10.5 3.3v8.2H2V4.6zm9.5-1.4L22 1.7v9.8h-10.5V3.2zM2 12.5h8.5v8.2L2 19.4v-6.9zm9.5 0H22v9.8l-10.5-1.5v-8.3z"/>`,
  linux: `<ellipse cx="8.2" cy="20.6" rx="2.8" ry="1.4" fill="#FCC624"/><ellipse cx="15.8" cy="20.6" rx="2.8" ry="1.4" fill="#FCC624"/><ellipse cx="12" cy="6.3" rx="4.1" ry="4.5" fill="#E5E7EB"/><path fill="#E5E7EB" d="M7.9 11.1C6.2 12.7 4.9 15.2 4.9 17.6c0 2 1.5 3.2 3.5 3.2h7.2c2 0 3.5-1.2 3.5-3.2 0-2.4-1.3-4.9-3-6.5-1.3.8-2.7 1.2-4.1 1.2s-2.8-.4-4.1-1.2z"/><ellipse cx="12" cy="15.4" rx="3.9" ry="4.3" fill="#FFFFFF"/><circle cx="10.45" cy="5.6" r=".65" fill="#09090b"/><circle cx="13.55" cy="5.6" r=".65" fill="#09090b"/><path fill="#FCC624" d="M10.4 7.3h3.2L12 9.5z"/>`,
};

const STACK = [
  { label: 'Go', icon: 'go', color: '#00ADD8' },
  { label: 'JavaScript', icon: 'javascript', color: '#F7DF1E' },
  { label: 'TypeScript', icon: 'typescript', color: '#3178C6' },
  { label: 'Python', icon: 'python', color: '#3776AB' },
  { label: 'Bash', icon: 'bash', color: '#4EAA25' },
  { label: 'Bun', icon: 'bun', color: '#FBF0DF' },
  { label: 'Git', icon: 'git', color: '#F05032' },
  { label: 'Windows', icon: 'windows', color: '#0078D4' },
  { label: 'Linux', icon: 'linux', color: '#FCC624' },
];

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
  const pillW = Math.max(196, Math.round(124 + estimateWidth(viewsText, 36, true)));
  const pillX = width - 40 - pillW;
  const round = (n) => Number(n.toFixed(1));

  const chipH = 30;
  const chipY = 170;
  const chipGap = 6;
  const chipFont = 11.5;
  const iconSize = 16;
  const chips = STACK.map(({ label, icon, color }) => ({ label, icon, color, width: Math.round(estimateWidth(label, chipFont, true) + 40) }));
  const chipsWidth = chips.reduce((sum, chip) => sum + chip.width, 0) + chipGap * (chips.length - 1);
  let chipX = (width - chipsWidth) / 2;
  const stackSvg = chips
    .map((chip) => {
      const x = chipX;
      chipX += chip.width + chipGap;
      const iconViewBox = chip.icon === 'python' ? 128 : 24;
      const iconScale = (iconSize / iconViewBox).toFixed(4);
      return `<rect x="${round(x)}" y="${chipY}" width="${chip.width}" height="${chipH}" rx="15" fill="#09090b" stroke="#27272a"/><g transform="translate(${round(x + 9)}, ${chipY + 7}) scale(${iconScale})" fill="${chip.color}">${STACK_ICONS[chip.icon]}</g><text x="${round(x + 30)}" y="${chipY + 19}" fill="#d4d4d8" font-family="${FONT}" font-size="${chipFont}" font-weight="600">${esc(chip.label)}</text>`;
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
    <rect x="${pillX}" y="48" width="${pillW}" height="68" rx="34" fill="#09090b" stroke="#27272a"/>
    <g transform="translate(${pillX + 22}, 66) scale(1.33)" fill="none" stroke="#a1a1aa" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
      <path d="M2 12s3.5-6.3 10-6.3S22 12 22 12s-3.5 6.3-10 6.3S2 12 2 12z"/>
      <circle cx="12" cy="12" r="2.8"/>
    </g>
    <text x="${pillX + 68}" y="87" fill="#a1a1aa" font-family="${FONT}" font-size="12.5" font-weight="600" letter-spacing="1.4">VIEWS</text>
    <text x="${pillX + pillW - 26}" y="94" text-anchor="end" fill="#ffffff" font-family="${FONT}" font-size="36" font-weight="700">${esc(viewsText)}</text>
  </g>
  <g class="stack">
    ${stackSvg}
  </g>
</svg>`;
}

const ICONS = {
  github: `<g transform="translate(23,21)" fill="#ffffff"><path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12"/></g>`,
  telegram: `<g transform="translate(23,21)" fill="#ffffff"><path d="M11.944 0A12 12 0 000 12a12 12 0 0012 12 12 12 0 0012-12A12 12 0 0012 0a12 12 0 00-.056 0zm4.962 7.224c.1-.002.321.023.465.14a.506.506 0 01.171.325c.016.093.036.306.02.472-.18 1.898-.962 6.502-1.36 8.627-.168.9-.499 1.201-.82 1.23-.696.065-1.225-.46-1.9-.902-1.056-.693-1.653-1.124-2.678-1.8-1.185-.78-.417-1.21.258-1.91.177-.184 3.247-2.977 3.307-3.23.007-.032.014-.15-.056-.212s-.174-.041-.249-.024c-.106.024-1.793 1.14-5.061 3.345-.48.33-.913.49-1.302.48-.428-.008-1.252-.241-1.865-.44-.752-.245-1.349-.374-1.297-.789.027-.216.325-.437.893-.663 3.498-1.524 5.83-2.529 6.998-3.014 3.332-1.386 4.025-1.627 4.476-1.635z"/></g>`,
};

function renderLinkCard({ icon, label, handle }) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="248" height="66" viewBox="0 0 248 66" role="img" aria-label="${esc(`${label} ${handle}`)}">
  <rect x="0.5" y="0.5" width="247" height="65" rx="16" fill="#000000" stroke="#1f1f23"/>
  <circle cx="35" cy="33" r="19" fill="#09090b" stroke="#27272a"/>
  ${ICONS[icon]}
  <text x="66" y="27" fill="#a1a1aa" font-family="${FONT}" font-size="10.5" font-weight="600" letter-spacing="1">${esc(label.toUpperCase())}</text>
  <text x="66" y="48" fill="#ffffff" font-family="${FONT}" font-size="17" font-weight="600">${esc(handle)}</text>
</svg>`;
}

const ARCHIVE_BG = '#1b1409';
const ARCHIVE_BORDER = '#9e6a03';
const ARCHIVE_FG = '#e3b341';
const ARCHIVE_ICON = `<path fill="${ARCHIVE_FG}" d="M0 2.75C0 1.784.784 1 1.75 1h12.5c.966 0 1.75.784 1.75 1.75v1.5A1.75 1.75 0 0 1 14.25 6H1.75A1.75 1.75 0 0 1 0 4.25ZM1.75 7a.75.75 0 0 1 .75.75v5.5c0 .138.112.25.25.25h10.5a.25.25 0 0 0 .25-.25v-5.5a.75.75 0 0 1 1.5 0v5.5A1.75 1.75 0 0 1 13.25 15H2.75A1.75 1.75 0 0 1 1 13.25v-5.5A.75.75 0 0 1 1.75 7Zm0-4.5a.25.25 0 0 0-.25.25v1.5c0 .138.112.25.25.25h12.5a.25.25 0 0 0 .25-.25v-1.5a.25.25 0 0 0-.25-.25ZM6.25 8h3.5a.75.75 0 0 1 0 1.5h-3.5a.75.75 0 0 1 0-1.5Z"/>`;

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
  const status = archived ? 'archived' : '';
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
  const pillW = Math.round(estimateWidth(meta.status, 12.5, true) + 44);
  const starCx = meta.archived ? 132 + pillW + 23 : 139.4;
  const starTextX = starCx + 17;
  const langDotX = Math.round(starTextX + estimateWidth(meta.starsText, 13, true) + 25);
  const statusPill = meta.archived
    ? `<rect x="132" y="122" width="${pillW}" height="28" rx="14" fill="${ARCHIVE_BG}" stroke="${ARCHIVE_BORDER}"/>
  <g transform="translate(144 130) scale(.75)">${ARCHIVE_ICON}</g>
  <text x="162" y="140.5" fill="${ARCHIVE_FG}" font-family="${FONT}" font-size="12.5" font-weight="600">archived</text>`
    : '';
  const lang = meta.language
    ? `<circle cx="${langDotX}" cy="136" r="4" fill="${meta.color}"/>\n  <text x="${langDotX + 12}" y="140.5" fill="#a1a1aa" font-family="${FONT}" font-size="13" font-weight="500">${esc(meta.language)}</text>`
    : '';

  const descSvg = descLines
    .map((line, i) => `<text x="132" y="${descY[i]}" fill="#a1a1aa" font-family="${FONT}" font-size="15.5" font-weight="400">${esc(line)}</text>`)
    .join('\n  ');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="896" height="176" viewBox="0 0 896 176" role="img" aria-labelledby="workTitle workDesc">
  <title id="workTitle">${esc(repo.name)}</title>
  <desc id="workDesc">${esc(`${meta.archived ? 'Archived. ' : ''}${meta.description}. ${meta.starsText}.`)}</desc>
  <defs>
    <clipPath id="cardClip"><rect width="896" height="176" rx="20"/></clipPath>
    <radialGradient id="cardHalo" cx="50%" cy="50%" r="50%">
      <stop offset="0" stop-color="#1c1c20" stop-opacity=".55"/>
      <stop offset="1" stop-color="#000000" stop-opacity="0"/>
    </radialGradient>
    ${hasExodusIcon ? EXODUS_DEFS : ''}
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

  ${statusPill}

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
  const pillW = Math.round(estimateWidth(meta.status, 11.5, true) + 39);
  const pillX = 436 - 28 - pillW;
  const starTextX = 52;
  const langDotX = Math.round(starTextX + estimateWidth(meta.starsText, 12.5, true) + 20);
  const statusPill = meta.archived
    ? `<rect x="${pillX}" y="47" width="${pillW}" height="24" rx="12" fill="${ARCHIVE_BG}" stroke="${ARCHIVE_BORDER}"/>
  <g transform="translate(${pillX + 11} 54) scale(.625)">${ARCHIVE_ICON}</g>
  <text x="${pillX + 25}" y="63.5" fill="${ARCHIVE_FG}" font-family="${FONT}" font-size="11.5" font-weight="600">archived</text>`
    : '';
  const lang = meta.language
    ? `<circle cx="${langDotX}" cy="192" r="4" fill="${meta.color}"/>\n  <text x="${langDotX + 12}" y="196.5" fill="#a1a1aa" font-family="${FONT}" font-size="12.5" font-weight="500">${esc(meta.language)}</text>`
    : '';
  const descSvg = descLines
    .map((line, i) => `<text x="28" y="${142 + i * 17}" fill="#a1a1aa" font-family="${FONT}" font-size="13.5" font-weight="400">${esc(line)}</text>`)
    .join('\n  ');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="436" height="218" viewBox="0 0 436 218" role="img" aria-labelledby="workTitle workDesc">
  <title id="workTitle">${esc(repo.name)}</title>
  <desc id="workDesc">${esc(`${meta.archived ? 'Archived. ' : ''}${meta.description}. ${meta.starsText}.`)}</desc>
  <defs>
    <clipPath id="cardClip"><rect width="436" height="218" rx="20"/></clipPath>
    <radialGradient id="cardHalo" cx="50%" cy="50%" r="50%">
      <stop offset="0" stop-color="#1c1c20" stop-opacity=".55"/>
      <stop offset="1" stop-color="#000000" stop-opacity="0"/>
    </radialGradient>
    ${hasExodusIcon ? EXODUS_DEFS : ''}
  </defs>
  <g clip-path="url(#cardClip)">
    <rect width="436" height="218" fill="#000000"/>
    <circle cx="60" cy="70" r="130" fill="url(#cardHalo)"/>
  </g>
  <rect x="0.5" y="0.5" width="435" height="217" rx="19.5" fill="none" stroke="#1f1f23"/>

  <rect x="28" y="34" width="50" height="50" rx="13" fill="#09090b" stroke="#27272a"/>
  ${renderRepoIcon(repo, 'grid')}

  ${statusPill}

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

function workAlt({ repo, meta }) {
  return [repo.name, ...(meta.archived ? ['archived'] : []), meta.starsText].join(' — ');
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
    { icon: 'telegram', label: 'Telegram channel', handle: TELEGRAM_CHANNEL.handle, href: `https://t.me/${TELEGRAM_CHANNEL.username}`, file: 'telegram-channel.svg' },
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

  let workBody;
  if (layout === 'feature') {
    const item = generated[0];
    workBody = `<p align="center">
  <a href="${esc(item.repo.html_url)}">
    <img width="100%" src="assets/selected-work/${item.file}" alt="${esc(workAlt(item))}" />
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
      `  <a href="${esc(item.repo.html_url)}"><img align="top" width="48%" src="assets/selected-work/${item.file}" alt="${esc(workAlt(item))}" /></a>`,
  )
  .join('\n')}
</p>`);
    }
    workBody = rows.join('\n');
  } else {
    workBody = `<p align="center"><sub>No public repositories yet.</sub></p>`;
  }
  markdown = replaceBlock(markdown, 'work', workBody);

  await writeFile(join(ROOT, 'README.md'), markdown.replace(/\r\n/g, '\n'), 'utf8');
  console.log(`Updated profile for ${displayName} (@${login}): ${generated.length} selected-work card(s), layout=${layout}.`);
}

main().catch((error) => {
  console.error(error.stack || error.message || String(error));
  process.exit(1);
});
