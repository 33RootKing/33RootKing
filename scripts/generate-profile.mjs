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
  python: `<path d="M14.25.18l.9.2.73.26.59.3.45.32.34.34.25.34.16.33.1.3.04.26.02.2-.01.13V8.5l-.05.63-.13.55-.21.46-.26.38-.3.31-.33.25-.35.19-.35.14-.33.1-.3.07-.26.04-.21.02H8.77l-.69.05-.59.14-.5.22-.41.27-.33.32-.27.35-.2.36-.15.37-.1.35-.07.32-.04.27-.02.21v3.06H3.17l-.21-.03-.28-.07-.32-.12-.35-.18-.36-.26-.36-.36-.35-.46-.32-.59-.28-.73-.21-.88-.14-1.05-.05-1.23.06-1.22.16-1.04.24-.87.32-.71.36-.57.4-.44.42-.33.42-.24.4-.16.36-.1.32-.05.24-.01h.16l.06.01h8.16v-.83H6.18l-.01-2.75-.02-.37.05-.34.11-.31.17-.28.25-.26.31-.23.38-.2.44-.18.51-.15.58-.12.64-.1.71-.06.77-.04.84-.02 1.27.05zm-6.3 1.98l-.23.33-.08.41.08.41.23.34.33.22.41.09.41-.09.33-.22.23-.34.08-.41-.08-.41-.23-.33-.33-.22-.41-.09-.41.09zm13.09 3.95l.28.06.32.12.35.18.36.27.36.35.35.47.32.59.28.73.21.88.14 1.04.05 1.23-.06 1.23-.16 1.04-.24.86-.32.71-.36.57-.4.45-.42.33-.42.24-.4.16-.36.09-.32.05-.24.02-.16-.01h-8.22v.82h5.84l.01 2.76.02.36-.05.34-.11.31-.17.29-.25.25-.31.24-.38.2-.44.17-.51.15-.58.13-.64.09-.71.07-.77.04-.84.01-1.27-.04-1.07-.14-.9-.2-.73-.25-.59-.3-.45-.33-.34-.34-.25-.34-.16-.33-.1-.3-.04-.25-.02-.2.01-.13v-5.34l.05-.64.13-.54.21-.46.26-.38.3-.32.33-.24.35-.2.35-.14.33-.1.3-.06.26-.04.21-.02.13-.01h5.84l.69-.05.59-.14.5-.21.41-.28.33-.32.27-.35.2-.36.15-.36.1-.35.07-.32.04-.28.02-.21V6.07h2.09l.14.01zm-6.47 14.25l-.23.33-.08.41.08.41.23.33.33.23.41.08.41-.08.33-.23.23-.33.08-.41-.08-.41-.23-.33-.33-.23-.41-.08-.41.08z"/>`,
  bash: `<path d="M21.038 4.9l-7.577-4.498C13.009.134 12.505 0 12 0c-.505 0-1.009.134-1.462.403L2.961 4.9C2.057 5.437 1.5 6.429 1.5 7.503v8.995c0 1.073.557 2.066 1.462 2.603l7.577 4.497c.452.268.956.402 1.461.402.505 0 1.009-.134 1.461-.402l7.577-4.497c.904-.537 1.462-1.529 1.462-2.603V7.503c0-1.074-.557-2.066-1.462-2.603zM15.17 18.946l.013.646c.001.078-.05.167-.111.198l-.383.22c-.061.031-.111-.007-.112-.085l-.007-.635c-.328.136-.66.169-.872.084-.04-.016-.057-.075-.041-.142l.139-.584c.011-.046.036-.092.069-.121a.21.21 0 01.036-.026c.022-.011.043-.014.062-.006.229.077.521.041.802-.101.357-.181.596-.545.592-.907-.003-.328-.181-.465-.613-.468-.55.001-1.064-.107-1.072-.917-.007-.667.34-1.361.889-1.8l-.007-.652c-.001-.08.048-.168.111-.2l.37-.236c.061-.031.111.007.112.087l.006.653c.273-.109.511-.138.726-.088.047.012.067.076.048.151l-.144.578a.267.267 0 01-.065.116.157.157 0 01-.038.028c-.019.01-.038.013-.057.009-.098-.022-.332-.073-.699.113-.385.195-.52.53-.517.778.003.297.155.387.681.396.7.012 1.003.318 1.01 1.023-.005.666-.374 1.41-.94 1.865zM19.143 17.859c0 .06-.008.116-.058.145l-1.916 1.164c-.05.029-.09.004-.09-.056v-.494c0-.06.037-.093.087-.122l1.887-1.129c.05-.029.09-.004.09.056v.436zM20.459 6.797l-7.168 4.427c-.894.523-1.553 1.109-1.553 2.187v8.833c0 .645.26 1.063.66 1.184-.131.023-.264.039-.398.039-.42 0-.833-.114-1.197-.33L3.226 18.64c-.741-.44-1.201-1.261-1.201-2.142V7.503c0-.881.46-1.702 1.201-2.142l7.577-4.498c.363-.216.777-.33 1.197-.33.419 0 .833.114 1.197.33l7.577 4.498c.624.371 1.046 1.013 1.164 1.732-.506-.536-1.072-.682-1.733-.296z"/>`,
  bun: `<path d="M12 22.596c6.628 0 12-4.338 12-9.688 0-3.318-2.057-6.248-5.219-7.986-1.286-.715-2.297-1.357-3.139-1.89C14.058 2.025 13.08 1.404 12 1.404c-1.097 0-2.334.785-3.966 1.821a49.92 49.92 0 0 1-2.816 1.697C2.057 6.66 0 9.59 0 12.908c0 5.35 5.372 9.687 12 9.687v.001zM10.599 4.715c.334-.759.503-1.58.498-2.409 0-.145.202-.187.23-.029.658 2.783-.902 4.162-2.057 4.624-.124.048-.199-.121-.103-.209a5.763 5.763 0 0 0 1.432-1.977zm2.058-.102a5.82 5.82 0 0 0-.782-2.306v-.016c-.069-.123.086-.263.185-.172 1.962 2.111 1.307 4.067.556 5.051-.082.103-.23-.003-.189-.126a5.85 5.85 0 0 0 .23-2.431zm1.776-.561a5.727 5.727 0 0 0-1.612-1.806v-.014c-.112-.085-.024-.274.114-.218 2.595 1.087 2.774 3.18 2.459 4.407a.116.116 0 0 1-.049.071.11.11 0 0 1-.153-.026.122.122 0 0 1-.022-.083 5.891 5.891 0 0 0-.737-2.331zm-5.087.561c-.617.546-1.282.76-2.063 1-.117 0-.195-.078-.156-.181 1.752-.909 2.376-1.649 2.999-2.778 0 0 .155-.118.188.085 0 .304-.349 1.329-.968 1.874zm4.945 11.237a2.957 2.957 0 0 1-.937 1.553c-.346.346-.8.565-1.286.62a2.178 2.178 0 0 1-1.327-.62 2.955 2.955 0 0 1-.925-1.553.244.244 0 0 1 .064-.198.234.234 0 0 1 .193-.069h3.965a.226.226 0 0 1 .19.07c.05.053.073.125.063.197zm-5.458-2.176a1.862 1.862 0 0 1-2.384-.245 1.98 1.98 0 0 1-.233-2.447c.207-.319.503-.566.848-.713a1.84 1.84 0 0 1 1.092-.11c.366.075.703.261.967.531a1.98 1.98 0 0 1 .408 2.114 1.931 1.931 0 0 1-.698.869v.001zm8.495.005a1.86 1.86 0 0 1-2.381-.253 1.964 1.964 0 0 1-.547-1.366c0-.384.11-.76.32-1.079.207-.319.503-.567.849-.713a1.844 1.844 0 0 1 1.093-.108c.367.076.704.262.968.534a1.98 1.98 0 0 1 .4 2.117 1.932 1.932 0 0 1-.702.868z"/>`,
  git: `<path d="M13.09 23.549a1.54 1.54 0 0 1-2.18 0L.451 13.089a1.54 1.54 0 0 1 0-2.179l7.191-7.19 2.733 2.733a1.85 1.85 0 0 0 .964 2.326v6.66a1.849 1.849 0 1 0 1.54 0V8.957l2.508 2.508a1.85 1.85 0 1 0 1.09-1.09l-2.634-2.634a1.85 1.85 0 0 0-2.378-2.377L8.73 2.63 10.91.451a1.54 1.54 0 0 1 2.179 0l10.459 10.46a1.54 1.54 0 0 1 0 2.179z"/>`,
  githubactions: `<path d="M10.984 13.836a.5.5 0 0 1-.353-.146l-.745-.743a.5.5 0 1 1 .706-.708l.392.391 1.181-1.18a.5.5 0 0 1 .708.707l-1.535 1.533a.504.504 0 0 1-.354.146zm9.353-.147l1.534-1.532a.5.5 0 0 0-.707-.707l-1.181 1.18-.392-.391a.5.5 0 1 0-.706.708l.746.743a.497.497 0 0 0 .706-.001zM4.527 7.452l2.557-1.585A1 1 0 0 0 7.09 4.17L4.533 2.56A1 1 0 0 0 3 3.406v3.196a1.001 1.001 0 0 0 1.527.85zm2.03-2.436L4 6.602V3.406l2.557 1.61zM24 12.5c0 1.93-1.57 3.5-3.5 3.5a3.503 3.503 0 0 1-3.46-3h-2.08a3.503 3.503 0 0 1-3.46 3 3.502 3.502 0 0 1-3.46-3h-.558c-.972 0-1.85-.399-2.482-1.042V17c0 1.654 1.346 3 3 3h.04c.244-1.693 1.7-3 3.46-3 1.93 0 3.5 1.57 3.5 3.5S13.43 24 11.5 24a3.502 3.502 0 0 1-3.46-3H8c-2.206 0-4-1.794-4-4V9.899A5.008 5.008 0 0 1 0 5c0-2.757 2.243-5 5-5s5 2.243 5 5a5.005 5.005 0 0 1-4.952 4.998A2.482 2.482 0 0 0 7.482 12h.558c.244-1.693 1.7-3 3.46-3a3.502 3.502 0 0 1 3.46 3h2.08a3.503 3.503 0 0 1 3.46-3c1.93 0 3.5 1.57 3.5 3.5zm-15 8c0 1.378 1.122 2.5 2.5 2.5s2.5-1.122 2.5-2.5-1.122-2.5-2.5-2.5S9 19.122 9 20.5zM5 9c2.206 0 4-1.794 4-4S7.206 1 5 1 1 2.794 1 5s1.794 4 4 4zm9 3.5c0-1.378-1.122-2.5-2.5-2.5S9 11.122 9 12.5s1.122 2.5 2.5 2.5 2.5-1.122 2.5-2.5zm9 0c0-1.378-1.122-2.5-2.5-2.5S18 11.122 18 12.5s1.122 2.5 2.5 2.5 2.5-1.122 2.5-2.5zm-13 8a.5.5 0 1 0 1 0 .5.5 0 0 0-1 0zm2 0a.5.5 0 1 0 1 0 .5.5 0 0 0-1 0zm12 0c0 1.93-1.57 3.5-3.5 3.5a3.503 3.503 0 0 1-3.46-3.002c-.007.001-.013.005-.021.005l-.506.017h-.017a.5.5 0 0 1-.016-.999l.506-.017c.018-.002.035.006.052.007A3.503 3.503 0 0 1 20.5 17c1.93 0 3.5 1.57 3.5 3.5zm-1 0c0-1.378-1.122-2.5-2.5-2.5S18 19.122 18 20.5s1.122 2.5 2.5 2.5 2.5-1.122 2.5-2.5z"/>`,
  windows: `<path d="M2 4.6L10.5 3.3v8.2H2V4.6zm9.5-1.4L22 1.7v9.8h-10.5V3.2zM2 12.5h8.5v8.2L2 19.4v-6.9zm9.5 0H22v9.8l-10.5-1.5v-8.3z"/>`,
  linux: `<path d="M12.504 0c-.155 0-.315.008-.48.021-4.226.333-3.105 4.807-3.17 6.298-.076 1.092-.3 1.953-1.05 3.02-.885 1.051-2.127 2.75-2.716 4.521-.278.832-.41 1.684-.287 2.489a.424.424 0 00-.11.135c-.26.268-.45.6-.663.839-.199.199-.485.267-.797.4-.313.136-.658.269-.864.68-.09.189-.136.394-.132.602 0 .199.027.4.055.536.058.399.116.728.04.97-.249.68-.28 1.145-.106 1.484.174.334.535.47.94.601.81.2 1.91.135 2.774.6.926.466 1.866.67 2.616.47.526-.116.97-.464 1.208-.946.587-.003 1.23-.269 2.26-.334.699-.058 1.574.267 2.577.2.025.134.063.198.114.333l.003.003c.391.778 1.113 1.132 1.884 1.071.771-.06 1.592-.536 2.257-1.306.631-.765 1.683-1.084 2.378-1.503.348-.199.629-.469.649-.853.023-.4-.2-.811-.714-1.376v-.097l-.003-.003c-.17-.2-.25-.535-.338-.926-.085-.401-.182-.786-.492-1.046h-.003c-.059-.054-.123-.067-.188-.135a.357.357 0 00-.19-.064c.431-1.278.264-2.55-.173-3.694-.533-1.41-1.465-2.638-2.175-3.483-.796-1.005-1.576-1.957-1.56-3.368.026-2.152.236-6.133-3.544-6.139zm.529 3.405h.013c.213 0 .396.062.584.198.19.135.33.332.438.533.105.259.158.459.166.724 0-.02.006-.04.006-.06v.105a.086.086 0 01-.004-.021l-.004-.024a1.807 1.807 0 01-.15.706.953.953 0 01-.213.335.71.71 0 00-.088-.042c-.104-.045-.198-.064-.284-.133a1.312 1.312 0 00-.22-.066c.05-.06.146-.133.183-.198.053-.128.082-.264.088-.402v-.02a1.21 1.21 0 00-.061-.4c-.045-.134-.101-.2-.183-.333-.084-.066-.167-.132-.267-.132h-.016c-.093 0-.176.03-.262.132a.8.8 0 00-.205.334 1.18 1.18 0 00-.09.4v.019c.002.089.008.179.02.267-.193-.067-.438-.135-.607-.202a1.635 1.635 0 01-.018-.2v-.02a1.772 1.772 0 01.15-.768c.082-.22.232-.406.43-.533a.985.985 0 01.594-.2zm-2.962.059h.036c.142 0 .27.048.399.135.146.129.264.288.344.465.09.199.14.4.153.667v.004c.007.134.006.2-.002.266v.08c-.03.007-.056.018-.083.024-.152.055-.274.135-.393.2.012-.09.013-.18.003-.267v-.015c-.012-.133-.04-.2-.082-.333a.613.613 0 00-.166-.267.248.248 0 00-.183-.064h-.021c-.071.006-.13.04-.186.132a.552.552 0 00-.12.27.944.944 0 00-.023.33v.015c.012.135.037.2.08.334.046.134.098.2.166.268.01.009.02.018.034.024-.07.057-.117.07-.176.136a.304.304 0 01-.131.068 2.62 2.62 0 01-.275-.402 1.772 1.772 0 01-.155-.667 1.759 1.759 0 01.08-.668 1.43 1.43 0 01.283-.535c.128-.133.26-.2.418-.2zm1.37 1.706c.332 0 .733.065 1.216.399.293.2.523.269 1.052.468h.003c.255.136.405.266.478.399v-.131a.571.571 0 01.016.47c-.123.31-.516.643-1.063.842v.002c-.268.135-.501.333-.775.465-.276.135-.588.292-1.012.267a1.139 1.139 0 01-.448-.067 3.566 3.566 0 01-.322-.198c-.195-.135-.363-.332-.612-.465v-.005h-.005c-.4-.246-.616-.512-.686-.71-.07-.268-.005-.47.193-.6.224-.135.38-.271.483-.336.104-.074.143-.102.176-.131h.002v-.003c.169-.202.436-.47.839-.601.139-.036.294-.065.466-.065zm2.8 2.142c.358 1.417 1.196 3.475 1.735 4.473.286.534.855 1.659 1.102 3.024.156-.005.33.018.513.064.646-1.671-.546-3.467-1.089-3.966-.22-.2-.232-.335-.123-.335.59.534 1.365 1.572 1.646 2.757.13.535.16 1.104.021 1.67.067.028.135.06.205.067 1.032.534 1.413.938 1.23 1.537v-.043c-.06-.003-.12 0-.18 0h-.016c.151-.467-.182-.825-1.065-1.224-.915-.4-1.646-.336-1.77.465-.008.043-.013.066-.018.135-.068.023-.139.053-.209.064-.43.268-.662.669-.793 1.187-.13.533-.17 1.156-.205 1.869v.003c-.02.334-.17.838-.319 1.35-1.5 1.072-3.58 1.538-5.348.334a2.645 2.645 0 00-.402-.533 1.45 1.45 0 00-.275-.333c.182 0 .338-.03.465-.067a.615.615 0 00.314-.334c.108-.267 0-.697-.345-1.163-.345-.467-.931-.995-1.788-1.521-.63-.4-.986-.87-1.15-1.396-.165-.534-.143-1.085-.015-1.645.245-1.07.873-2.11 1.274-2.763.107-.065.037.135-.408.974-.396.751-1.14 2.497-.122 3.854a8.123 8.123 0 01.647-2.876c.564-1.278 1.743-3.504 1.836-5.268.048.036.217.135.289.202.218.133.38.333.59.465.21.201.477.335.876.335.039.003.075.006.11.006.412 0 .73-.134.997-.268.29-.134.52-.334.74-.4h.005c.467-.135.835-.402 1.044-.7zm2.185 8.958c.037.6.343 1.245.882 1.377.588.134 1.434-.333 1.791-.765l.211-.01c.315-.007.577.01.847.268l.003.003c.208.199.305.53.391.876.085.4.154.78.409 1.066.486.527.645.906.636 1.14l.003-.007v.018l-.003-.012c-.015.262-.185.396-.498.595-.63.401-1.746.712-2.457 1.57-.618.737-1.37 1.14-2.036 1.191-.664.053-1.237-.2-1.574-.898l-.005-.003c-.21-.4-.12-1.025.056-1.69.176-.668.428-1.344.463-1.897.037-.714.076-1.335.195-1.814.12-.465.308-.797.641-.984l.045-.022zm-10.814.049h.01c.053 0 .105.005.157.014.376.055.706.333 1.023.752l.91 1.664.003.003c.243.533.754 1.064 1.189 1.637.434.598.77 1.131.729 1.57v.006c-.057.744-.48 1.148-1.125 1.294-.645.135-1.52.002-2.395-.464-.968-.536-2.118-.469-2.857-.602-.369-.066-.61-.2-.723-.4-.11-.2-.113-.602.123-1.23v-.004l.002-.003c.117-.334.03-.752-.027-1.118-.055-.401-.083-.71.043-.94.16-.334.396-.4.69-.533.294-.135.64-.202.915-.47h.002v-.002c.256-.268.445-.601.668-.838.19-.201.38-.336.663-.336zm7.159-9.074c-.435.201-.945.535-1.488.535-.542 0-.97-.267-1.28-.466-.154-.134-.28-.268-.373-.335-.164-.134-.144-.333-.074-.333.109.016.129.134.199.2.096.066.215.2.36.333.292.2.68.467 1.167.467.485 0 1.053-.267 1.398-.466.195-.135.445-.334.648-.467.156-.136.149-.267.279-.267.128.016.034.134-.147.332a8.097 8.097 0 01-.69.468zm-1.082-1.583V5.64c-.006-.02.013-.042.029-.05.074-.043.18-.027.26.004.063 0 .16.067.15.135-.006.049-.085.066-.135.066-.055 0-.092-.043-.141-.068-.052-.018-.146-.008-.163-.065zm-.551 0c-.02.058-.113.049-.166.066-.047.025-.086.068-.14.068-.05 0-.13-.02-.136-.068-.01-.066.088-.133.15-.133.08-.031.184-.047.259-.005.019.009.036.03.03.05v.02h.003z"/>`,
};

const STACK = [
  { label: 'Go', icon: 'go', color: '#00ADD8' },
  { label: 'JavaScript', icon: 'javascript', color: '#F7DF1E' },
  { label: 'TypeScript', icon: 'typescript', color: '#3178C6' },
  { label: 'Python', icon: 'python', color: '#4B8BBE' },
  { label: 'Bash', icon: 'bash', color: '#4EAA25' },
  { label: 'Bun', icon: 'bun', color: '#FBF0DF' },
  { label: 'Git', icon: 'git', color: '#F05032' },
  { label: 'GitHub Actions', icon: 'githubactions', color: '#2088FF' },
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
  const iconScale = (iconSize / 24).toFixed(4);
  const chips = STACK.map(({ label, icon, color }) => ({ label, icon, color, width: Math.round(estimateWidth(label, chipFont, true) + 40) }));
  const chipsWidth = chips.reduce((sum, chip) => sum + chip.width, 0) + chipGap * (chips.length - 1);
  let chipX = (width - chipsWidth) / 2;
  const stackSvg = chips
    .map((chip) => {
      const x = chipX;
      chipX += chip.width + chipGap;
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
