#!/usr/bin/env node
// Copyright (c) 2026 Blaz Dakic (BH Labs Global). MIT License, see LICENSE.
// woo-to-shopify-redirects: old WooCommerce URLs → a Shopify URL redirect import file, plus a list to review.
import { isUtf8 } from 'node:buffer';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { basesOverlap, isGzip, isSitemap, LOCALES, plan, PRODUCT_CAT, readHandles, readShopifyProducts, readUrls, readWooProducts, siteOf, sites, toCsv } from './lib.mjs';

const HELP = `woo-to-shopify-redirects: old WooCommerce URLs → a Shopify URL redirect import file.

  node redirects.mjs --old <sitemap or list> --products <shopify-products.csv> [options]

  --old FILE|URL        old URLs: a sitemap or sitemap index (also .xml.gz), a list with one URL
                        or path per line, or a crawl export CSV. Repeat for more sources.
                        A URL must be an XML sitemap; lists and CSVs are read from files.
  --products FILE       Shopify product export (Products → Export, CSV)
  --woo-products FILE   optional: WooCommerce product export (Name, SKU), to match products by SKU;
                        with a Slug column (from WP-CLI) the match is safest
  --collections FILE    optional: Shopify collection handles or URLs, one per line (or a CSV with a Handle column)
  --pages FILE          optional: Shopify page handles or URLs, one per line (or a CSV with a Handle column)
  --product-base NAME   WooCommerce product base (default "product"; several parts allowed: "shop/item";
                        with the category in product URLs: "product/%product_cat%")
  --category-base NAME  WooCommerce category base (default "product-category")
  --tag-base NAME       WooCommerce tag base (default "product-tag")
  --wp-locale CODE      the WordPress site language, if it spells slugs its own way: de (ä → ae, ß → ss),
                        da (æ → ae, ø → oe, å → aa), ca (l·l → ll), sr or bs (đ → dj)
  --out DIR             where to write redirects.csv and review.csv (default "out")

  CSV files may be separated by "," or ";". Exit code 1 on bad input. redirects.csv can be imported in
  Shopify admin: Content → Menus → URL redirects (Online Store → Navigation in older admins) → Import.`;

const usage = (msg) => { console.error(`${msg}\n\n${HELP}`); process.exit(1); };
const args = process.argv.slice(2);
const opt = { old: [], products: null, woo: null, collections: null, pages: null, bases: {}, locale: undefined, out: 'out' };
const value = (i, name) => {
  const v = args[i];
  if (v === undefined || v.startsWith('--')) usage(`${name} needs a value.`);
  return v;
};
for (let i = 0; i < args.length; i++) {
  const v = args[i];
  if (v === '--help' || v === '-h') { console.log(HELP); process.exit(0); }
  else if (v === '--old') opt.old.push(value(++i, v));
  else if (v === '--products') opt.products = value(++i, v);
  else if (v === '--woo-products') opt.woo = value(++i, v);
  else if (v === '--collections') opt.collections = value(++i, v);
  else if (v === '--pages') opt.pages = value(++i, v);
  else if (v === '--product-base') opt.bases.product = value(++i, v).replace(/^\/+|\/+$/g, '');
  else if (v === '--category-base') opt.bases.category = value(++i, v).replace(/^\/+|\/+$/g, '');
  else if (v === '--tag-base') opt.bases.tag = value(++i, v).replace(/^\/+|\/+$/g, '');
  else if (v === '--wp-locale') opt.locale = value(++i, v).toLowerCase().split(/[_-]/)[0];
  else if (v === '--out') opt.out = value(++i, v);
  else usage(`Unknown option ${v}`);
}
if (!opt.old.length || !opt.products) usage('--old and --products are required.');
if (opt.locale !== undefined && !Object.hasOwn(LOCALES, opt.locale)) usage(`--wp-locale must be one of: ${Object.keys(LOCALES).join(', ')}.`);
const productBase = (opt.bases.product || '').toLowerCase().split('/').filter(Boolean);
if (productBase.includes(PRODUCT_CAT) && (productBase.at(-1) !== PRODUCT_CAT || productBase.length < 2)) {
  usage(`--product-base: ${PRODUCT_CAT} must come last, after a fixed part ("product/${PRODUCT_CAT}").`);
}

if (basesOverlap(opt.bases)) console.error('Warning: products and categories (or tags) share a permalink base, so their URLs can\'t be told apart. Check redirects.csv for categories sent to a product.');

const isUrl = (s) => /^https?:\/\//i.test(s);
const warn = (msg) => console.error(`Warning: ${msg}`);

// Bytes to text, unpacked when they are gzip (checked by content: fetch may have unpacked them already).
function text(buf, source) {
  let bytes = buf;
  if (isGzip(buf)) {
    try { bytes = gunzipSync(buf); } catch (e) { throw new Error(`Could not unpack ${source}: ${e.code || e.message}`); }
  }
  if (!isUrl(source) && !isUtf8(bytes)) warn(`${source} is not UTF-8, so names with special letters won't match. In Excel, save it as "CSV UTF-8".`);
  return bytes.toString('utf8');
}

// A local file, read and parsed; errors name the option and the file.
function fromFile(option, file, parse) {
  let content;
  try { content = readFileSync(file); } catch (e) { throw new Error(`Could not read ${option} ${file}: ${e.code || e.message}`); }
  try { return parse(text(content, file)); } catch (e) { throw new Error(`${option} ${file}: ${e.message}`); }
}

// The text of a source, and its URL after redirects (the site its sitemap children must be on).
// With `site`, a redirect to another site is not followed. A URL must answer with an XML sitemap: an HTML page read as a list would bring in its own links.
async function load(source, site) {
  if (!isUrl(source)) return { text: fromFile('--old', source, (t) => t), url: source };
  let r;
  let bytes;
  let at = source;
  try {
    const signal = AbortSignal.timeout(30000);
    for (let hops = 0; ; hops++) {
      r = await fetch(at, { headers: { 'User-Agent': 'woo-to-shopify-redirects' }, redirect: 'manual', signal });
      const to = r.status >= 300 && r.status < 400 && r.headers.get('location');
      if (!to) break;
      at = new URL(to, at).href;
      if (site && siteOf(at) !== site) throw new Error(`it redirects to another site (${at})`);
      if (hops === 10) throw new Error('too many redirects');
    }
    bytes = Buffer.from(await r.arrayBuffer());
  } catch (e) {
    const why = e.name === 'TimeoutError' ? 'no answer in 30 seconds' : e.cause?.code || e.cause?.message || e.message;
    throw new Error(`Could not fetch ${source}: ${why}`);
  }
  if (!r.ok) throw new Error(`${source} answered ${r.status}`);
  const body = text(bytes, source);
  if (!isSitemap(body)) {
    const got = !body.trim() ? 'an empty answer' : /<html[\s>]|<!doctype html/i.test(body) ? 'HTML' : 'other content';
    throw new Error(`not a sitemap: ${source} (got ${got})`);
  }
  return { text: body, url: at };
}

// Limits that stop the whole run, unlike one sitemap that can't be read.
const fatal = (msg) => Object.assign(new Error(msg), { fatal: true });

// A sitemap index lists more sitemaps: read them all (same site only, at most 200 files).
// One that can't be read is reported and skipped, so a single dead sitemap doesn't stop the run.
async function oldUrls(source, depth = 0, budget = { files: 200 }, site = null) {
  if (--budget.files < 0) throw fatal('More than 200 sitemap files; pass the product and category sitemaps with --old instead.');
  const loaded = await load(source, site);
  const { kind, urls } = readUrls(loaded.text);
  if (kind !== 'index') return urls;
  if (depth > 2) throw fatal(`Sitemap indexes nested too deep at ${source}`);
  const out = [];
  for (const child of urls) {
    // The site the index came from after redirects (http → https, a new domain), not the one asked for.
    if (isUrl(source) && siteOf(child) !== siteOf(loaded.url)) { warn(`skipped ${child}: not on the same site as ${loaded.url}`); continue; }
    // A local index points at the live site: fetch those, or pass the child sitemaps as files.
    try { out.push(...await oldUrls(child, depth + 1, budget, isUrl(source) ? siteOf(loaded.url) : null)); } catch (e) {
      if (e.fatal) throw e;
      warn(`skipped a sitemap: ${e.message}`);
    }
  }
  return out;
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// Collection or page handles; lines that are URLs of another kind are left out with a warning.
function handles(option, file, kind) {
  const { handles: list, ignored } = fromFile(option, file, (t) => readHandles(t, kind));
  if (ignored) warn(`${option}: ignored ${plural(ignored, 'line')}: not a ${kind.replace(/s$/, '')} handle or a /${kind}/… URL`);
  return list;
}

try {
  const urls = [];
  for (const source of opt.old) urls.push(...await oldUrls(source));
  if (!urls.length) throw new Error('No old URLs found in --old.');
  const found = sites(urls);
  if (found.length > 1) warn(`the old URLs come from ${found.length} sites: ${found.map(([s, n]) => `${s} (${n})`).join(', ')}. Check that they all belong to the old store.`);
  const products = fromFile('--products', opt.products, readShopifyProducts);
  const result = plan(urls, {
    products,
    wooProducts: opt.woo ? fromFile('--woo-products', opt.woo, readWooProducts) : [],
    collections: opt.collections ? handles('--collections', opt.collections, 'collections') : null,
    pages: opt.pages ? handles('--pages', opt.pages, 'pages') : null,
    bases: opt.bases,
    locale: opt.locale,
  });

  mkdirSync(opt.out, { recursive: true });
  writeFileSync(join(opt.out, 'redirects.csv'), toCsv(['Redirect from', 'Redirect to'], result.redirects.map((r) => [r.from, r.to])));
  writeFileSync(join(opt.out, 'review.csv'), toCsv(['Old URL', 'Redirect from', 'Reason', 'Suggested target'], result.review.map((r) => [r.url, r.from, r.reason, r.to])));

  const c = result.counts;
  console.log(`${plural(urls.length, 'old URL')}, ${plural(products.length, 'Shopify product')}`);
  console.log(`- ${plural(c.redirect || 0, 'redirect')} ready to import: ${join(opt.out, 'redirects.csv')}`);
  console.log(`- ${c.review || 0} to review by hand: ${join(opt.out, 'review.csv')}`);
  if (c.same) console.log(`- ${c.same} already the same URL on Shopify (no redirect needed)`);
  if (c.skipped) console.log(`- ${c.skipped} skipped (home page, feeds, pagination, cart, account, WordPress files, .xml and .txt files)`);
  if (c.duplicate) console.log(`- ${plural(c.duplicate, 'duplicate')}`);
  console.log(`Before adding reviewed rows, copy redirects.csv to a new file: the next run overwrites ${opt.out}/.`);
  if ((c.redirect || 0) > 100000) console.log('Note: Shopify allows 100,000 URL redirects per store (more on Shopify Plus).');
} catch (e) {
  console.error(`Error: ${e.message}`);
  process.exit(1);
}
