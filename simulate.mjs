// Random small stores full of similar names, migrated in different ways: how many "sure" redirects are wrong?
// Not a unit test: run it with `node simulate.mjs`. It prints one line per kind of migration and input.
import { plan, readShopifyProducts, readWooProducts, wpSlug } from './lib.mjs';

// A seeded generator (mulberry32), so every run gives the same stores.
let seed = 7;
const random = () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const chance = (p) => random() < p;
const pick = (list) => list[Math.floor(random() * list.length)];

const NAMES = ['Board', 'Board 2', 'Board 3', 'Board Classic', '2,5 kg Plate', '25 kg Plate', '2.5 kg Plate', 'A+B Mug', 'AB Mug', 'A B Mug',
  'Mug', 'Mug 2', 'Mug™', "Men's Tee", 'Mens Tee', 'Men S Tee', 'Wax', 'Wax 1', 'Wax_1', '50% Wax'];
const shopifyHandle = (title) => title.toLowerCase().normalize('NFKD').replace(/['’]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
const csv = (rows) => rows.map((row) => row.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n');
// WordPress numbers duplicates from -2, Shopify from -1.
const unique = (base, used, first) => {
  let name = base;
  for (let n = first; used.has(name); n++) name = `${base}-${n}`;
  used.add(name);
  return name;
};

const MIGRATIONS = {
  'handles kept from WooCommerce': { kept: true },
  'handles kept, titles edited, products added': { kept: true, edited: true, added: true },
  'handles made by Shopify': {},
  'handles made by Shopify, other import order': { shuffled: true },
  'handles made by Shopify, titles edited, products added': { shuffled: true, edited: true, added: true },
};

function store({ kept, shuffled, edited, added }) {
  const slugs = new Set();
  const woo = [];
  for (let id = 1, n = 2 + Math.floor(random() * 5); id <= n; id++) {
    // A variable product keeps its SKUs on its two variations, sometimes with one of its own as well.
    const variable = chance(0.3);
    const w = { id, name: pick(NAMES), draft: chance(0.08), sku: chance(variable ? 0.5 : 0.9) ? `S${id}` : '', slug: '', variations: variable ? [`S${id}-A`, `S${id}-B`] : [] };
    if (!w.draft) w.slug = unique(wpSlug(w.name), slugs, 2);
    woo.push(w);
    if (chance(0.2)) pick(woo).name = pick(NAMES); // renamed: keeps its slug
  }
  const moved = woo.filter(() => chance(0.92)); // the rest was deleted before the migration
  if (shuffled) moved.sort(() => random() - 0.5);
  const used = new Set();
  const shop = moved.map((w) => ({ id: w.id, title: w.name, skus: w.variations.length ? w.variations : [w.sku], handle: unique(kept && w.slug ? w.slug : shopifyHandle(w.name), used, 1) }));
  if (edited) for (const s of shop) if (chance(0.15)) s.title = `${pick(NAMES)} new`;
  if (added) for (const n of [1, 2]) if (chance(0.4)) { const title = pick(NAMES); shop.push({ id: 0, title, skus: [`N${n}`], handle: unique(shopifyHandle(title), used, 1) }); }
  return { woo, shop };
}

for (const [name, how] of Object.entries(MIGRATIONS)) {
  const total = { 'no WooCommerce file': [0, 0, 0, 0], 'names and SKUs': [0, 0, 0, 0], 'slugs and SKUs': [0, 0, 0, 0] };
  for (let i = 0; i < 4000; i++) {
    const { woo, shop } = store(how);
    const old = woo.filter((w) => w.slug);
    if (!old.length || !shop.length) continue;
    const products = readShopifyProducts(csv([['URL handle', 'Title', 'SKU'], ...shop.flatMap((s) => s.skus.map((sku, i) => [s.handle, i ? '' : s.title, sku]))]));
    const type = (w) => (w.variations.length ? 'variable' : 'simple');
    // WooCommerce's own export has no slugs but lists the variations; the list from WP-CLI is the other way round.
    const exported = [['ID', 'Type', 'SKU', 'Name', 'Published', 'Parent'], ...woo.flatMap((w) => [
      [w.id, type(w), w.sku, w.name, w.draft ? -1 : 1, ''], ...w.variations.map((sku) => ['', 'variation', sku, w.name, 1, `id:${w.id}`])])];
    const wpCli = [['id', 'name', 'slug', 'sku', 'type'], ...woo.map((w) => [w.id, w.name, w.slug, w.sku, type(w)])];
    const inputs = { 'no WooCommerce file': [], 'names and SKUs': readWooProducts(csv(exported)), 'slugs and SKUs': readWooProducts(csv(wpCli)) };
    for (const [input, wooProducts] of Object.entries(inputs)) {
      const { redirects } = plan(old.map((w) => `https://old.example/product/${w.slug}/`), { products, wooProducts });
      const from = (r) => old.find((w) => `/product/${w.slug}` === r.from);
      const to = (r) => shop.find((s) => `/products/${s.handle}` === r.to);
      const wrong = redirects.filter((r) => to(r).id !== from(r).id);
      // A deleted product, and a new one with the same name at the same address: wrong on paper, fine for a visitor.
      const replaced = wrong.filter((r) => to(r).id === 0 && to(r).handle === from(r).slug && wpSlug(to(r).title) === wpSlug(from(r).name));
      [old.length, redirects.length, wrong.length, replaced.length].forEach((n, k) => { total[input][k] += n; });
    }
  }
  console.log(name);
  for (const [input, [urls, sure, wrong, replaced]] of Object.entries(total)) console.log(`  ${input.padEnd(20)} ${urls} old URLs, ${sure} sure, ${wrong} wrong (${(100 * wrong / sure).toFixed(1)}%), ${replaced} of them a new product with the same name and handle`);
}
