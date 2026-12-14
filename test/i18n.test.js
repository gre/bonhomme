// The game's texts (game/src/i18n): every language has the keys and the {vars} of English; the page picks among
// the same languages as i18n.js; every key the code or the page uses exists; the page's English texts are the
// ones in en.js (the page reads the same before and after the texts are applied).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import en from '../game/src/i18n/en.js';
import { LANGS, lang, t } from '../game/src/i18n/i18n.js';
import { PERIOD_NAMES, periodWords } from '../game/src/local/period.js';
import { ALL_SHOP_ITEMS } from '../game/src/sim/items.js';
import { ITEMS } from '../game/src/sim/look.js';
import { HATS, HANDS } from '../game/src/local/outfit.js';

const root = path.join(import.meta.dirname, '..', 'game');
const TABLES = {};
for (const l of LANGS) TABLES[l] = (await import(`../game/src/i18n/${l}.js`)).default;
const vars = (s) => [...new Set([...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]))].sort();
/** The key exists, alone or as plural forms (key.one, key.other). */
const has = (table, k) => k in table || (`${k}.one` in table && `${k}.other` in table);

function files(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name !== 'vendor' && e.name !== 'i18n') files(p, out);
    } else if (e.name.endsWith('.js')) out.push(p);
  }
  return out;
}
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

/** The page's data-i18n* elements: key → English text (whitespace collapsed), and the keys of attributes. */
function pageTexts() {
  const out = [];
  for (const m of html.matchAll(/<(\w+)\s([^>]*?)>/g)) {
    const [, tag, attrs] = m;
    const A = Object.fromEntries([...attrs.matchAll(/([\w-]+)="([^"]*)"/g)].map((x) => [x[1], x[2]]));
    for (const pair of (A['data-i18n-attr'] || '').split(/\s+/).filter(Boolean)) {
      const [attr, key] = pair.split(':');
      out.push({ key, text: A[attr], where: `${tag}[${attr}]` });
    }
    const key = A['data-i18n'] || A['data-i18n-html'];
    if (key) {
      const rest = html.slice(m.index + m[0].length);
      const inner = rest.slice(0, rest.search(new RegExp(`</${tag}\\s*>`))); // the formatter may break « </small\n> »
      if (A['data-i18n']) assert.doesNotMatch(inner, /</, `data-i18n="${key}" holds markup: use data-i18n-html`);
      out.push({ key, text: inner.replace(/\s+/g, ' ').trim(), where: tag });
    }
  }
  return out;
}

test('every language has the keys of English, with the same {vars}', () => {
  assert.equal(LANGS[0], 'en');
  for (const [l, T] of Object.entries(TABLES)) {
    assert.deepEqual(Object.keys(T).sort(), Object.keys(en).sort(), `${l}: the keys of en`);
    for (const k of Object.keys(en)) {
      assert.ok(typeof T[k] === 'string' && T[k].length, `${l}: ${k} is empty`);
      assert.deepEqual(vars(T[k]), vars(en[k]), `${l}: {vars} of ${k}`);
    }
  }
});

test('the page picks among the languages of i18n.js, and preloads the one it picked', () => {
  const m = html.match(/const LANGS = (\[[^\]]*\]);/);
  assert.ok(m, 'index.html: no LANGS in its first script');
  assert.deepEqual(JSON.parse(m[1].replace(/'/g, '"')), LANGS);
  assert.ok(html.indexOf('const LANGS') < html.indexOf('<script type="module"'), 'the language is picked before the modules load');
  // the preload is the URL i18n.js imports (src/i18n/xx.js, from ./xx.js), as a module: one fetch, early
  const src = fs.readFileSync(path.join(root, 'src/i18n/i18n.js'), 'utf8');
  for (const l of LANGS.slice(1)) assert.ok(src.includes(`${l}: () => import('./${l}.js')`), `i18n.js: LOADERS.${l} imports ./${l}.js`);
  assert.ok(html.includes("pre.rel = 'modulepreload'") && html.includes('pre.href = `src/i18n/${l}.js`'), 'index.html modulepreloads src/i18n/<lang>.js');
});

test('without a page that picked one (Node, the Worker), the language is English', () => {
  assert.equal(lang, 'en');
  assert.equal(t('home.lang'), en['home.lang']);
});

test('the page: every data-i18n key exists, and its English text is the one in the page', () => {
  const texts = pageTexts();
  assert.ok(texts.length > 50);
  for (const { key, text, where } of texts) {
    assert.ok(key in en, `index.html ${where}: no key ${key}`);
    assert.equal(en[key], text, `index.html ${where}: ${key}`);
  }
});

test('every key the code asks for exists', () => {
  const missing = [];
  const namespaces = new Set(Object.keys(en).map((k) => k.split('.')[0]));
  for (const f of files(path.join(root, 'src'))) {
    const src = fs.readFileSync(f, 'utf8');
    // t('key') and t("key"); and any literal shaped like a key of a known namespace (ternaries, tables of keys)
    const keys = new Set([...src.matchAll(/\bt\(\s*['"]([^'"]+)['"]/g)].map((m) => m[1]));
    for (const m of src.matchAll(/['"`]([a-z][a-zA-Z]*(?:\.[a-zA-Z]+)+)['"`]/g))
      if (namespaces.has(m[1].split('.')[0]) && !/\.(js|css|png|svg|json)$/.test(m[1])) keys.add(m[1]);
    for (const k of keys) if (!has(en, k)) missing.push(`${path.relative(root, f)}: ${k}`);
  }
  assert.deepEqual(missing, []);
});

test('the keys made from names exist: periods, items, objects, scarves, quality levels', () => {
  const need = [];
  for (const p of PERIOD_NAMES) {
    for (const w of ['label', 'title', 'of', 'this', 'This', 'unitBest', 'localScore', 'board1', 'board2', 'local1', 'local2']) need.push(`period.${p}.${w}`);
    assert.ok(!periodWords(p).label.startsWith('period.'));
  }
  for (const it of ALL_SHOP_ITEMS) need.push(`item.${it.id}.name`, `item.${it.id}.short`);
  const objets = fs.readFileSync(path.join(root, 'src/ui/objects.js'), 'utf8');
  for (const [, id] of objets.matchAll(/^\s+(?:\{ )?id: '(\w+)'/gm)) need.push(`obj.${id}.name`, `obj.${id}.short`);
  for (const s of ITEMS.scarf) need.push(`scarf.${s.id}`);
  for (const id of HATS) need.push(`hat.${id}`);
  for (const id of HANDS) need.push(`arms.${id}`);
  for (const q of ['ultra', 'high', 'medium', 'low']) need.push(`quality.${q}`);
  for (const k of ['scarf', 'magnet', 'cocoa']) need.push(`power.${k}`);
  for (const k of ['offline', 'online', 'private']) need.push(`play.${k}`, `play.${k}.title`);
  for (const k of ['market', 'inn', 'cocoa', 'fair', 'bigMarket', 'ball', 'bakery', 'cocoaHere', 'hats', 'toys', 'elves', 'gifts'])
    need.push(`sign.${k}.top`, `sign.${k}.name`);
  for (const k of ['choc', 'pole', 'luge', 'atelier', 'patin']) need.push(`sign.arrow.${k}`);
  for (const l of LANGS) need.push(`lang.${l}`, `lang.${l}.title`);
  for (const h of ['left', 'right']) need.push(`touch.hand.${h}`);
  for (const z of ['s', 'm', 'l']) need.push(`touch.size.${z}`, `touch.size.${z}.title`);
  assert.deepEqual(
    need.filter((k) => !(k in en)),
    [],
  );
});
