const MAX_BYTES = 1024 * 1024;
class FameError extends Error {}
const invalid = () => new FameError('The server returned an invalid fame response. Nothing is shown.');
const messages = {
  401: 'Email or password is incorrect. Use a registered game account, not a guest account.',
  409: 'Leave the game on every device and wait a few seconds for your character to finish saving, then try again.',
  403: 'Open https://openrotmg.org/famecalculator/ and try again from that page.',
  429: 'Too many attempts. Wait a little before trying again.'
};
const classes = {768:'Rogue',775:'Archer',782:'Wizard',784:'Priest',797:'Warrior',798:'Knight',799:'Paladin',800:'Assassin',801:'Necromancer',802:'Huntress',803:'Mystic',804:'Trickster',805:'Sorcerer'};
const counters = {shots: 'Shots fired', projectile_hits: 'Shots hit', kills: 'Kills', god_kills: 'God kills', cube_kills: 'Cube kills', oryx_kills: 'Oryx kills', tiles: 'Tiles uncovered', level_assists: 'Levels helped party gain', qualified_quests: 'Quests completed'};
const flags = {inventory_potion_used: 'Drank a potion from inventory', ability_used: 'Used an ability', teleported: 'Teleported'};
// Order matches portals.png, cut from the 123.5.1 client's portal textures.
const portals = {pirate_cave: 'Pirate Cave', spider_den: 'Spider Den', forbidden_jungle: 'Forbidden Jungle', snake_pit: 'Snake Pit', sprite_world: 'Sprite World', undead_lair: 'Undead Lair', abyss_of_demons: 'Abyss of Demons', tomb_of_the_ancients: 'Tomb of the Ancients', ocean_trench: 'Ocean Trench', manor_of_the_immortals: 'Manor of the Immortals'};
const dungeons = Object.keys(portals);
const count = n => Number.isSafeInteger(n) && n >= 0;
const keys = (object, expected) => object && typeof object === 'object' && !Array.isArray(object) && Object.keys(object).sort().join() === [...expected].sort().join();
const text = (s, max) => typeof s === 'string' && s.length > 0 && s.length <= max;
function validLifetime(l) {
  return keys(l, ['version', 'completeness', 'realm_exits', ...Object.keys(counters), ...Object.keys(flags)]) && l.version === 1 &&
    ['complete', 'known_only'].includes(l.completeness) && Object.keys(counters).every(k => count(l[k])) &&
    Object.keys(flags).every(k => typeof l[k] === 'boolean') && Array.isArray(l.realm_exits) &&
    new Set(l.realm_exits).size === l.realm_exits.length && l.realm_exits.every(d => dungeons.includes(d));
}
function validFame(f) {
  return f === null || (keys(f, ['base', 'bonuses', 'total']) && count(f.base) && count(f.total) && Array.isArray(f.bonuses) &&
    f.bonuses.every(b => keys(b, ['name', 'description', 'fame']) && text(b.name, 80) && text(b.description, 200) && count(b.fame)) &&
    f.bonuses.reduce((sum, b) => sum + b.fame, f.base) === f.total);
}
const validFire = f => f === null || (keys(f, ['weapon', 'shots_per_second']) && text(f.weapon, 80) && Number.isFinite(f.shots_per_second) && f.shots_per_second > 0);
// Bonus rules from the server's death_awards.rs: hits*100 > shots*t and god_kills*100 > kills*t, both at level 20.
const ratioBonuses = [['Accurate', 'projectile_hits', 'shots', 25], ['Sharpshooter', 'projectile_hits', 'shots', 50], ['Sniper', 'projectile_hits', 'shots', 75], ['Enemy of the Gods', 'god_kills', 'kills', 10], ['Slayer of the Gods', 'god_kills', 'kills', 50]];
// Smallest N with (part+N)*100 > (whole+N)*percent; each extra success also adds to the whole.
export const needed = (part, whole, percent) => {
  const deficit = BigInt(whole) * BigInt(percent) - BigInt(part) * 100n;
  return deficit < 0n ? 0n : deficit / BigInt(100 - percent) + 1n;
};
const duration = s => s < 60 ? `${Math.ceil(s)} s` : s < 3600 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} h`;
async function readBounded(response, limit) {
  const length = response.headers.get('content-length');
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > limit)) {
    await response.body?.cancel();
    throw invalid();
  }
  if (!response.body) throw invalid();
  const reader = response.body.getReader(), chunks = [];
  let size = 0, complete = false;
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) {complete = true; break;}
      size += value.byteLength;
      if (size > limit) throw invalid();
      chunks.push(value);
    }
  } finally {
    if (!complete) await reader.cancel();
    reader.releaseLock();
  }
  return new Blob(chunks).text();
}
export async function deathFame(email, password, fetchImpl = globalThis.OpenRotMGBackend.fetch) {
  try {
    if (typeof email !== 'string' || !email || typeof password !== 'string' || !password) {
      throw new FameError('Enter your registered game email and password.');
    }
    const pending = fetchImpl('/api/account/death-fame', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({email, password}), credentials: 'omit', mode: 'cors', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(25000)});
    email = password = '';
    const response = await pending;
    if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(response.headers.get('content-type') ?? '') ||
        !/(?:^|,)\s*no-store\s*(?:,|$)/i.test(response.headers.get('cache-control') ?? '')) {
      await response.body?.cancel();
      throw invalid();
    }
    const body = await readBounded(response, response.ok ? MAX_BYTES : 4096);
    let result;
    try {result = JSON.parse(body);} catch {throw invalid();}
    if (!response.ok) {
      if (!keys(result, ['error']) || typeof result.error !== 'string') throw invalid();
      throw new FameError(messages[response.status] ?? (response.status >= 500 ? 'The server could not calculate fame. Try again later.' : 'The request was rejected. Check your account details and try again.'));
    }
    if (response.status !== 200 || !keys(result, ['characters']) || !Array.isArray(result.characters) ||
        !result.characters.every(c => keys(c, ['id', 'name', 'class', 'level', 'lifetime', 'fire', 'death_fame']) && count(c.id) &&
          text(c.name, 80) && Object.hasOwn(classes, c.class) && Number.isSafeInteger(c.level) && c.level >= 1 && c.level <= 20 &&
          validLifetime(c.lifetime) && validFire(c.fire) && validFame(c.death_fame))) throw invalid();
    return result.characters;
  } catch (error) {
    if (error instanceof FameError) throw error;
    throw new FameError(error?.name === 'TimeoutError' || error?.name === 'AbortError'
      ? 'The request timed out. Try again.'
      : 'Fame could not be calculated. Check your connection and try again.');
  }
}
const escape = s => String(s).replace(/[&<>"]/g, c => `&${{'&': 'amp', '<': 'lt', '>': 'gt', '"': 'quot'}[c]};`);
const number = n => n.toLocaleString('en-US');
export function renderCharacters(characters) {
  if (!characters.length) return '<p>No living characters.</p>';
  return characters.map(c => {
    const l = c.lifetime, f = c.death_fame;
    const fame = f === null ? '<p class="fame-note">Wearing a resurrection item: this character would not die.</p>'
      : `<table><thead><tr><th>Bonus</th><th>Description</th><th>Fame</th></tr></thead><tbody><tr><td>Base fame</td><td></td><td>${number(f.base)}</td></tr>${f.bonuses.map(b => `<tr><td>${escape(b.name)}</td><td>${escape(b.description)}</td><td>+${number(b.fame)}</td></tr>`).join('')}</tbody><tfoot><tr><th colspan="2">Total if it died now</th><th>${number(f.total)}</th></tr></tfoot></table>`;
    // Incomplete counters can never earn these bonuses, and a resurrection item means no death receipt.
    const missing = f === null || l.completeness !== 'complete' ? [] : ratioBonuses.filter(([name]) => !f.bonuses.some(b => b.name === name)).map(([name, part, whole, percent]) => {
      const n = needed(l[part], l[whole], percent), hits = part === 'projectile_hits';
      const time = hits && n > 0n && c.fire !== null ? ` (about ${duration(Number(n) / c.fire.shots_per_second)} with ${escape(c.fire.weapon)})` : '';
      return `<li>${name}: ${n > 0n ? `${number(n)} more ${hits ? 'hits' : 'god kills'}${time}` : 'ratio already enough'}${c.level < 20 ? '; also requires level 20' : ''}</li>`;
    });
    const stats = [...Object.entries(counters).map(([k, label]) => [label, number(l[k])]), ...Object.entries(flags).map(([k, label]) => [label, l[k] ? 'Yes' : 'No']), ['Realm Portal dungeons completed', `${l.realm_exits.length} of ${dungeons.length}`]];
    return `<section class="fame-card"><h2>${escape(c.name)}</h2><p>Level ${c.level} ${classes[c.class]}</p>${fame}${missing.length ? `<h3>Missing bonuses</h3><ul class="missing">${missing.join('')}</ul>` : ''}<dl>${stats.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl><p class="portals">${dungeons.map(d => `<span class="${l.realm_exits.includes(d) ? 'done' : ''}" title="${portals[d]}${l.realm_exits.includes(d) ? ' (completed)' : ' (not completed)'}"></span>`).join('')}</p>${l.completeness === 'known_only' ? '<p class="fame-note">These counters started after this character was made.</p>' : ''}</section>`;
  }).join('');
}
function start() {
  history.replaceState(null, '', location.pathname);
  const form = document.querySelector('#fame-form'), email = document.querySelector('#email'), password = document.querySelector('#password'), button = form.querySelector('button'), status = document.querySelector('#status'), results = document.querySelector('#characters');
  const clear = () => {email.value = ''; password.value = '';};
  clear();
  addEventListener('pagehide', clear);
  addEventListener('pageshow', clear);
  button.disabled = false;
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (button.disabled) return;
    button.disabled = true;
    results.innerHTML = '';
    status.textContent = 'Calculating fame…';
    const pending = deathFame(email.value, password.value);
    clear();
    try {
      results.innerHTML = renderCharacters(await pending);
      status.textContent = '';
    } catch (error) {status.textContent = error.message;}
    finally {clear(); button.disabled = false;}
  });
}
if (typeof document !== 'undefined') start();
