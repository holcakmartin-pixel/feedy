/* Rybářský rádce – sestavení katalogu | mojeprivlac.cz | Martin Holčák
 * Spouští se v GitHub Actions: stáhne veřejné XML feedy e-shopu a uloží katalog pro rádce.
 *  - Heureka feed: název, cena, obrázek, parametry, DELIVERY_DATE (0 = skladem na našem skladě)
 *  - Google feed: kategorie e-shopu (product_type) pro kvíz (Přívlač / Kaprařina / Plavaná…)
 *  - Export produktů v kategorii TROUT AREA (tajný odkaz v proměnné TROUT_EXPORT_URL, nepovinné):
 *    označí nástrahy, které jsou zařazené i v Trout Area
 * Když e-shop feed nevydá ani po opakování, ponechá se předchozí zveřejněný katalog.
 * Výstup (malé soubory, aby se zákazníkovi stahovalo jen to nutné):
 *  - <out>/index.json   hledací index: [název, cena, skladem, kategorie#, cílové ryby, značka#, trout area 0/1]
 *  - <out>/d/<n>.json   detaily po 1000 produktech: [url, obrázek, dodací lhůta]
 * Použití: node build-katalog.mjs public/radce */
import fs from 'fs';

const SHOP = 'https://www.mojeprivlac.cz';
const OUT = process.argv[2] || 'radce';
const SHARD = 1000;
const IMG = 'https://cdn.myshoptet.com/usr/www.mojeprivlac.cz/user/shop/';

const dec = s => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/<[^>]+>/g, ' ')
  .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'")
  .replace(/\s+/g, ' ').trim();
const tag = (b, n) => { const m = b.match(new RegExp('<' + n + '>([\\s\\S]*?)</' + n + '>')); return m ? dec(m[1]) : ''; };

const PREV = 'https://holcakmartin-pixel.github.io/feedy/radce';
const UA = { 'User-Agent': 'Mozilla/5.0 (compatible; mojeprivlac-radce/1.0)' };
const sleep = ms => new Promise(r => setTimeout(r, ms));

// stažení s opakováním (e-shop občas krátce odmítne požadavek)
async function load(url) {
  let err;
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(url, { headers: UA });
      if (r.ok) return r;
      err = new Error(url.replace(/\?.*$/, '') + ' ' + r.status);
    } catch (e) { err = e; }
    await sleep(10000 * (i + 1));
  }
  throw err;
}
const get = async path => (await load(SHOP + path)).text();

try {
  await build();
} catch (e) {
  // záloha: ponechat naposledy zveřejněný katalog, aby rádce nepřišel o data
  console.log('sestavení selhalo (' + e.message + '), ponechávám předchozí katalog');
  const idx = await (await fetch(PREV + '/index.json')).text();
  const n = JSON.parse(idx).n.length;
  fs.mkdirSync(OUT + '/d', { recursive: true });
  fs.writeFileSync(OUT + '/index.json', idx);
  for (let k = 0; k * SHARD < n; k++) fs.writeFileSync(`${OUT}/d/${k}.json`, await (await fetch(`${PREV}/d/${k}.json`)).text());
  console.log('předchozí katalog:', n, 'produktů');
}

async function build() {

// kategorie e-shopu podle Google feedu
const catOf = new Map();
// kategorie podle adresy výchozí kategorie (první část URL) – pro produkty, jejichž id se v Google feedu liší
const slugOf = u => (u.match(/^https?:\/\/[^/]+\/([^/]+)\//) || [])[1] || '';
const catOfSlug = new Map();
for (const b of (await get('/google/export/products.xml')).match(/<item>[\s\S]*?<\/item>/g) || []) {
  const pt = tag(b, 'g:product_type');
  catOf.set(tag(b, 'g:id'), pt);
  if (pt) catOfSlug.set(slugOf(tag(b, 'link')), pt);
}

// produkty zařazené v TROUT AREA (export „Kategorie“ omezený na kategorii TROUT AREA)
const trout = new Set();
if (process.env.TROUT_EXPORT_URL) {
  try {
    const r = await load(process.env.TROUT_EXPORT_URL.trim());
    const buf = await r.arrayBuffer();
    let txt = new TextDecoder('utf-8').decode(buf);
    if (txt.slice(0, 20000).includes('\uFFFD')) txt = new TextDecoder('windows-1250').decode(buf);
    for (const l of txt.split(/\r?\n/).slice(1)) { const c = l.split(';')[0].replace(/^"|"$/g, ''); if (c) trout.add(c); }
  } catch (e) { console.log('trout area export nedostupný:', e.message); }
}

const C = [], Ci = new Map(), B = [], Bi = new Map();
const dict = (arr, map, v) => { if (!map.has(v)) { map.set(v, arr.length); arr.push(v); } return map.get(v); };

const items = [];
for (const b of (await get('/heureka/export/products.xml')).match(/<SHOPITEM>[\s\S]*?<\/SHOPITEM>/g) || []) {
  const id = tag(b, 'ITEM_ID'), name = tag(b, 'PRODUCTNAME'), url = tag(b, 'URL');
  if (!id || !name || !url) continue;
  const dd = tag(b, 'DELIVERY_DATE');
  const params = b.match(/<PARAM>[\s\S]*?<\/PARAM>/g) || [];
  const fish = params.filter(p => tag(p, 'PARAM_NAME') === 'Cílová ryba').map(p => tag(p, 'VAL')).join(',');
  // Trout Area: parametr produktu, případně export kategorie
  const ta = trout.has(id) || params.some(p => tag(p, 'PARAM_NAME') === 'Trout Area');
  const img = tag(b, 'IMGURL').replace(/\?.*$/, '');
  items.push({
    s: dd === '0' ? 1 : 0,
    idx: [name, Math.round(parseFloat(tag(b, 'PRICE_VAT').replace(',', '.'))) || 0, dd === '0' ? 1 : 0,
      dict(C, Ci, catOf.get(id) || catOfSlug.get(slugOf(url)) || ''), fish, dict(B, Bi, tag(b, 'MANUFACTURER')), ta ? 1 : 0],
    det: [url.replace(SHOP, ''), img.startsWith(IMG + 'orig/') ? img.slice(IMG.length + 5) : img, dd === '0' ? 0 : (parseInt(dd) || 0)],
  });
}
if (items.length < 1000) throw new Error('feed too small: ' + items.length); // ochrana před prázdným feedem

fs.mkdirSync(OUT + '/d', { recursive: true });
const at = new Date().toISOString();
fs.writeFileSync(OUT + '/index.json', JSON.stringify({ at, shard: SHARD, img: IMG, c: C, b: B, n: items.map(i => i.idx) }));
for (let k = 0; k * SHARD < items.length; k++) {
  fs.writeFileSync(`${OUT}/d/${k}.json`, JSON.stringify(items.slice(k * SHARD, (k + 1) * SHARD).map(i => i.det)));
}
console.log('katalog:', items.length, 'produktů,', items.filter(i => i.s).length, 'skladem,', items.filter(i => i.idx[6]).length, 'trout area,',
  Math.round(fs.statSync(OUT + '/index.json').size / 1024), 'kB index');
}
