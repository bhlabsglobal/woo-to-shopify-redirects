// Copyright (c) 2026 Blaz Dakic (BH Labs Global). MIT License, see LICENSE.
// Pure functions, no I/O: read CSV and sitemaps, sort old WooCommerce URLs, match them to Shopify.

// --- CSV (RFC 4180: quoted fields may hold commas, quotes and line breaks, as product descriptions do) ---

// Excel saves "CSV" with ";" in many European locales: a header line with ";" and no "," is read that way.
export function separator(text) {
  const header = text.replace(/^\uFEFF/, '').split(/\r?\n/, 1)[0];
  return header.includes(';') && !header.includes(',') ? ';' : ',';
}

export function parseCsv(text, sep = separator(text)) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  let start = 0; // where the current field starts
  const s = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c === '"' && s[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    // A quote opens a quoted field only as its first character; elsewhere it is a letter (12" board).
    } else if (c === '"' && i === start) quoted = true;
    else if (c === sep) { row.push(field); field = ''; start = i + 1; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(field); field = ''; start = i + 1;
      if (row.some((f) => f !== '')) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some((f) => f !== '')) rows.push(row);
  return rows;
}

// Rows as objects keyed by header. Header names are matched case-insensitively by the readers below.
export function csvObjects(text) {
  const [header = [], ...rows] = parseCsv(text);
  const keys = header.map((h) => h.trim());
  return rows.map((r) => Object.fromEntries(keys.map((k, i) => [k, (r[i] ?? '').trim()])));
}

const column = (row, ...names) => {
  for (const name of names) {
    const key = Object.keys(row).find((k) => k.toLowerCase() === name.toLowerCase());
    if (key !== undefined) return row[key];
  }
  return undefined;
};

const cell = (v) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
export const toCsv = (header, rows) => [header, ...rows].map((r) => r.map((v) => cell(String(v ?? ''))).join(',')).join('\r\n') + '\r\n';

// --- Slugs ---

// Letters that have no accent to strip, spelled the way WordPress remove_accents spells them by default
// (wp-includes/formatting.php): ß is "s" there, not "ss".
const LETTERS = { ß: 's', đ: 'd', æ: 'ae', ø: 'o', ł: 'l', œ: 'oe', þ: 'th', ð: 'd', ı: 'i', ħ: 'h', ĸ: 'k', ŋ: 'n', ŧ: 't', ə: 'e', ǝ: 'e', ɑ: 'a', '€': 'e' };
const OTHER = new RegExp(`[${Object.keys(LETTERS).join('')}]`, 'g');

// remove_accents spells a few letters differently in some WordPress locales (de covers de_DE, de_CH, de_AT…).
export const LOCALES = {
  de: { ä: 'ae', ö: 'oe', ü: 'ue', ß: 'ss' },
  da: { æ: 'ae', ø: 'oe', å: 'aa' },
  sr: { đ: 'dj' },
  bs: { đ: 'dj' },
};

const latin = (text, locale) => {
  let t = String(text).normalize('NFC').toLowerCase();
  // Before the accents come off: ä must still be ä to become "ae".
  const own = LOCALES[locale];
  if (own) t = t.replace(/[^\x00-\x7f]/g, (c) => own[c] ?? c);
  return t
    // Accents only come off Latin letters: Cyrillic й or Greek ά stay whole, as WordPress keeps them.
    .normalize('NFKD').toLowerCase().replace(/(?<=[a-z])[\u0300-\u036f]+/g, '')
    .replace(OTHER, (c) => LETTERS[c])
    .replace(/&/g, ' ')
    .replace(/['’]/g, '');
};

// Close to WordPress sanitize_title and Shopify's handles: lower case, no accents, words joined by "-".
// `locale` is one of LOCALES when the WordPress site ran in that language; none means the default spelling.
export function slugify(text, locale) {
  return latin(text, locale).replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

// The key old slugs, WooCommerce names and Shopify titles are compared by. Same as slugify for Latin text.
// Letters slugify can't spell in a-z (Cyrillic, Greek, CJK…) would vanish and leave a slug that says nothing
// about the product ("Крем A" → "a", "Мыло" → ""); WordPress keeps them in the slug, so they are kept here too.
export function matchKey(text, locale) {
  const t = latin(text, locale);
  if (!/[^\P{L}a-z]/u.test(t)) return slugify(text, locale);
  return t.replace(/[^\p{L}\p{M}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').normalize('NFC');
}

const decode = (segment) => { try { return decodeURIComponent(segment); } catch { return segment; } };
// An old slug as written, for handles kept as-is in the migration (with "_" or non-Latin letters).
const asIs = (slug) => decode(slug).normalize('NFC').toLowerCase();

// WordPress and Shopify both number duplicates: "board", then "board-2" (WordPress) or "board-1" (Shopify).
const NUMBERED = /^(.+)-\d+$/;

// --- Shopify data ---

// Shopify product CSV export, old ("Handle", "Variant SKU", "Published") or current ("URL handle", "SKU",
// "Published on online store") format. Variants are extra rows with the same handle and an empty title.
export function readShopifyProducts(text) {
  const byHandle = new Map();
  for (const row of csvObjects(text)) {
    const handle = column(row, 'URL handle', 'Handle');
    if (!handle) continue;
    let p = byHandle.get(handle);
    if (!p) {
      // A product that is not published on the Online Store has no page there (404). No column: assume published.
      const published = column(row, 'Published on online store', 'Published') || '';
      p = { handle, title: '', status: '', published: !/^(false|no|0)$/i.test(published.trim()), skus: [] };
      byHandle.set(handle, p);
    }
    p.title ||= column(row, 'Title') || '';
    p.status ||= (column(row, 'Status') || '').toLowerCase();
    const sku = column(row, 'SKU', 'Variant SKU');
    if (sku) p.skus.push(sku);
  }
  if (!byHandle.size) throw new Error(`No products found: the Shopify CSV needs a "URL handle" (or "Handle") column; found: ${header(text)}.`);
  return [...byHandle.values()];
}

const header = (text) => (parseCsv(text)[0] || []).map((h) => h.trim()).filter(Boolean).join(', ') || 'no columns';

// A collection or page handle from a handle, a path or a full URL (https://store.example/collections/park).
// A path must start with /collections/ or /pages/ (`kind` picks one); /collections/park/products/board is "park".
// Anything else is not a handle of that kind: null.
function handleOf(value, kind) {
  const v = value.trim();
  const full = /^https?:\/\//i.test(v);
  const parts = v.replace(/^https?:\/\/[^/]*/i, '').replace(/[?#].*$/, '').split('/').filter(Boolean);
  const handle = (s) => decode(s).normalize('NFC').toLowerCase();
  if (parts.length === 1 && !full) return handle(parts[0]);
  const prefix = (parts[0] || '').toLowerCase();
  if (parts.length < 2 || !['collections', 'pages'].includes(prefix) || (kind && prefix !== kind)) return null;
  return handle(parts[1]);
}

// A list of handles: one per line, or a CSV with a "Handle" / "URL handle" column. `kind` is "collections" or
// "pages": URLs of the other kind (or of products) are left out and counted, so a mixed-up file is noticed.
export function readHandles(text, kind) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const values = lines.length && /(^|[,;])"?(url handle|handle)"?([,;]|$)/i.test(lines[0])
    ? csvObjects(text).map((r) => column(r, 'URL handle', 'Handle')).filter(Boolean)
    : lines;
  const handles = [];
  let ignored = 0;
  for (const v of values) {
    const h = handleOf(v, kind);
    if (h) handles.push(h); else ignored++;
  }
  return { handles, ignored };
}

// WooCommerce product CSV export (optional): Name and SKU, so a product whose Shopify handle changed is still found.
// The export has no slug column; WordPress makes the slug from the name when the product is first published,
// so the match goes through the name. Products without a SKU are kept: they still count when two products
// share a name. Variations (Type "variation") are not products with a page of their own: their SKUs are kept
// with the parent (the "Parent" column holds its SKU or "id:<ID>"), as Shopify keeps them on the variants.
export function readWooProducts(text) {
  const rows = csvObjects(text);
  const found = parseCsv(text)[0] || [];
  const has = (name) => found.some((h) => h.trim().toLowerCase() === name.toLowerCase());
  if (!has('Name') || !has('SKU')) {
    throw new Error(`The WooCommerce export needs the columns "Name" and "SKU"; found: ${header(text)}. ` +
      'If the export is in another language, rename those two columns to Name and SKU.');
  }
  const variation = (row) => (column(row, 'Type') || '').split(',').some((t) => t.trim().toLowerCase() === 'variation');
  const products = [];
  const byRef = new Map();
  for (const row of rows.filter((r) => !variation(r))) {
    const w = { name: column(row, 'Name'), sku: column(row, 'SKU'), variationSkus: [] };
    if (!w.name) continue;
    products.push(w);
    if (w.sku) byRef.set(w.sku.toLowerCase(), w);
    if (column(row, 'ID')) byRef.set(`id:${column(row, 'ID')}`, w);
  }
  for (const row of rows.filter(variation)) {
    const sku = column(row, 'SKU');
    const parent = byRef.get((column(row, 'Parent') || '').replace(/\s+/g, '').toLowerCase());
    if (sku && parent) parent.variationSkus.push(sku);
  }
  return products;
}

// --- Old URLs ---

// Bare paths (/product/a/) get this host, so they can be read like full URLs. ".invalid" never resolves.
export const NO_HOST = 'https://old-store.invalid';
const asUrl = (field) => {
  const v = field.trim();
  if (/^https?:\/\//i.test(v)) return v;
  if (/^\/(?!\/)/.test(v)) return NO_HOST + v;
  return null;
};
// An old URL the way the list gave it: a bare path stays a bare path.
export const shown = (url) => (url.startsWith(`${NO_HOST}/`) ? url.slice(NO_HOST.length) : url);

export const isSitemap = (text) => /<(urlset|sitemapindex)\b/i.test(text);

// XML entities in <loc>, numeric ones too (&#228; &#xE4;). One pass, so "&amp;lt;" stays "&lt;".
const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unescape = (v) => v.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
  if (e[0] !== '#') return NAMED[e.toLowerCase()] ?? m;
  const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1));
  return n <= 0x10ffff ? String.fromCodePoint(n) : m;
});

// URLs from a sitemap (<loc>), a plain list (one per line) or a CSV crawl export (first column that holds URLs).
export function readUrls(text) {
  if (isSitemap(text)) {
    const locs = [...text.matchAll(/<loc>\s*(?:<!\[CDATA\[)?(.*?)(?:\]\]>)?\s*<\/loc>/gis)].map((m) => unescape(m[1].trim()));
    return { kind: /<sitemapindex\b/i.test(text) ? 'index' : 'urls', urls: locs };
  }
  const urls = [];
  for (const row of parseCsv(text)) {
    const found = row.find((f) => /^https?:\/\//i.test(f.trim())) ?? row.find(asUrl);
    if (found) urls.push(asUrl(found));
  }
  return { kind: 'urls', urls };
}

// The site a URL belongs to: host without "www.", since www and the bare domain are the same store.
export function siteOf(url) {
  try { return new URL(url).host.toLowerCase().replace(/^www\./, ''); } catch { return ''; }
}

// How many old URLs come from each site, most first. More than one usually means a mixed list.
// Bare paths have no site of their own: they belong to whichever store the list is from.
export function sites(urls) {
  const counts = new Map();
  const none = siteOf(NO_HOST);
  for (const url of urls) { const s = siteOf(url); if (s && s !== none) counts.set(s, (counts.get(s) || 0) + 1); }
  return [...counts].sort((a, b) => b[1] - a[1]);
}

// gzip by its first two bytes, not the file name: fetch already unpacks a sitemap sent with Content-Encoding gzip.
export const isGzip = (bytes) => bytes.length > 1 && bytes[0] === 0x1f && bytes[1] === 0x8b;

// Tested on a Shopify store (2026-12-14): a redirect from /services/… never fires, and these exact paths are
// pages Shopify already serves, so a redirect from them never fires either. /shop/…, /apps/…, /cart/…, /orders/…,
// /products/… and /collections/… paths that return 404 do redirect, although the help page lists some as blocked.
// /a, /community and /tools are on the help page's list too, but were not tested.
const BLOCKED = ['/services'];
const RESERVED = ['/a', '/community', '/tools'];
const TAKEN = ['/shop', '/products', '/collections', '/collections/all', '/collections/vendors', '/collections/types', '/search', '/account'];
const SKIP = /^\/(wp-(content|admin|includes|json|login\.php)|feed|comments|xmlrpc\.php|cart|checkout|my-account)(\/|$)|\/feed\/?$|\/page\/\d+\/?$|\.(xml|txt)(\.gz)?$/i;
const under = (lower, list) => list.find((p) => lower === p || lower.startsWith(`${p}/`));

// "Redirect from" as Shopify stores it on import: lower case, no trailing slash. The query string is dropped:
// a redirect from the bare path also catches the path with any query, and Shopify passes the query on.
const fromPath = (u) => (u.pathname.replace(/\/+$/, '') || '/').toLowerCase();

// A permalink base as lower-case segments: "shop/item" → ["shop", "item"]. Bases are compared without case.
const segments = (base) => String(base).split('/').filter(Boolean).map((s) => decode(s).toLowerCase());
const startsWith = (parts, base) => base.length > 0 && base.every((s, i) => parts[i] === s);

// WooCommerce's placeholder for the product's categories in the product base: "product/%product_cat%".
export const PRODUCT_CAT = '%product_cat%';
// Extra pages WordPress adds below a post: never a product slug.
const EXTRA = /^(amp|embed|trackback|attachment|comment-page-\d+)$/i;

// What kind of WooCommerce URL this is. Bases follow WooCommerce defaults and can be changed with options.
export function classify(url, bases = {}) {
  const b = { product: 'product', category: 'product-category', tag: 'product-tag', ...bases };
  let u;
  try { u = new URL(url); } catch { return { type: 'invalid', url }; }
  const path = u.pathname.replace(/\/+$/, '') || '/';
  const parts = path.split('/').filter(Boolean).map(decode);
  const lowerParts = parts.map((p) => p.toLowerCase());
  // Plain WordPress links (/?p=123, /?product=slug) live on the home page, which Shopify always serves.
  if (path === '/') {
    if (!u.search) return { url, from: '/', type: 'home' };
    const product = u.searchParams.get('product') || u.searchParams.get('post_type') === 'product' && u.searchParams.get('name');
    return { url, from: `/${u.search}`, type: 'home-query', slug: product || '' };
  }
  const base = { url, from: fromPath(u) };
  if (SKIP.test(path)) return { ...base, type: 'skip' };
  const lower = path.toLowerCase();
  const blocked = under(lower, BLOCKED);
  if (blocked) return { ...base, type: 'blocked', blocked, slug: parts.at(-1) };
  if (under(lower, RESERVED)) return { ...base, type: 'reserved', slug: parts.at(-1) };
  if (TAKEN.includes(lower)) return { ...base, type: 'taken' };
  // The fixed part of each base; with %product_cat%, any number of category segments follow it.
  const typed = [['product', segments(b.product)], ['category', segments(b.category)], ['tag', segments(b.tag)]]
    .map(([type, seg]) => [type, seg.at(-1) === PRODUCT_CAT ? seg.slice(0, -1) : seg, type === 'product' && seg.at(-1) === PRODUCT_CAT])
    // The longest base first, so "shop/category" wins over "shop".
    .sort((x, y) => y[1].length - x[1].length);
  for (const [type, seg, byCategory] of typed) {
    if (!startsWith(lowerParts, seg) || parts.length <= seg.length) continue;
    if (type === 'product') {
      const rest = parts.slice(seg.length);
      const extra = rest.findIndex((s) => EXTRA.test(s));
      // /product/%product_cat%/: /product/snow/park/board/ is the product "board" in category snow/park.
      if (byCategory) {
        if (extra > 0) return { ...base, type: 'below-product', slug: rest[extra - 1], parent: rest[extra - 1] };
        return { ...base, type: 'product', slug: rest.at(-1) };
      }
      // The slug is the segment right after the base. A path below it is an attachment page
      // (/product/board/board-image/), /amp/ or comment-page-2, or a product URL with its category in it
      // (/product/snow/board/): never a sure match. The last segment names the product in the second case.
      if (rest.length > 1) return { ...base, type: 'below-product', slug: extra > 0 ? rest[0] : rest.at(-1), parent: rest[0] };
      return { ...base, type: 'product', slug: rest[0] };
    }
    // Categories nest (/product-category/snow/park/): the last segment is the category.
    return { ...base, type, slug: parts.at(-1) };
  }
  if (/^\d{4}$/.test(parts[0] || '') || ['blog', 'category', 'tag'].includes(lowerParts[0])) return { ...base, type: 'post', slug: parts.at(-1) };
  if (parts.length === 1) return { ...base, type: 'page', slug: parts[0] };
  return { ...base, type: 'other', slug: parts.at(-1) };
}

// --- Matching ---

// Words of a slug; numbers don't count, so "board-2" and "board" share all their words.
const words = (slug) => [...new Set(slug.split('-').filter((w) => w && !/^\d+$/.test(w)))];
const withoutNumbers = (slug) => slug.split('-').filter((w) => w && !/^\d+$/.test(w)).join('-');

// Groups values by key. An empty key (a name with no letters or digits) would tie unrelated products together.
function group(pairs) {
  const map = new Map();
  for (const [key, value] of pairs) {
    if (!key) continue;
    const list = map.get(key) || [];
    if (!list.includes(value)) list.push(value);
    map.set(key, list);
  }
  return map;
}

// Which products (by position) have each word, for the similarity fallback: only products that share a word
// with the old slug are scored, so a large store isn't compared product by product for every URL.
function wordIndex(lists) {
  const map = new Map();
  lists.forEach((list, i) => { for (const w of list) { const at = map.get(w); if (at) at.push(i); else map.set(w, [i]); } });
  return map;
}

// Lookups by handle, title, SKU and WooCommerce name. Titles, SKUs and names can repeat: they are kept as lists,
// so a match through one that is shared by several products goes to review instead of picking the first.
// Keys and word lists are made once here: plan() looks up thousands of URLs in the same index.
export function productIndex(products, wooProducts = [], locale) {
  const titleKeys = products.map((p) => matchKey(p.title, locale));
  const handleWords = products.map((p) => words(p.handle.toLowerCase()));
  const titleWords = titleKeys.map(words);
  return {
    products,
    locale,
    titleKeys,
    byHandle: new Map(products.map((p) => [p.handle.normalize('NFC').toLowerCase(), p])),
    byTitle: group(products.map((p, i) => [titleKeys[i], p])),
    bySku: group(products.flatMap((p) => p.skus.map((s) => [s.trim().toLowerCase(), p]))),
    wooByName: group(wooProducts.map((w) => [matchKey(w.name, locale), w])),
    handleWords,
    titleWords,
    byHandleWord: wordIndex(handleWords),
    byTitleWord: wordIndex(titleWords),
  };
}

// The product sharing the most words with a slug (Jaccard on words, the better of handle and title), first in
// the export on a tie. Words are counted through the word index, so only products sharing a word are scored.
function mostSimilar(key, index) {
  const x = words(key);
  if (!x.length) return null;
  const n = index.products.length;
  const inHandle = new Int32Array(n);
  const inTitle = new Int32Array(n);
  const touched = [];
  for (const w of x) {
    for (const i of index.byHandleWord.get(w) || []) { if (!inHandle[i] && !inTitle[i]) touched.push(i); inHandle[i]++; }
    for (const i of index.byTitleWord.get(w) || []) { if (!inHandle[i] && !inTitle[i]) touched.push(i); inTitle[i]++; }
  }
  let best = null;
  for (const i of touched) {
    const h = inHandle[i] / (x.length + index.handleWords[i].length - inHandle[i]);
    const t = inTitle[i] / (x.length + index.titleWords[i].length - inTitle[i]);
    const score = Math.max(h, t);
    if (score > (best?.score ?? 0) || (score === best?.score && i < best.i)) best = { i, score };
  }
  return best;
}

const handles = (list) => list.map((p) => p.handle).join(', ');
const SHARED = 'Several products share this name/SKU';
export const REASONS = {
  numberedDuplicate: 'Numbered duplicate: WordPress and Shopify number duplicates differently; check which product this was',
  renamed: 'Another old product URL differs only by a number; the name may have moved to a newer product',
  onlyNumber: 'Differs only by a number: WordPress adds -2 to a second product with the same name',
};

// Old product slugs (as keys) and the stems of the numbered ones: "board-2" gives the stem "board".
export function oldSlugs(keys) {
  const all = new Set(keys.filter(Boolean));
  const stems = new Set([...all].map((k) => k.match(NUMBERED)?.[1]).filter(Boolean));
  return { all, stems };
}

// Another old product URL differs from this one only by a number at the end ("board" and "board-2").
const hasNumberedTwin = (key, old) => !!old && (old.stems.has(key) || old.all.has(key.match(NUMBERED)?.[1]));

// A Shopify handle ending in a number whose title other products share: Shopify numbered it (board-1, board-2)
// and WordPress numbered its duplicates differently (board-2, board-3). A stem handle ("board") with the same
// title is one of those other products, so it is covered too.
function numberedDuplicate(product, index) {
  if (!NUMBERED.test(product.handle)) return false;
  return (index.byTitle.get(matchKey(product.title, index.locale)) || []).length > 1;
}

// The Shopify product for an old slug, and how it was found. `sure` matches go straight into the import file;
// the others carry `why`, the reason for review. A match through a name, SKU or title that several products
// share has no product: `how` says why. `old` (from oldSlugs) is every old product slug in the run.
// The checks run in this order: handle, WooCommerce name and SKU, Shopify title, similar words.
export function matchProduct(slug, index, old = null) {
  const s = matchKey(decode(slug), index.locale);
  for (const h of [asIs(slug), s]) {
    if (!h || !index.byHandle.has(h)) continue;
    const product = index.byHandle.get(h);
    if (numberedDuplicate(product, index)) return { product, how: 'same handle', sure: false, why: REASONS.numberedDuplicate };
    return { product, how: 'same handle', sure: true };
  }
  // WordPress makes the slug from the name only when a product is first published; a renamed product keeps its
  // slug. So when "board" and "board-2" are both old URLs, the name "Board" may now belong to the newer one.
  const renamed = hasNumberedTwin(s, old);
  const woo = index.wooByName.get(s) || [];
  if (woo.length > 1) {
    return { product: null, how: `${SHARED}: ${woo.length} WooCommerce products have this name (SKUs: ${woo.map((w) => w.sku || 'none').join(', ')})`, sure: false };
  }
  const sku = woo[0]?.sku;
  if (sku) {
    const found = index.bySku.get(sku.trim().toLowerCase()) || [];
    if (found.length > 1) return { product: null, how: `${SHARED}: SKU ${sku} is on several Shopify products (${handles(found)})`, sure: false };
    if (found.length === 1) {
      const how = `same SKU (${sku})`;
      return renamed ? { product: found[0], how, sure: false, why: REASONS.renamed } : { product: found[0], how, sure: true };
    }
  }
  // The old product had SKUs (its own or its variations'), and Shopify has none of them: a title match then
  // more likely found another product with the same name than the old one.
  const skus = woo.length ? [sku, ...(woo[0].variationSkus || [])].filter(Boolean) : [];
  const skuMissing = skus.length > 0 && !skus.some((x) => index.bySku.has(x.trim().toLowerCase()));
  const titled = index.byTitle.get(s) || [];
  if (titled.length > 1) return { product: null, how: `${SHARED}: several Shopify products have this title (${handles(titled)})`, sure: false };
  if (titled.length === 1) {
    const how = 'title matches the old slug';
    const list = skus.length > 3 ? `${skus.slice(0, 3).join(', ')}, …` : skus.join(', ');
    if (skuMissing) return { product: titled[0], how, sure: false, why: `The old product's SKU (${list}) is not on any Shopify product; the title match may be a different product` };
    if (renamed) return { product: titled[0], how, sure: false, why: REASONS.renamed };
    return { product: titled[0], how, sure: true };
  }
  const best = mostSimilar(s, index);
  if (!best || best.score < 0.5) return null;
  const product = index.products[best.i];
  const how = `similar words (${Math.round(best.score * 100)}%)`;
  const bare = withoutNumbers(s);
  const onlyNumber = bare === withoutNumbers(product.handle.toLowerCase()) || bare === withoutNumbers(index.titleKeys[best.i]);
  return { product, how, sure: false, why: onlyNumber ? REASONS.onlyNumber : `Check the match: ${how}` };
}

// A handle from the list for an old slug: the slug as written first, then its key.
const inList = (list, slug, locale) => {
  const raw = asIs(slug);
  const key = matchKey(decode(slug), locale);
  return list.find((h) => h.normalize('NFC').toLowerCase() === raw) || (key && list.find((h) => h.toLowerCase() === key)) || null;
};

// Unlisted products keep their page, reachable by direct URL (help.shopify.com, product status). Draft and archived don't.
const LIVE = ['', 'active', 'unlisted'];

// A path the way it is compared with "Redirect from": encoded and lower case.
const pathOf = (to) => new URL(to, NO_HOST).pathname.toLowerCase();

// Matches that name the target itself. Any other kind of match can't tell two old URLs of one product apart.
const BY_HANDLE = ['same handle', 'same collection handle', 'same page handle'];

// Every old URL becomes a redirect (sure) or a row to review, with the reason and a suggested target.
// `locale` is the WordPress locale for slugs (see LOCALES).
export function plan(urls, { products, wooProducts = [], collections = null, pages = null, bases = {}, locale } = {}) {
  const index = productIndex(products, wooProducts, locale);
  const redirects = [];
  const review = [];
  const counts = {};
  const seen = new Set();
  const note = (type, n = 1) => { counts[type] = (counts[type] || 0) + n; };
  let order = 0;
  const ok = (c, to, how) => {
    // The old URL is already the new one (old base "products" or "collections"): a redirect to itself is no use.
    if (pathOf(to) === c.from) { note('same'); return; }
    redirects.push({ from: c.from, to, how, url: c.url, order: order++ }); note('redirect');
  };
  const check = (c, reason, to = '') => { review.push({ url: shown(c.url), from: c.from || '', reason, to, order: order++ }); note('review'); };
  const suggest = (slug) => { const m = slug && matchProduct(slug, index); return m?.product ? `/products/${m.product.handle}` : ''; };

  const classified = [];
  for (const url of urls) {
    const c = classify(url, bases);
    if (c.from && seen.has(c.from.toLowerCase())) { note('duplicate'); continue; }
    if (c.from) seen.add(c.from.toLowerCase());
    classified.push(c);
  }
  const old = oldSlugs(classified.filter((c) => c.type === 'product').map((c) => matchKey(decode(c.slug), locale)));

  for (const c of classified) {
    if (c.type === 'invalid') { check(c, 'Not a valid URL'); continue; }
    if (c.type === 'home' || c.type === 'skip') { note('skipped'); continue; }

    if (c.type === 'home-query') {
      check(c, 'Link with a query on the home page: Shopify always shows the home page here, so a redirect never fires', suggest(c.slug));
      continue;
    }
    if (c.type === 'blocked') { check(c, `Shopify doesn't follow redirects from paths under ${c.blocked}`, suggest(c.slug)); continue; }
    if (c.type === 'reserved') { check(c, 'Shopify reserves this path; not tested whether a redirect fires', suggest(c.slug)); continue; }
    if (c.type === 'taken') { check(c, 'Shopify already has a page at this path, so a redirect from it never fires'); continue; }
    if (c.type === 'below-product') {
      const reason = 'Below a product page: an attachment or extra page, or a product URL with its category (see --product-base with %product_cat%)';
      check(c, reason, suggest(c.slug) || suggest(c.parent));
      continue;
    }
    if (c.type === 'product') {
      const m = matchProduct(c.slug, index, old);
      if (!m) { check(c, 'No matching Shopify product'); continue; }
      if (!m.product) { check(c, m.how); continue; }
      const to = `/products/${m.product.handle}`;
      if (!LIVE.includes(m.product.status)) { check(c, `The Shopify product is ${m.product.status}, so its page is not live (${m.how})`, to); continue; }
      if (m.product.published === false) { check(c, `The Shopify product is not published on the Online Store, so its page returns 404 (${m.how})`, to); continue; }
      if (m.sure) ok(c, to, m.how); else check(c, m.why, to);
      continue;
    }
    if (c.type === 'category') {
      const to = `/collections/${matchKey(decode(c.slug), locale)}`;
      if (!collections) { check(c, 'Category: no collection list given (--collections)', to); continue; }
      const h = inList(collections, c.slug, locale);
      if (h) ok(c, `/collections/${h}`, 'same collection handle'); else check(c, 'No collection with this handle', to);
      continue;
    }
    if (c.type === 'page') {
      const to = `/pages/${matchKey(decode(c.slug), locale)}`;
      if (!pages) { check(c, 'Page: no page list given (--pages)', to); continue; }
      const h = inList(pages, c.slug, locale);
      if (h) ok(c, `/pages/${h}`, 'same page handle'); else check(c, 'No page with this handle', to);
      continue;
    }
    if (c.type === 'tag') { check(c, 'Product tag: Shopify has no tag pages; pick a collection'); continue; }
    if (c.type === 'post') { check(c, 'Blog post or archive: map it to /blogs/<blog>/<article> by hand'); continue; }
    check(c, 'Unknown URL type: if it is a product or category, check the permalink bases (--product-base, --category-base)');
  }

  // One target reached from several old URLs: only a match by the target's own handle is sure. The others were
  // found by name, SKU or title, and one of them is probably another (deleted or merged) product.
  const moved = new Set();
  for (const list of group(redirects.map((r) => [pathOf(r.to), r])).values()) {
    if (list.length < 2) continue;
    const kept = list.filter((r) => BY_HANDLE.includes(r.how));
    for (const r of list) {
      if (kept.includes(r)) continue;
      const other = kept[0] || list.find((x) => x !== r);
      review.push({ url: shown(r.url), from: r.from, reason: `Another old URL already goes to this product (via ${other.how}: ${other.from})`, to: r.to, order: r.order });
      moved.add(r);
    }
  }
  if (moved.size) {
    note('redirect', -moved.size); note('review', moved.size);
    review.sort((a, b) => a.order - b.order);
  }
  const strip = ({ order: _, ...row }) => row;
  return { redirects: redirects.filter((r) => !moved.has(r)).map(strip), review: review.map(strip), counts };
}
