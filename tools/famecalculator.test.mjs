import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
import {deathFame, needed, renderCharacters} from '../public/famecalculator/app.js';

const lifetime = {version: 1, completeness: 'complete', shots: 1200, projectile_hits: 700, kills: 340, god_kills: 50, cube_kills: 0, oryx_kills: 1, inventory_potion_used: true, ability_used: true, teleported: false, tiles: 1500000, level_assists: 12, qualified_quests: 80, realm_exits: ['pirate_cave', 'snake_pit']};
const dying = {id: 7, name: 'Synthetic<b>', class: 782, level: 20, lifetime, fire: {weapon: 'Fire <Dagger>', shots_per_second: 2}, death_fame: {base: 400, bonuses: [{name: 'Explorer', description: 'Uncovered more than 1,000,000 tiles', fame: 40}, {name: 'Accurate', description: 'Better than 25% accuracy (requires level 20)', fame: 44}], total: 484}};
const resurrected = {...dying, id: 8, name: 'Saved', class: 797, level: 3, lifetime: {...lifetime, completeness: 'known_only'}, fire: null, death_fame: null};
const body = {characters: [dying, resurrected]};
const headers = {'content-type': 'application/json', 'cache-control': 'no-store'};
const response = (value = JSON.stringify(body), options = {}) => new Response(value, {headers, ...options});
const submit = reply => deathFame('owner@example.test', 'synthetic-password', async () => reply);

test('death fame posts only credentials in a no-store request and renders cards, bonuses, totals and counters', async () => {
  const characters = await deathFame('owner@example.test', 'synthetic-password', async (url, request) => {
    assert.equal(url, '/api/account/death-fame');
    assert.deepEqual(JSON.parse(request.body), {email: 'owner@example.test', password: 'synthetic-password'});
    for (const [key, value] of Object.entries({method: 'POST', credentials: 'omit', mode: 'cors', cache: 'no-store', redirect: 'error'})) assert.equal(request[key], value);
    assert.ok(request.signal instanceof AbortSignal);
    return response();
  });
  assert.deepEqual(characters, body.characters);
  const html = renderCharacters(characters);
  assert.match(html, /<h2>Synthetic&lt;b&gt;<\/h2><p>Level 20 Wizard<\/p>/);
  assert.match(html, /<td>Base fame<\/td><td><\/td><td>400<\/td>/);
  assert.match(html, /<td>Explorer<\/td><td>Uncovered more than 1,000,000 tiles<\/td><td>\+40<\/td>/);
  assert.match(html, /Total if it died now<\/th><th>484<\/th>/);
  assert.match(html, /<dt>Shots hit<\/dt><dd>700<\/dd>/);
  assert.match(html, /<dt>Tiles uncovered<\/dt><dd>1,500,000<\/dd>/);
  assert.match(html, /<dt>Teleported<\/dt><dd>No<\/dd>/);
  assert.match(html, /<dt>Realm Portal dungeons completed<\/dt><dd>2 of 10<\/dd>/);
  assert.equal(renderCharacters(characters.slice(0, 1)).match(/<span class="done"/g).length, 2);
  assert.match(html, /title="Snake Pit \(completed\)"/);
  assert.match(html, /title="Ocean Trench \(not completed\)"/);
  assert.doesNotMatch(html, /style=/, 'the page CSP blocks inline styles');
  assert.match(html, /<h2>Saved<\/h2><p>Level 3 Warrior<\/p><p class="fame-note">Wearing a resurrection item: this character would not die\.<\/p>/);
  assert.equal(html.match(/<table>/g).length, 1);
  assert.equal(html.match(/counters started after/g).length, 1);
  assert.equal(renderCharacters([]), '<p>No living characters.</p>');
  await assert.rejects(deathFame('', 'x', () => {throw Error('must not fetch');}), /Enter your registered/);
});

test('missing ratio bonuses need the smallest count that strictly beats the threshold', () => {
  // 1500*100 = 2000*75 is not enough; one more hit is.
  assert.equal(needed(700, 1200, 75), 801n);
  assert.equal(needed(50, 340, 50), 241n);
  assert.equal(needed(0, 0, 25), 1n);
  assert.equal(needed(50, 340, 10), 0n);
  const html = renderCharacters([dying, {...dying, level: 19, fire: null}]);
  assert.match(html, /<h3>Missing bonuses<\/h3><ul class="missing"><li>Sharpshooter: ratio already enough<\/li><li>Sniper: 801 more hits \(about 7 min with Fire &lt;Dagger&gt;\)<\/li><li>Enemy of the Gods: ratio already enough<\/li><li>Slayer of the Gods: 241 more god kills<\/li><\/ul>/);
  assert.match(html, /<li>Sniper: 801 more hits; also requires level 20<\/li>/);
  assert.doesNotMatch(html, /<li>Accurate/);
  assert.doesNotMatch(renderCharacters([resurrected, {...dying, lifetime: {...lifetime, completeness: 'known_only'}}]), /Missing bonuses/);
});

test('error statuses show static instructions, never server text', async () => {
  const secret = 'owner@example.test synthetic-password';
  for (const [status, expected] of [[401, /incorrect.*guest account/], [409, /Leave the game on every device/], [403, /openrotmg.org\/famecalculator/], [429, /Too many attempts/], [500, /Try again later/]]) {
    await assert.rejects(submit(response(JSON.stringify({error: secret}), {status})), error => expected.test(error.message) && !error.message.includes(secret));
  }
  for (const value of ['<html>', '{}', '{"error":3}', '{"error":"x","extra":1}']) await assert.rejects(submit(response(value, {status: 401})), /invalid fame response/);
  await assert.rejects(deathFame('a@b.c', 'p', async () => {throw Error(secret);}), error => /connection/.test(error.message) && !error.message.includes(secret));
  await assert.rejects(deathFame('a@b.c', 'p', async () => {throw new DOMException(secret, 'TimeoutError');}), /timed out/);
});

test('any response shape mismatch is an explicit error, not a partial result', async () => {
  const character = changes => JSON.stringify({characters: [{...dying, ...changes}]});
  const fame = changes => character({death_fame: {...dying.death_fame, ...changes}});
  const life = changes => character({lifetime: {...lifetime, ...changes}});
  const {kills, ...missingKills} = lifetime;
  for (const value of ['broken', 'null', '[]', '{}', '{"characters":{}}', JSON.stringify({...body, extra: 1}),
    character({fire: undefined}), character({fire: {weapon: 'x'}}), character({fire: {weapon: '', shots_per_second: 1}}), character({fire: {weapon: 'x', shots_per_second: 0}}), character({fire: {weapon: 'x', shots_per_second: 1, extra: 1}}),
    character({class: 1}), character({level: 0}), character({level: 21}), character({name: ''}), character({id: -1}), character({extra: 1}),
    fame({total: 485}), fame({base: -1}), fame({bonuses: [{name: 'Explorer', description: 'x', fame: '40'}]}), fame({bonuses: [{name: 'Explorer', fame: 40}]}), character({death_fame: undefined}),
    life({version: 2}), life({completeness: 'partial'}), life({kills: 1.5}), life({teleported: 0}), life({realm_exits: ['moon']}), life({realm_exits: ['snake_pit', 'snake_pit']}), life({extra: 1}), character({lifetime: missingKills})]) {
    await assert.rejects(submit(response(value)), /invalid fame response/, value);
  }
  for (const changed of [{'content-type': 'text/html'}, {'cache-control': 'public'}, {'content-length': 'x'}, {'content-length': String(1024 * 1024 + 1)}]) {
    await assert.rejects(submit(response(undefined, {headers: {...headers, ...changed}})), /invalid fame response/);
  }
  await assert.rejects(submit(response(undefined, {status: 201})), /invalid fame response/);
  await assert.rejects(submit(response(JSON.stringify(body).padEnd(1024 * 1024 + 1))), /invalid fame response/);
});

test('page template wires the form, clears credentials and shows results or errors', async () => {
  const html = await readFile(new URL('../public/famecalculator/index.html', import.meta.url), 'utf8');
  const source = (await readFile(new URL('../public/famecalculator/app.js', import.meta.url), 'utf8')).replaceAll('export ', '');
  assert.match(html, /Shows what each living character would earn if it died right now\. Leave the game first\./);
  assert.match(html, /form-action 'none'/);
  assert.doesNotMatch(source, /localStorage|sessionStorage|console\.|URLSearchParams/);
  const elements = new Map([...html.matchAll(/id="([^"]+)"/g)].map(([, id]) => [id, {value: '', textContent: '', innerHTML: ''}]));
  let submitForm, finish;
  const button = {disabled: true};
  elements.get('fame-form').querySelector = () => button;
  elements.get('fame-form').addEventListener = (event, fn) => {submitForm = fn;};
  runInNewContext(source, {document: {querySelector: selector => elements.get(selector.slice(1))}, history: {replaceState() {}}, location: {pathname: '/famecalculator/'}, addEventListener() {}, Blob, Response, AbortSignal, OpenRotMGBackend: {fetch: () => new Promise(ok => finish = ok)}});
  for (const ok of [true, false]) {
    elements.get('email').value = 'owner@example.test'; elements.get('password').value = 'synthetic-password';
    const pending = submitForm({preventDefault() {}});
    assert.equal(elements.get('status').textContent, 'Calculating fame…');
    assert.equal(elements.get('password').value, '');
    finish(ok ? response() : response('{"error":"x"}', {status: 409}));
    await pending;
    assert.equal(button.disabled, false);
    assert.equal(elements.get('characters').innerHTML.includes('Total if it died now'), ok);
    assert.match(elements.get('status').textContent, ok ? /^$/ : /Leave the game/);
  }
});
