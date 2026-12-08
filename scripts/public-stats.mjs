/** Generate profile SVGs from public repository data and GitHub's profile calendar. */
import { mkdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const LOGIN = 'Jasynchronous';
const API = 'https://api.github.com';
const OUTPUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../assets/stats');
const COLORS = ['#15253B', '#144A62', '#15748B', '#30A9BF', '#89EEFF'];
const integer = (value, label) => {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(`Invalid ${label} returned by GitHub.`);
  return value;
};
const xml = (value) => String(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[char]));
const number = (value) => new Intl.NumberFormat('en-US').format(value);
const dayLabel = (value, short = false) => new Intl.DateTimeFormat('en-US', { month: 'short', day: short ? undefined : 'numeric', year: short ? undefined : 'numeric', timeZone: 'UTC' }).format(new Date(`${value}T12:00:00Z`));
const updatedLabel = () => new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Singapore' }).format(new Date());

function shell(title, description, width, height, content) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-labelledby="title description">
  <title id="title">${xml(title)}</title><desc id="description">${xml(description)}</desc>
  <defs><linearGradient id="surface" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#10182A"/><stop offset="1" stop-color="#080F20"/></linearGradient><linearGradient id="area" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#30A9BF" stop-opacity=".28"/><stop offset="1" stop-color="#30A9BF" stop-opacity="0"/></linearGradient></defs>
  <rect x="1" y="1" width="${width - 2}" height="${height - 2}" rx="20" fill="url(#surface)" stroke="#20324A"/>
  <style>@keyframes reveal{from{opacity:0;transform:translateY(5px)}to{opacity:1;transform:translateY(0)}}.motion{animation:reveal .7s ease-out both}@media(prefers-reduced-motion:reduce){.motion{animation:none}}</style>
  <g font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Arial,sans-serif" class="motion">${content}</g>
</svg>\n`;
}

async function request(endpoint, token, body) {
  const response = await fetch(`${API}${endpoint}`, {
    method: body ? 'POST' : 'GET',
    headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`, 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'Jasynchronous-public-profile-stats', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(30000),
  });
  let result;
  try { result = await response.json(); } catch { throw new Error(`GitHub returned an unreadable response (${response.status}).`); }
  if (!response.ok) throw new Error(`GitHub ${endpoint.split('?')[0]} returned ${response.status}: ${String(result.message || response.statusText).replace(/[\r\n]/g, ' ').slice(0, 180)}`);
  if (result.errors?.length) throw new Error(`GitHub calendar query failed: ${result.errors.map((error) => String(error.message).replace(/[\r\n]/g, ' ').slice(0, 180)).join('; ')}`);
  return result;
}

async function publicRepositories(token) {
  const repos = [];
  for (let page = 1; ; page++) {
    const batch = await request(`/users/${LOGIN}/repos?per_page=100&type=owner&page=${page}`, token);
    if (!Array.isArray(batch)) throw new Error('GitHub did not return a repository list.');
    for (const repo of batch) {
      if (repo.private === false && repo.owner?.login?.toLowerCase() === LOGIN.toLowerCase()) {
        integer(repo.stargazers_count, 'repository star count');
        repos.push(repo);
      }
    }
    if (batch.length < 100) return repos;
    if (page >= 100) throw new Error('Repository pagination limit reached; refusing to publish incomplete statistics.');
  }
}

function validateCalendar(calendar) {
  if (!calendar || !Array.isArray(calendar.weeks) || calendar.weeks.length < 45 || calendar.weeks.length > 60) throw new Error('GitHub did not return a complete contribution calendar.');
  integer(calendar.totalContributions, 'contribution total');
  const days = [];
  const seen = new Set();
  for (const week of calendar.weeks) {
    if (!Array.isArray(week.contributionDays) || week.contributionDays.length < 1 || week.contributionDays.length > 7) throw new Error('Invalid contribution week.');
    for (const day of week.contributionDays) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day.date || '') || !Number.isFinite(Date.parse(`${day.date}T00:00:00Z`)) || new Date(`${day.date}T00:00:00Z`).toISOString().slice(0, 10) !== day.date || seen.has(day.date)) throw new Error('Invalid or duplicate contribution date.');
      integer(day.contributionCount, 'daily contribution count');
      seen.add(day.date);
      days.push(day);
    }
  }
  days.sort((a, b) => a.date.localeCompare(b.date));
  if (days.length < 350 || days.length > 380) throw new Error('Contribution calendar does not cover a full year.');
  for (let index = 1; index < days.length; index++) {
    if (Date.parse(days[index].date) - Date.parse(days[index - 1].date) !== 86400000) throw new Error('Contribution calendar has missing days.');
  }
  if (days.reduce((sum, day) => sum + day.contributionCount, 0) !== calendar.totalContributions) throw new Error('Contribution calendar total does not match its daily data.');
  return { ...calendar, days };
}

async function publicCalendar() {
  const end = new Date();
  const endDate = end.toISOString().slice(0, 10);
  const startDate = new Date(Date.parse(endDate) - 364 * 86400000).toISOString().slice(0, 10);
  const days = new Map();
  for (let year = Number(startDate.slice(0, 4)); year <= Number(endDate.slice(0, 4)); year++) {
    const response = await fetch(`https://github.com/users/${LOGIN}/contributions?from=${year}-01-01&to=${year}-12-31`, { headers: { 'User-Agent': 'Jasynchronous-public-profile-stats' }, signal: AbortSignal.timeout(30000) });
    if (!response.ok) throw new Error(`Public contribution calendar returned ${response.status}.`);
    const html = await response.text();
    const tips = new Map();
    for (const match of html.matchAll(/<tool-tip\b([^>]*)>([\s\S]*?)<\/tool-tip>/gi)) {
      const target = match[1].match(/\bfor="([^"]+)"/)?.[1];
      const label = match[2].replace(/<[^>]*>/g, '').trim();
      const count = label.match(/^(No|[\d,]+) contributions?\b/i)?.[1];
      if (target && count) tips.set(target, count.toLowerCase() === 'no' ? 0 : integer(Number(count.replaceAll(',', '')), 'public tooltip contribution count'));
    }
    for (const match of html.matchAll(/<td\b([^>]*\bdata-date="[^"]+"[^>]*)>/gi)) {
      const date = match[1].match(/\bdata-date="([^"]+)"/)?.[1];
      const id = match[1].match(/\bid="([^"]+)"/)?.[1];
      if (!date || date < startDate || date > endDate) continue;
      if (!tips.has(id)) throw new Error(`Public calendar has no exact-count tooltip for ${date}.`);
      days.set(date, { date, contributionCount: tips.get(id) });
    }
  }
  const sorted = [...days.values()].sort((a, b) => a.date.localeCompare(b.date));
  if (sorted.length !== 365 || sorted[0]?.date !== startDate || sorted.at(-1)?.date !== endDate) throw new Error('Public calendar did not supply exact counts for the complete requested year.');
  const weeks = [];
  for (const day of sorted) {
    if (!weeks.length || new Date(`${day.date}T12:00:00Z`).getUTCDay() === 0) weeks.push({ contributionDays: [] });
    weeks.at(-1).contributionDays.push(day);
  }
  return validateCalendar({ totalContributions: sorted.reduce((sum, day) => sum + day.contributionCount, 0), weeks });
}

async function calendarData(token, query) {
  try {
    const graph = await request('/graphql', token, { query, variables: { login: LOGIN } });
    return validateCalendar(graph.data?.user?.contributionsCollection?.contributionCalendar);
  } catch (error) {
    console.warn(`Narrow calendar query unavailable; checking exact public calendar tooltips. ${error.message}`);
    return publicCalendar();
  }
}

async function sampledCommits(repos, token) {
  const since = new Date(Date.now() - 90 * 86400000).toISOString();
  const buckets = Array(24).fill(0);
  const hourFormat = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hourCycle: 'h23', timeZone: 'Asia/Singapore' });
  let total = 0;
  let cappedRepos = 0;
  const owned = repos.filter((repo) => !repo.fork);
  for (const repo of owned) {
    let commits;
    try { commits = await request(`/repos/${LOGIN}/${encodeURIComponent(repo.name)}/commits?author=${LOGIN}&per_page=100&since=${encodeURIComponent(since)}`, token); }
    catch (error) {
      // GitHub returns 409 for an empty repository, which has no commits to sample.
      if (error.message.includes('returned 409:')) continue;
      throw error;
    }
    if (!Array.isArray(commits)) throw new Error('GitHub did not return a public commit sample.');
    if (commits.length === 100) cappedRepos++;
    const seen = new Set();
    for (const commit of commits) {
      if (typeof commit.sha !== 'string' || seen.has(commit.sha)) continue;
      const date = new Date(commit.commit?.author?.date);
      if (!Number.isFinite(date.getTime())) throw new Error('GitHub returned an invalid commit timestamp.');
      seen.add(commit.sha);
      buckets[Number(hourFormat.format(date))]++;
      total++;
    }
  }
  return { buckets, total, cappedRepos, repoCount: owned.length, since };
}

function languagesSvg(repos) {
  const counts = new Map();
  for (const repo of repos.filter((entry) => !entry.fork)) {
    const language = typeof repo.language === 'string' && repo.language ? repo.language : 'Not specified';
    counts.set(language, (counts.get(language) || 0) + 1);
  }
  const sorted = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const rows = sorted.slice(0, 5);
  if (sorted.length > 5) rows.push(['Other', sorted.slice(5).reduce((sum, [, count]) => sum + count, 0)]);
  const max = Math.max(...rows.map(([, count]) => count), 1);
  const palette = ['#89EEFF', '#5DBBEB', '#7785FA', '#A78BFA', '#45C9BD', '#9CB1CC'];
  let content = '<text x="24" y="32" fill="#89EEFF" font-size="11" font-weight="700" letter-spacing="1.4">PUBLIC CODE / LANGUAGES</text><text x="24" y="65" fill="#F1F7FF" font-size="22" font-weight="650">The tools behind the builds.</text><text x="24" y="88" fill="#9CB1CC" font-size="12">Repositories by primary language</text>';
  rows.forEach(([language, count], index) => {
    const y = 122 + index * 27;
    const label = language.length > 23 ? `${language.slice(0, 22)}…` : language;
    content += `<text x="24" y="${y}" fill="#B8C9DF" font-size="12">${xml(label)}</text><rect x="177" y="${y - 10}" width="${(count / max * 197).toFixed(1)}" height="12" rx="4" fill="${palette[index]}"><title>${xml(language)}: ${count} repositories</title></rect><text x="411" y="${y}" fill="#F1F7FF" font-size="12" text-anchor="end">${count}</text>`;
  });
  if (!rows.length) content += '<text x="24" y="150" fill="#B8C9DF" font-size="13">No public primary-language data.</text>';
  content += `<text x="24" y="300" fill="#8FA5C1" font-size="10">Owned public repos · Forks excluded · ${xml(updatedLabel())}</text>`;
  return shell(`${LOGIN} public repository primary languages`, 'Counts of owned public nonfork repositories by the primary language reported by GitHub. This is repository count, not lines of code or proficiency. ' + sorted.map(([language, count]) => `${language}: ${count}`).join('. '), 440, 320, content);
}

function codingRhythmSvg(sample) {
  const max = Math.max(...sample.buckets, 1);
  const x = 28, y = 118, width = 384, height = 128, step = width / 24;
  let content = '<text x="24" y="32" fill="#89EEFF" font-size="11" font-weight="700" letter-spacing="1.4">PUBLIC COMMITS / RHYTHM</text><text x="24" y="65" fill="#F1F7FF" font-size="22" font-weight="650">When ideas become commits.</text><text x="24" y="88" fill="#9CB1CC" font-size="12">Sampled recent author commits · Singapore time</text>';
  for (let line = 0; line < 3; line++) content += `<path d="M${x} ${y + line * height / 2}H${x + width}" stroke="#24374C" stroke-dasharray="3 5"/>`;
  sample.buckets.forEach((count, hour) => {
    const barHeight = count / max * height;
    if (count) content += `<rect x="${x + hour * step + 2}" y="${y + height - barHeight}" width="${step - 4}" height="${barHeight}" rx="3" fill="${hour % 2 ? '#5DBBEB' : '#89EEFF'}"><title>${String(hour).padStart(2, '0')}:00–${String(hour).padStart(2, '0')}:59 SGT: ${count} sampled commits</title></rect>`;
  });
  if (!sample.total) content += '<text x="220" y="184" fill="#B8C9DF" font-size="13" text-anchor="middle">No commits in this public sample.</text>';
  for (const hour of [0, 6, 12, 18, 23]) content += `<text x="${x + hour * step + step / 2}" y="265" fill="#8FA5C1" font-size="10" text-anchor="middle">${String(hour).padStart(2, '0')}</text>`;
  content += `<text x="24" y="294" fill="#A6B8CF" font-size="11">${number(sample.total)} sampled · Last 90 days · Up to 100 / repo</text><text x="24" y="312" fill="#8FA5C1" font-size="10">Owned nonfork public repos · Default-branch history only</text>`;
  return shell(`${LOGIN} sampled public commit hours`, `${sample.total} public author commits sampled from the last 90 days, up to 100 commits per owned nonfork repository, default-branch history only. Hours are Asia/Singapore. This is not a complete work-hours record. ` + sample.buckets.map((count, hour) => `${hour}:00: ${count}`).join('. '), 440, 332, content);
}

function overviewSvg(user, repos, calendar) {
  const owned = repos.filter((repo) => !repo.fork);
  const stars = owned.reduce((sum, repo) => sum + repo.stargazers_count, 0);
  const activeDays = calendar.days.filter((day) => day.contributionCount > 0).length;
  const metrics = [
    [repos.length, 'PUBLIC REPOS', 'Owned public repositories'],
    [stars, 'REPO STARS', 'Across original public repos'],
    [user.followers, 'FOLLOWERS', 'Public GitHub followers'],
    [calendar.totalContributions, 'CONTRIBUTIONS', 'GitHub profile calendar'],
    [activeDays, 'ACTIVE DAYS', 'Days with a contribution'],
  ];
  let content = `<text x="34" y="42" fill="#89EEFF" font-size="12" font-weight="700" letter-spacing="2">PUBLIC PROFILE / LIVE DATA</text><text x="34" y="78" fill="#F1F7FF" font-size="27" font-weight="650">Building, one commit at a time.</text><text x="34" y="104" fill="#9CB1CC" font-size="13">${xml(LOGIN)} · ${xml(dayLabel(calendar.days[0].date))} – ${xml(dayLabel(calendar.days.at(-1).date))}</text>`;
  metrics.forEach(([value, label, detail], index) => {
    const tileWidth = index < 3 ? 268 : 410;
    const x = index < 3 ? 34 + index * 284 : 34 + (index - 3) * 426;
    const y = 132 + Math.floor(index / 3) * 120;
    content += `<rect x="${x}" y="${y}" width="${tileWidth}" height="104" rx="12" fill="#101D30" stroke="#243950"/><text x="${x + 18}" y="${y + 24}" fill="#9CB1CC" font-size="11" font-weight="600" letter-spacing="1">${xml(label)}</text><text x="${x + 18}" y="${y + 61}" fill="#89EEFF" font-size="31" font-weight="700">${number(value)}</text><text x="${x + 18}" y="${y + 85}" fill="#A6B8CF" font-size="11">${xml(detail)}</text>`;
  });
  content += `<text x="34" y="392" fill="#8FA5C1" font-size="11">Repositories: public data only. Calendar follows GitHub profile visibility.</text><text x="870" y="392" text-anchor="end" fill="#8FA5C1" font-size="11">Updated ${xml(updatedLabel())}</text>`;
  return shell(`${LOGIN} public GitHub overview`, metrics.map(([value, label]) => `${label}: ${number(value)}`).join('. ') + '. Repository statistics exclude private repositories. Calendar is the GitHub profile contribution calendar.', 906, 416, content);
}

function activitySvg(calendar) {
  const weeks = calendar.weeks;
  const maxDay = Math.max(...calendar.days.map((day) => day.contributionCount), 1);
  const totals = weeks.map((week) => week.contributionDays.reduce((sum, day) => sum + day.contributionCount, 0));
  const maxWeek = Math.max(...totals, 1);
  const range = `${dayLabel(calendar.days[0].date)} – ${dayLabel(calendar.days.at(-1).date)}`;
  const mostActive = Math.max(...calendar.days.map((day) => day.contributionCount));
  let content = `<text x="34" y="42" fill="#89EEFF" font-size="12" font-weight="700" letter-spacing="2">ACTIVITY / THE LAST YEAR</text><text x="34" y="80" fill="#F1F7FF" font-size="28" font-weight="650">${number(calendar.totalContributions)} contributions</text><text x="34" y="106" fill="#9CB1CC" font-size="13">${xml(range)} · ${number(mostActive)} on the busiest day</text><text x="34" y="148" fill="#A6B8CF" font-size="12" font-weight="600">WEEKLY ACTIVITY</text>`;
  const plot = { x: 48, y: 174, w: 810, h: 108 };
  for (let line = 0; line < 3; line++) {
    const y = plot.y + line * plot.h / 2;
    content += `<path d="M${plot.x} ${y}H${plot.x + plot.w}" stroke="#24374C" stroke-dasharray="3 6"/>`;
  }
  const points = totals.map((total, index) => [plot.x + index * plot.w / (totals.length - 1), plot.y + plot.h - total / maxWeek * plot.h]);
  const linePath = points.map(([x, y], index) => `${index ? 'L' : 'M'}${x.toFixed(2)} ${y.toFixed(2)}`).join(' ');
  const areaPath = `${linePath} L${plot.x + plot.w} ${plot.y + plot.h} L${plot.x} ${plot.y + plot.h}Z`;
  content += `<path d="${areaPath}" fill="url(#area)"/><path d="${linePath}" stroke="#89EEFF" stroke-width="2.5" stroke-linejoin="round" fill="none"/><text x="${plot.x}" y="306" fill="#8FA5C1" font-size="11">${xml(dayLabel(calendar.days[0].date))}</text><text x="${plot.x + plot.w}" y="306" text-anchor="end" fill="#8FA5C1" font-size="11">${xml(dayLabel(calendar.days.at(-1).date))}</text><text x="34" y="346" fill="#A6B8CF" font-size="12" font-weight="600">DAILY CONTRIBUTIONS</text>`;
  const heat = { x: 74, y: 382, cell: 12, step: 15 };
  let previousMonth = '';
  weeks.forEach((week, column) => {
    const first = week.contributionDays[0].date;
    const month = first.slice(0, 7);
    if (month !== previousMonth && column < weeks.length - 1) {
      content += `<text x="${heat.x + column * heat.step}" y="370" fill="#8FA5C1" font-size="10">${xml(dayLabel(first, true))}</text>`;
      previousMonth = month;
    }
    week.contributionDays.forEach((day) => {
      const row = new Date(`${day.date}T12:00:00Z`).getUTCDay();
      const level = day.contributionCount === 0 ? 0 : Math.min(4, Math.max(1, Math.ceil(day.contributionCount / maxDay * 4)));
      content += `<rect x="${heat.x + column * heat.step}" y="${heat.y + row * heat.step}" width="${heat.cell}" height="${heat.cell}" rx="3" fill="${COLORS[level]}"><title>${xml(dayLabel(day.date))}: ${number(day.contributionCount)} contribution${day.contributionCount === 1 ? '' : 's'}</title></rect>`;
    });
  });
  for (const [row, label] of [[1, 'Mon'], [3, 'Wed'], [5, 'Fri']]) content += `<text x="36" y="${heat.y + row * heat.step + 10}" fill="#8FA5C1" font-size="10">${label}</text>`;
  content += `<text x="34" y="520" fill="#8FA5C1" font-size="11">GitHub profile calendar · Updated ${xml(updatedLabel())}</text><text x="700" y="520" fill="#8FA5C1" font-size="10">Less</text>`;
  COLORS.forEach((color, index) => { content += `<rect x="${732 + index * 17}" y="509" width="12" height="12" rx="3" fill="${color}"/>`; });
  content += '<text x="825" y="520" fill="#8FA5C1" font-size="10">More</text>';
  return shell(`${LOGIN} GitHub contribution activity`, `${number(calendar.totalContributions)} profile contributions from ${range}. Weekly line chart and daily heatmap; each day includes a contribution count. Calendar follows GitHub profile visibility.`, 906, 546, content);
}

export async function main() {
  const token = process.env.GITHUB_TOKEN;
  if (!token) throw new Error('GITHUB_TOKEN is required. Run this script in the GitHub Actions workflow; no personal access token is needed.');
  const query = 'query($login:String!){user(login:$login){contributionsCollection{contributionCalendar{totalContributions weeks{contributionDays{date contributionCount}}}}}}';
  const [user, repos, calendar] = await Promise.all([
    request(`/users/${LOGIN}`, token), publicRepositories(token),
    calendarData(token, query),
  ]);
  if (user.login?.toLowerCase() !== LOGIN.toLowerCase()) throw new Error('GitHub returned a different profile.');
  integer(user.followers, 'follower count');
  const sample = await sampledCommits(repos, token);
  const output = [['overview.svg', overviewSvg(user, repos, calendar)], ['activity.svg', activitySvg(calendar)], ['languages.svg', languagesSvg(repos)], ['coding-rhythm.svg', codingRhythmSvg(sample)]];
  await mkdir(OUTPUT, { recursive: true });
  // Validate every upstream response before replacing either previous good image.
  for (const [filename, svg] of output) await writeFile(path.join(OUTPUT, `${filename}.tmp`), svg, 'utf8');
  for (const [filename] of output) await rename(path.join(OUTPUT, `${filename}.tmp`), path.join(OUTPUT, filename));
  console.log(`Generated four SVGs for ${LOGIN} from ${repos.length} public repositories, ${calendar.days.length} exact-count calendar days, and ${sample.total} sampled public commits (${sample.cappedRepos} repositories reached the 100-commit sample limit).`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((error) => { console.error(`Public profile statistics failed: ${error.message}`); process.exitCode = 1; });
}
