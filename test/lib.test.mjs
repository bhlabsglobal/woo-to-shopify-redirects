// Run with: node --test
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { basesOverlap, classify, isGzip, wpSlug, matchProduct, parseCsv, plan, productIndex, readHandles, readShopifyProducts, readUrls, readWooProducts, siteOf, sites, toCsv } from '../lib.mjs';

const fixture = (name) => readFileSync(new URL(`fixtures/${name}`, import.meta.url), 'utf8');

test('CSV: quotes, doubled quotes, line breaks in a field, BOM, CRLF', () => {
  const rows = parseCsv('﻿a,b\r\n"x, y","say ""hi""\nthere"\r\n');
  assert.deepEqual(rows, [['a', 'b'], ['x, y', 'say "hi"\nthere']]);
  assert.equal(toCsv(['A'], [['1,2'], ['q"']]), 'A\r\n"1,2"\r\n"q"""\r\n');
});

test('wpSlug: lower case, accents off, words joined by "-"', () => {
  assert.equal(wpSlug('Škafer Wax & Co.'), 'skafer-wax-co');
  assert.equal(wpSlug("Kid's  board"), 'kids-board');
});

test('Shopify products: current and old export formats, variants merged', () => {
  const now = readShopifyProducts(fixture('shopify-products.csv'));
  const ridge = now.find((p) => p.handle === 'ridge-all-mountain-board');
  assert.deepEqual(ridge.skus, ['RIDGE-159', 'RIDGE-162']);
  assert.equal(ridge.title, 'Ridge all-mountain board');
  assert.equal(now.find((p) => p.handle === 'trail-helmet').status, 'draft');
  const old = readShopifyProducts('Handle,Title,Variant SKU\nboard,Board,B-1\nboard,,B-2\n');
  assert.deepEqual(old, [{ handle: 'board', title: 'Board', status: '', published: true, skus: ['B-1', 'B-2'] }]);
  assert.throws(() => readShopifyProducts('Name,SKU\nx,y\n'), /URL handle/);
});

test('handles from a plain list or a CSV', () => {
  assert.deepEqual(readHandles('snowboards\n/collections/park/\n').handles, ['snowboards', 'park']);
  assert.deepEqual(readHandles('Handle,Title\nabout-us,About\n').handles, ['about-us']);
});

test('old URLs from a sitemap, a sitemap index, a list and a crawl CSV', () => {
  assert.deepEqual(readUrls('<urlset><url><loc>https://a.example/?x=1&amp;y=2</loc></url></urlset>'), { kind: 'urls', urls: ['https://a.example/?x=1&y=2'] });
  assert.equal(readUrls('<sitemapindex><sitemap><loc><![CDATA[https://a.example/s.xml]]></loc></sitemap></sitemapindex>').kind, 'index');
  assert.deepEqual(readUrls('https://a.example/one\nhttps://a.example/two\n').urls.length, 2);
  assert.deepEqual(readUrls('Address,Status Code\nhttps://a.example/p/,200\n').urls, ['https://a.example/p/']);
});

// The Shopify behaviour these follow was tested on the demo store on 2026-12-14 (see README).
test('classify: WooCommerce URL types and paths Shopify cannot redirect', () => {
  const t = (u, b) => classify(u, b);
  assert.equal(t('https://a.example/product/board/').type, 'product');
  assert.equal(t('https://a.example/product/board/').from, '/product/board');
  assert.equal(t('https://a.example/product-category/snow/park/').slug, 'park');
  assert.equal(t('https://a.example/Product/Board/?attribute_pa_color=red').from, '/product/board', 'lower case, no query');
  assert.equal(t('https://a.example/product/%C5%A1kafer/').from, '/product/%c5%a1kafer');
  assert.equal(t('https://a.example/?product=board').type, 'home-query');
  assert.equal(t('https://a.example/?product=board').slug, 'board');
  assert.equal(t('https://a.example/?p=12').type, 'home-query');
  assert.equal(t('https://a.example/shop/').type, 'taken');
  assert.equal(t('https://a.example/shop/board/', { product: 'shop' }).type, 'product', '/shop/… redirects work');
  assert.equal(t('https://a.example/services/x/').type, 'blocked');
  assert.equal(t('https://a.example/servicesx/').type, 'page', 'only the /services segment is blocked');
  assert.equal(t('https://a.example/collections/x/').type, 'other');
  assert.equal(t('https://a.example/collections/').type, 'taken');
  assert.equal(t('https://a.example/wp-content/uploads/a.jpg').type, 'skip');
  assert.equal(t('https://a.example/2024/05/post/').type, 'post');
  assert.equal(t('https://a.example/item/board/', { product: 'item' }).type, 'product');
});

test('matching: handle, then SKU from the WooCommerce export, then title, then a suggestion only', () => {
  const index = productIndex(readShopifyProducts(fixture('shopify-products.csv')), readWooProducts(fixture('woo-products.csv')));
  assert.equal(matchProduct('summit-freeride', index).how, 'same handle');
  const bySku = matchProduct('winter-gloves-classic', index);
  assert.equal(bySku.product.handle, 'classic-winter-gloves');
  assert.match(bySku.how, /SKU/);
  assert.equal(matchProduct('%C5%A1kafer-wax', index).product.handle, 'skafer-wax');
  const guess = matchProduct('loop-park-board-2', index);
  assert.equal(guess.sure, false);
  assert.equal(matchProduct('old-discontinued-thing', index), null);
});

test('plan: sure matches become redirects, everything else is listed with a reason', () => {
  const urls = [...readUrls(fixture('woo-sitemap-products.xml')).urls, ...readUrls(fixture('woo-sitemap-other.xml')).urls];
  const { redirects, review, counts } = plan(urls, {
    products: readShopifyProducts(fixture('shopify-products.csv')),
    wooProducts: readWooProducts(fixture('woo-products.csv')),
    collections: readHandles(fixture('shopify-collections.txt'), 'collections').handles,
    pages: readHandles(fixture('shopify-pages.csv'), 'pages').handles,
  });
  const map = Object.fromEntries(redirects.map((r) => [r.from, r.to]));
  assert.equal(map['/product/winter-gloves-classic'], '/products/classic-winter-gloves');
  assert.equal(map['/product-category/snowboards/park'], '/collections/park');
  assert.equal(map['/about-us'], '/pages/about-us');
  const reason = (from) => review.find((r) => r.from === from)?.reason || '';
  assert.match(reason('/product/trail-helmet'), /draft/);
  assert.match(reason('/shop'), /already has a page/);
  assert.match(reason('/?product=summit-freeride'), /home page/);
  assert.equal(review.find((r) => r.from === '/?product=summit-freeride').to, '/products/summit-freeride');
  assert.match(reason('/product/loop-park-board-2'), /Differs only by a number/);
  assert.equal(counts.duplicate, 1);
  assert.equal(counts.skipped, 3);
  assert.ok(!redirects.some((r) => r.from === r.to), 'no redirect to itself');
});

// --- Regression tests from the review (2026-12-14) ---

const shop = (rows) => readShopifyProducts(`URL handle,Title,Status,SKU\n${rows}`);
const woo = (rows) => readWooProducts(`ID,Type,SKU,Name\n${rows}`);
const at = (path) => `https://a.example${path}`;
const reasonOf = (result, from) => result.review.find((r) => r.from === from)?.reason || '';

test('non-Latin names keep their letters as the key, and an empty key never matches', () => {
  assert.equal(wpSlug('Мыло'), 'мыло');
  assert.equal(wpSlug('Крем A'), 'крем-a', 'not "a", which would match an unrelated product');
  assert.equal(wpSlug('Чай Ёлка ά'), 'чай-ёлка-ά', 'accents stay on non-Latin letters');
  const products = shop('mylo,Мыло,active,SO-1\ncream,Cream,active,CR-1\na,A,active,A-1\n');
  const r = plan([at('/product/%D1%88%D0%B0%D0%BC%D0%BF%D1%83%D0%BD%D1%8C/'), at('/product/%D0%BC%D1%8B%D0%BB%D0%BE/'), at('/product/%D0%BA%D1%80%D0%B5%D0%BC-a/')], {
    products,
    wooProducts: woo('1,simple,CR-1,Крем для рук\n2,simple,SO-1,Мыло\n3,simple,SH-9,Шампунь\n4,simple,,★\n5,simple,A-1,☆\n'),
  });
  assert.deepEqual(r.redirects.map((x) => [x.from, x.to]), [['/product/%d0%bc%d1%8b%d0%bb%d0%be', '/products/mylo']], 'only Мыло, by its own SKU');
  assert.equal(productIndex(products, woo('1,simple,X,★\n2,simple,Y,☆\n')).wooByName.has(''), false);
});

test('two WooCommerce products with the same name: the SKU match is not sure', () => {
  const r = plan([at('/product/wool-gloves/'), at('/product/wool-gloves-2/')], {
    products: shop('wool-gloves-blue,Wool gloves (blue),active,G-B\n'),
    wooProducts: woo('1,simple,G-A,Wool gloves\n2,simple,G-B,Wool gloves\n'),
  });
  assert.equal(r.redirects.length, 0);
  assert.match(reasonOf(r, '/product/wool-gloves'), /Several products share this name\/SKU.*G-A → not on Shopify, G-B → wool-gloves-blue/);
  // A namesake without a SKU still makes the name ambiguous.
  const noSku = plan([at('/product/wool-gloves/')], { products: shop('wool-gloves-blue,Blue,active,G-B\n'), wooProducts: woo('1,simple,,Wool gloves\n2,simple,G-B,Wool gloves\n') });
  assert.equal(noSku.redirects.length, 0);
});

test('a SKU on several Shopify products goes to review', () => {
  const r = plan([at('/product/coffee-mug/')], {
    products: shop('single-mug,Mug,active,MUG\nmug-gift-set,Mug gift set,active,MUG\n'),
    wooProducts: woo('1,simple,MUG,Coffee mug\n'),
  });
  assert.equal(r.redirects.length, 0);
  assert.match(reasonOf(r, '/product/coffee-mug'), /SKU MUG is on several Shopify products \(single-mug, mug-gift-set\)/);
});

test('two Shopify products with the same title go to review', () => {
  const r = plan([at('/product/board/')], { products: shop('board-red,Board,active,B-R\nboard-blue,Board,active,B-B\n') });
  assert.equal(r.redirects.length, 0);
  assert.match(reasonOf(r, '/product/board'), /several Shopify products have this title \(board-red, board-blue\)/);
});

test('products not published on the Online Store go to review; no column means published', () => {
  const current = readShopifyProducts('URL handle,Title,Published on online store,Status,SKU\nhidden,Hidden,FALSE,Active,H\nshown,Shown,TRUE,Active,S\n,,,,S-2\n');
  assert.deepEqual(current.map((p) => p.published), [false, true]);
  const old = readShopifyProducts('Handle,Title,Published,Status,Variant SKU\nhidden,Hidden,false,active,H\nhidden,,,,H-2\n');
  assert.equal(old[0].published, false, 'variant rows with an empty Published cell do not change it');
  assert.equal(shop('x,X,active,X\n')[0].published, true);
  const r = plan([at('/product/hidden/'), at('/product/shown/')], { products: current });
  assert.match(reasonOf(r, '/product/hidden'), /not published on the Online Store/);
  assert.deepEqual(r.redirects.map((x) => x.to), ['/products/shown']);
});

// help.shopify.com/en/manual/products/product-status: an unlisted product's page is reached by its direct URL.
test('unlisted products are live; draft and archived are not', () => {
  const r = plan([at('/product/u/'), at('/product/d/'), at('/product/a/')], { products: shop('u,U,unlisted,U\nd,D,draft,D\na,A,archived,A\n') });
  assert.deepEqual(r.redirects.map((x) => x.to), ['/products/u']);
  assert.match(reasonOf(r, '/product/d'), /draft/);
  assert.match(reasonOf(r, '/product/a'), /archived/);
});

test('an old URL that is already the new URL is dropped, never written', () => {
  const r = plan([at('/products/board/'), at('/collections/snow/'), at('/products/%C5%A1kafer/')], {
    products: shop('board,Board,active,B\nškafer,Škafer,active,S\n'),
    collections: ['snow'],
    bases: { product: 'products', category: 'collections' },
  });
  assert.deepEqual(r.redirects, []);
  assert.equal(r.counts.same, 3);
});

test('handles: the old slug as written first (underscore, non-Latin), then its slug', () => {
  const index = productIndex(shop('snow_board,Snow board,active,S\nмыло,Мыло,active,M\nsnow-board-2,Other,active,O\n'));
  assert.equal(matchProduct('snow_board', index).product.handle, 'snow_board');
  assert.equal(matchProduct('%D0%9C%D1%8B%D0%BB%D0%BE', index).product.handle, 'мыло');
  assert.equal(matchProduct('Snow-Board-2', index).product.handle, 'snow-board-2');
  const r = plan([at('/%D0%BE-%D0%BD%D0%B0%D1%81/'), at('/about_us/')], { products: [], pages: ['о-нас', 'about_us'] });
  assert.deepEqual(r.redirects.map((x) => x.to), ['/pages/о-нас', '/pages/about_us']);
});

test('gzip is recognised by its first bytes, not the file name', () => {
  assert.equal(isGzip(Buffer.from([0x1f, 0x8b, 8])), true);
  assert.equal(isGzip(Buffer.from('<?xml')), false);
});

test('WooCommerce export: missing Name/SKU columns is an error; ";"-separated files are read', () => {
  assert.throws(() => readWooProducts('ID,Typ,Artikelnummer,Name\n1,simple,A,B\n'), /"Name" and "SKU".*found: ID, Typ, Artikelnummer, Name/);
  assert.deepEqual(readWooProducts('ID;SKU;Name\n1;A-1;Board, red\n').map((w) => [w.sku, w.name]), [['A-1', 'Board, red']]);
  assert.deepEqual(readShopifyProducts('URL handle;Title;SKU\nboard;Board;B\n').map((p) => p.skus), [['B']]);
  assert.deepEqual(readHandles('Handle;Title\npark;Park\n').handles, ['park']);
  assert.deepEqual(parseCsv('a,b;c\n'), [['a', 'b;c']], 'a header with "," stays comma-separated');
});

test('permalink bases: any case, and bases with several parts', () => {
  assert.equal(classify(at('/Izdelek/Board/'), { product: 'izdelek' }).type, 'product');
  assert.equal(classify(at('/product/board/'), { product: 'Product' }).slug, 'board');
  const item = classify(at('/shop/item/board/'), { product: 'shop/item' });
  assert.deepEqual([item.type, item.slug], ['product', 'board']);
  assert.equal(classify(at('/shop/cat/snow/'), { product: 'shop', category: 'shop/cat' }).type, 'category', 'the longer base wins');
  assert.match(reasonOf(plan([at('/izdelek/board/')], { products: [] }), '/izdelek/board'), /permalink bases/);
});

test('paths below a product page go to review; nested categories keep the last part', () => {
  const products = shop('board,Board,active,B\nboard-image,Board image,active,BI\n');
  const r = plan([at('/product/board/board-image/'), at('/product/board/amp/'), at('/product/board/comment-page-2/'), at('/product/board/attachment/board-image/')], { products });
  assert.equal(r.redirects.length, 0, 'never a sure redirect: the last segment may be an attachment');
  assert.match(reasonOf(r, '/product/board/board-image'), /Below a product page/);
  assert.equal(r.review.find((x) => x.from === '/product/board/amp').to, '/products/board', '/amp/ is not a product: the product above it');
  assert.equal(r.review.find((x) => x.from === '/product/board/comment-page-2').to, '/products/board');
  assert.equal(r.review.find((x) => x.from === '/product/board/attachment/board-image').to, '/products/board');
  assert.equal(classify(at('/product-category/snow/park/')).slug, 'park');
});

test('wpSlug spells letters without accents the way WordPress does', () => {
  assert.equal(wpSlug('Straße Đurđevak Æble Øl Łódź Œuvre Þór Ðá'), 'strase-durdevak-aeble-ol-lodz-oeuvre-thor-da');
  assert.equal(wpSlug('Käse'), 'kase', 'not the de_DE "kaese"');
});

test('www and the bare domain are the same site; old URLs are counted by site', () => {
  assert.equal(siteOf('https://www.Old-Store.example/a'), 'old-store.example');
  assert.equal(siteOf('not a url'), '');
  assert.deepEqual(sites([at('/1'), 'https://www.a.example/2', 'https://b.example/3']), [['a.example', 2], ['b.example', 1]]);
});

test('bare paths in lists and crawl exports get a placeholder host', () => {
  assert.deepEqual(readUrls('/product/a/\nhttps://a.example/b/\n').urls, ['https://old-store.invalid/product/a/', 'https://a.example/b/']);
  assert.deepEqual(readUrls('Path,Clicks\n/product/a/,3\n').urls, ['https://old-store.invalid/product/a/']);
  assert.equal(classify('https://old-store.invalid/product/a/').from, '/product/a');
});

test('handles from full URLs and paths', () => {
  assert.deepEqual(readHandles('https://store.example/collections/park?page=2\nhttps://store.example/pages/about-us/\n/collections/snow/\nsale\n').handles, ['park', 'about-us', 'snow', 'sale']);
  assert.deepEqual(readHandles('URL handle\nhttps://store.example/collections/park\n').handles, ['park']);
});

// --- Regression tests from the second review (2026-12-14) ---

test('numbered duplicates: Shopify -1/-2 and WordPress -2/-3 are never matched by handle alone', () => {
  const urls = [at('/product/board/'), at('/product/board-2/'), at('/product/board-3/')];
  const r = plan(urls, { products: shop('board,Board,active,B1\nboard-1,Board,active,B2\nboard-2,Board,active,B3\n') });
  assert.equal(r.redirects.length, 0);
  assert.match(reasonOf(r, '/product/board'), /^Numbered duplicate/, 'WordPress may have published another one first');
  assert.match(reasonOf(r, '/product/board-2'), /^Numbered duplicate: WordPress and Shopify number duplicates differently/);
  assert.equal(r.review.find((x) => x.from === '/product/board-2').to, '/products/board-2', 'the handle is the suggestion');
  assert.match(reasonOf(r, '/product/board-3'), /^Numbered duplicate/);
  // A product that is really called "Board 1" is not a numbered duplicate.
  const own = plan([at('/product/board-1/')], { products: shop('board,Board,active,B1\nboard-1,Board 1,active,B2\n') });
  assert.deepEqual(own.redirects.map((x) => x.to), ['/products/board-1']);
});

test('renamed products: a name or title match is not sure when another old URL differs only by a number', () => {
  const urls = [at('/product/blue-mug/'), at('/product/blue-mug-2/')];
  // "Blue mug" was renamed "Ocean mug" (WordPress kept blue-mug); the new "Blue mug" got blue-mug-2.
  const bySku = plan(urls, {
    products: shop('ocean-mug-x,Ocean mug,active,X\nnew-blue-mug,Blue mug (new),active,Y\n'),
    wooProducts: woo('1,simple,X,Ocean mug\n2,simple,Y,Blue mug\n'),
  });
  assert.equal(bySku.redirects.length, 0);
  assert.match(reasonOf(bySku, '/product/blue-mug'), /^Another old product URL differs only by a number/);
  const byTitle = plan(urls, { products: shop('ocean-mug,Ocean mug,active,X\nblue-mug-new,Blue mug,active,Y\n') });
  assert.equal(byTitle.redirects.length, 0);
  assert.match(reasonOf(byTitle, '/product/blue-mug'), /^Another old product URL differs only by a number/);
  // Without the numbered twin the same title match is sure.
  assert.equal(plan([at('/product/blue-mug/')], { products: shop('blue-mug-new,Blue mug,active,Y\n') }).redirects.length, 1);
});

test('a title match is not sure when the old product\'s SKU is on no Shopify product', () => {
  const r = plan([at('/product/board/')], { products: shop('board-pro,Board,active,NEW-1\n'), wooProducts: woo('1,simple,OLD-1,Board\n') });
  assert.equal(r.redirects.length, 0);
  assert.equal(reasonOf(r, '/product/board'), 'The old product\'s SKU (OLD-1) is not on any Shopify product; the title match may be a different product');
  assert.equal(plan([at('/product/board/')], { products: shop('board-pro,Board,active,NEW-1\n'), wooProducts: woo('1,simple,,Board\n') }).redirects.length, 1, 'no SKU: nothing contradicts the title');
});

test('several old URLs to one product: the same-handle match stays, the others go to review', () => {
  const r = plan([at('/product/board/'), at('/product/board-pro/')], { products: shop('board-pro,Board,active,BP\n') });
  assert.deepEqual(r.redirects.map((x) => x.from), ['/product/board-pro']);
  assert.equal(reasonOf(r, '/product/board'), 'Another old URL already goes to this product (via same handle: /product/board-pro)');
  assert.deepEqual([r.counts.redirect, r.counts.review], [1, 1]);
  // No handle match among them: all of them go to review.
  const none = plan([at('/product/mug-red/'), at('/product/mug-blue/')], {
    products: shop('mug,Mug,active,M-R\nmug,,,M-B\n'),
    wooProducts: woo('1,simple,M-R,Mug red\n2,simple,M-B,Mug blue\n'),
  });
  assert.equal(none.redirects.length, 0);
  assert.match(reasonOf(none, '/product/mug-red'), /via same SKU \(M-B\): \/product\/mug-blue/);
  assert.match(reasonOf(none, '/product/mug-blue'), /via same SKU \(M-R\): \/product\/mug-red/);
});

test('WooCommerce variations are not products: no shared name, and their SKUs count for the parent', () => {
  const export_ = 'ID,Type,SKU,Name,Parent\n1,variable,J,Jacket,\n2,variation,J-S,Jacket,J\n3,"variation, virtual",J-M,Jacket - M,id:1\n4,variable,,Cap,\n5,variation,C-1,Cap,id:4\n';
  const wooProducts = readWooProducts(export_);
  assert.deepEqual(wooProducts.map((w) => [w.name, w.variationSkus]), [['Jacket', ['J-S', 'J-M']], ['Cap', ['C-1']]]);
  const r = plan([at('/product/jacket/'), at('/product/cap/')], { products: shop('winter-jacket,Jacket,active,J-S\nsun-cap,Cap,active,OTHER\n'), wooProducts });
  assert.deepEqual(r.redirects.map((x) => x.to), ['/products/winter-jacket'], 'not "several products share this name"');
  assert.match(reasonOf(r, '/product/cap'), /SKU \(C-1\) is not on any Shopify product/);
});

test('product base with %product_cat%: any number of category segments, the slug is the last one', () => {
  const cat = { product: 'product/%product_cat%' };
  const c = classify(at('/product/snow/park/board/'), cat);
  assert.deepEqual([c.type, c.slug], ['product', 'board']);
  assert.deepEqual([classify(at('/shop/snow/board/'), { product: 'shop/%product_cat%' }).slug], ['board']);
  assert.deepEqual([classify(at('/product/snow/board/amp/'), cat).type, classify(at('/product/snow/board/amp/'), cat).slug], ['below-product', 'board']);
  assert.equal(classify(at('/product-category/snow/'), cat).type, 'category');
  const products = shop('gloves,Gloves,active,G\nclassic-winter-gloves,Classic winter gloves,active,C\nloop-park-board,Loop,active,L\n');
  const urls = [at('/product/gloves/winter-gloves-classic/'), at('/product/boards/loop-park-board/')];
  assert.deepEqual(plan(urls, { products, bases: cat }).redirects.map((x) => x.to), ['/products/loop-park-board']);
  // Without the option: review, and the suggestion comes from the last segment, not the category.
  const r = plan(urls, { products });
  assert.equal(r.redirects.length, 0);
  assert.deepEqual(r.review.map((x) => x.to), ['/products/classic-winter-gloves', '/products/loop-park-board']);
  assert.match(r.review[0].reason, /%product_cat%/);
});

// WordPress remove_accents (wp-includes/formatting.php): the default spelling, and the locales that differ.
test('wpSlug follows remove_accents, with --wp-locale for de, da, ca, sr and bs', () => {
  assert.equal(wpSlug('Straße Kışlık Ħal Ŋ ſ ŧ'), 'strase-kislik-hal-n-s-t');
  assert.equal(wpSlug('Kışlık mont'), 'kislik-mont', 'ı is Latin: not kept as a letter of its own');
  assert.equal(wpSlug('Käse Straße Grüße Ölfaß', 'de'), 'kaese-strasse-gruesse-oelfass');
  assert.equal(wpSlug('Ærø Åben Øl', 'da'), 'aeroe-aaben-oel');
  assert.equal(wpSlug('Đak', 'sr'), 'djak');
  assert.equal(wpSlug('Đak', 'bs'), 'djak');
  assert.equal(wpSlug('Đak'), 'dak');
  const products = shop('pupil,Đak,active,D\n');
  assert.equal(plan([at('/product/djak/')], { products }).redirects.length, 0);
  assert.deepEqual(plan([at('/product/djak/')], { products, locale: 'sr' }).redirects.map((x) => x.to), ['/products/pupil']);
});

test('similar words: a number-only difference says so; the fallback stays review-only', () => {
  const index = productIndex(shop('loop-park-board,Loop park board,active,L\nsnow-board,Snow board,active,S\n'));
  const n = matchProduct('loop-park-board-2', index);
  assert.deepEqual([n.sure, n.why], [false, 'Differs only by a number: WordPress adds -2 to a second product with the same name']);
  const w = matchProduct('board-snow', index);
  assert.deepEqual([w.sure, w.why], [false, 'Check the match: similar words (100%)']);
});

test('similarity fallback scales: 10,000 products and 2,000 unmatched URLs in a few seconds', () => {
  const w = ['red', 'blue', 'board', 'snow', 'jacket', 'mug', 'classic', 'pro', 'lite', 'max', 'wool', 'glove', 'cap', 'hat', 'sock', 'tee'];
  const pick = (i, k) => Array.from({ length: k }, (_, j) => w[(i * 7 + j * 13 + (i >> j)) % w.length]).join('-');
  const products = Array.from({ length: 10000 }, (_, i) => ({ handle: `p-${i}-${pick(i, 3)}`, title: `${pick(i, 3)} ${i}`, status: 'active', published: true, skus: [`S${i}`] }));
  const urls = Array.from({ length: 2000 }, (_, i) => at(`/product/old-${pick(i + 5, 4)}-${i}/`));
  const t = performance.now();
  const r = plan(urls, { products });
  assert.equal(r.redirects.length, 0);
  assert.ok(performance.now() - t < 5000, `took ${Math.round(performance.now() - t)} ms`);
});

test('bare paths: printed as given in review.csv, and not counted as a site', () => {
  const urls = readUrls('/product/nope/\nhttps://old-store.example/product/a/\n').urls;
  assert.deepEqual(sites(urls), [['old-store.example', 1]]);
  assert.equal(plan(urls, { products: shop('a,A,active,A\n') }).review[0].url, '/product/nope/');
});

test('Shopify paths: reserved and untested (/a, /community, /tools), and more pages Shopify serves', () => {
  const r = plan(['/a/', '/community/x', '/tools/', '/carts/', '/application/'].map(at), { products: [], pages: ['a', 'community', 'tools', 'carts', 'application'] });
  for (const from of ['/a', '/community/x', '/tools']) assert.equal(reasonOf(r, from), 'Shopify reserves this path; not tested whether a redirect fires');
  for (const from of ['/carts', '/application']) assert.match(reasonOf(r, from), /not tested/, 'only paths below them were tested');
  assert.equal(classify(at('/carts/x')).type, 'other');
  for (const p of ['/collections/vendors', '/collections/types', '/account']) assert.equal(classify(at(`${p}/`)).type, 'taken');
  assert.equal(classify(at('/collections/vendors/x')).type, 'tag-filter');
  assert.equal(classify(at('/apps/x')).type, 'other');
});

test('handles: lower case; collections and pages files keep only their own kind', () => {
  assert.deepEqual(readHandles('﻿Handle\nPark\nSnowboards\n', 'collections'), { handles: ['park', 'snowboards'], ignored: 0 });
  const mixed = readHandles('https://s.example/collections/Park/products/board\n/pages/about\nhttps://s.example/products/board\nsale\n', 'collections');
  assert.deepEqual(mixed, { handles: ['park', 'sale'], ignored: 2 });
  assert.deepEqual(readHandles('/pages/about-us/\n/collections/park\n', 'pages'), { handles: ['about-us'], ignored: 1 });
});

test('CSV: a quote opens a quoted field only at its start', () => {
  assert.deepEqual(parseCsv('Handle,Title\na,12" board\nb,"B, c"\n'), [['Handle', 'Title'], ['a', '12" board'], ['b', 'B, c']]);
  assert.deepEqual(readShopifyProducts('Handle,Title,Status\na,12" board,active\nb,B,active\n').map((p) => p.handle), ['a', 'b']);
});

test('sitemaps: numeric entities in <loc>; sitemap and text files are skipped', () => {
  assert.deepEqual(readUrls('<urlset><url><loc>https://a.example/k&#228;se-&#xE4;/</loc></url><url><loc>https://a.example/?a=1&amp;lt;</loc></url></urlset>').urls,
    ['https://a.example/käse-ä/', 'https://a.example/?a=1&lt;']);
  const r = plan(['/sitemap_index.xml', '/product-sitemap.xml', '/robots.txt', '/sitemap.xml.gz'].map(at), { products: [] });
  assert.equal(r.counts.skipped, 4);
});

// --- Regression tests from the third review (2026-12-16) ---

// WordPress sanitize_title_with_dashes ("save" branch): most signs are removed, only some become "-".
test('wpSlug treats punctuation the way WordPress does', () => {
  const slugs = {
    '2,5 kg Dumbbell': '25-kg-dumbbell', '1.5 L Bottle': '1-5-l-bottle', 'A+B Board': 'ab-board', 'AT&T Case': 'att-case', 'AT&amp;T Case': 'att-case',
    'Salt & Pepper': 'salt-pepper', 'Snowboard™ Pro': 'snowboard-pro', '2×4 Plank': '2x4-plank', Ski_Wax: 'ski_wax', "Men's / Women’s": 'mens-womens',
    '50% Off Pack': '50-off-pack', 'Crème brûlée – 250 g': 'creme-brulee-250-g', 'Tee (Black)': 'tee-black', 'Wall-mount, 12" board': 'wall-mount-12-board',
    'A&nbsp;B': 'a-b', 'Rock<b>et</b>': 'rocket', '10 m² Net': '10-m²-net', '«Nuit» €5 £5': 'nuit-e5-5', 'Cà phê sữa': 'ca-phe-sua', 'Σαπούνι': 'σαπούνι', '-- Sale! --': 'sale',
  };
  for (const [name, slug] of Object.entries(slugs)) assert.equal(wpSlug(name), slug, name);
  for (const slug of Object.values(slugs)) assert.equal(wpSlug(slug), slug, 'a slug stays as it is');
  assert.equal(wpSlug('Col·lecció'), 'col·leccio');
  assert.equal(wpSlug('Col·lecció', 'ca'), 'colleccio');
});

const pairs = (r) => r.redirects.map((x) => [x.from, x.to]);

test('two names with the same WordPress slug: a handle match is not sure', () => {
  const products = shop('2-5-kg-dumbbell,"2,5 kg Dumbbell",active,D25\n25-kg-dumbbell,25 kg Dumbbell,active,D250\n');
  const urls = [at('/product/25-kg-dumbbell/'), at('/product/25-kg-dumbbell-2/')];
  const r = plan(urls, { products });
  assert.deepEqual(pairs(r), []);
  assert.match(reasonOf(r, '/product/25-kg-dumbbell'), /^The title of another Shopify product gives the same WordPress slug \(2-5-kg-dumbbell\)/);
  const withWoo = plan(urls, { products, wooProducts: woo('1,simple,D25,"2,5 kg Dumbbell"\n2,simple,D250,25 kg Dumbbell\n') });
  assert.deepEqual(pairs(withWoo), []);
  assert.match(reasonOf(withWoo, '/product/25-kg-dumbbell-2'), /D25 → 2-5-kg-dumbbell, D250 → 25-kg-dumbbell/);
  // Nothing else has the slug: still sure, by title, though the handle is spelled differently.
  assert.deepEqual(pairs(plan([urls[0]], { products: shop('2-5-kg-dumbbell,"2,5 kg Dumbbell",active,D25\n') })), [['/product/25-kg-dumbbell', '/products/2-5-kg-dumbbell']]);
});

test('a handle Shopify made from a title that WordPress spells differently is not sure', () => {
  const r = plan([at('/product/a-b-board/')], { products: shop('a-b-board,A+B Board,active,AB\n') });
  assert.deepEqual(pairs(r), []);
  assert.match(reasonOf(r, '/product/a-b-board'), /^Shopify made this handle from the title/);
  // A handle that doesn't come from the title was kept from WooCommerce: sure.
  assert.equal(plan([at('/product/ab-board/')], { products: shop('ab-board,A+B Board,active,AB\n') }).redirects.length, 1);
  assert.equal(plan([at('/product/board/')], { products: shop('board,Board Classic,active,B\n') }).redirects.length, 1);
});

test('slugs numbered by WordPress never go to a product that is really called "Board 2"', () => {
  const two = woo('1,simple,B1,Board\n2,simple,B2,Board\n');
  for (const handle of ['board-2', 'board-v2']) {
    const r = plan([at('/product/board-2/')], { products: shop(`board,Board,active,B1\nboard-blue,Board blue,active,B2\n${handle},Board 2,active,B3\n`), wooProducts: two });
    assert.deepEqual(pairs(r), [], handle);
    assert.match(reasonOf(r, '/product/board-2'), /^Numbered duplicate.*B1 → board, B2 → board-blue/);
  }
  // The first one was renamed in WooCommerce: no name gives "board-2", so WordPress added the number.
  const renamed = plan([at('/product/board-2/')], { products: shop('board,Board,active,B2\nboard-2,Board 2,active,B3\n'), wooProducts: woo('1,simple,B1,Classic\n2,simple,B2,Board\n') });
  assert.deepEqual(pairs(renamed), []);
  // Titles edited after the import: "board-1" shows that Shopify numbered these handles.
  const edited = plan([at('/product/board-2/')], { products: shop('board,Board Red,active,B1\nboard-1,Board Blue,active,B2\nboard-2,Board Green,active,B3\n') });
  assert.deepEqual(pairs(edited), []);
  // "Board 2" in WooCommerce too, and one "Board": a product of its own.
  const own = plan([at('/product/board/'), at('/product/board-2/')], { products: shop('board,Board,active,B1\nboard-2,Board 2,active,B2\n'), wooProducts: woo('1,simple,B1,Board\n2,simple,B2,Board 2\n') });
  assert.deepEqual(pairs(own), [['/product/board', '/products/board'], ['/product/board-2', '/products/board-2']]);
});

test('a handle that may have moved to a newer product is not sure', () => {
  // "Board" was renamed "Board Classic" and kept the slug "board"; the new "Board" got "board-2" in WordPress.
  const products = shop('board-classic,Board Classic,active,B1\nboard,Board,active,B2\n');
  const r = plan([at('/product/board/'), at('/product/board-2/')], { products });
  assert.deepEqual(pairs(r), []);
  assert.match(reasonOf(r, '/product/board'), /^Another old product URL differs only by a number/);
  // The WooCommerce product with this name is another Shopify product by SKU.
  const sku = plan([at('/product/mug/')], { products: shop('mug,New mug,active,M2\nold-mug,Old mug,active,M1\n'), wooProducts: woo('1,simple,M1,Mug\n') });
  assert.deepEqual(pairs(sku), []);
  assert.equal(sku.review[0].to, '/products/old-mug');
  assert.match(sku.review[0].reason, /has its SKU on another Shopify product \(M1 → old-mug\)/);
});

test('WooCommerce drafts are never a sure match', () => {
  const wooProducts = readWooProducts('ID,Type,SKU,Name,Published\n10,simple,JK-OLD,Snow Jacket Pro,1\n30,simple,JK-DRAFT,Snow Jacket,-1\n');
  for (const handle of ['jacket-new', 'snow-jacket']) {
    const r = plan([at('/product/snow-jacket/')], { products: shop(`snow-jacket-pro,Snow Jacket Pro,active,JK-OLD\n${handle},Snow Jacket,active,JK-DRAFT\n`), wooProducts });
    assert.deepEqual(pairs(r), [], handle);
    assert.match(reasonOf(r, '/product/snow-jacket'), /is a draft/);
  }
});

test('a Slug column in the WooCommerce file: the old product is known, whatever it is called now', () => {
  // "Mug" was renamed "Cup" (slug still "mug"); a newer product is now called "Mug" and has the slug "mug-new".
  const products = shop('cup,Cup,active,M1\nmug,Mug,active,M2\nhat,Hat,active,\n');
  const wooProducts = readWooProducts('id,type,name,slug,sku\n1,simple,Cup,mug,M1\n2,simple,Mug,mug-new,M2\n3,simple,Hat,old-hat,\n4,simple,Cap,cap,GONE\n');
  const r = plan(['/product/mug/', '/product/mug-new/', '/product/old-hat/', '/product/cap/', '/product/hat/'].map(at), { products, wooProducts });
  assert.deepEqual(pairs(r), [['/product/mug', '/products/cup'], ['/product/mug-new', '/products/mug'], ['/product/old-hat', '/products/hat']]);
  assert.match(reasonOf(r, '/product/hat'), /^No product in the WooCommerce file has this slug/);
});

const exported = (rows) => readWooProducts(`ID,Type,SKU,Name,Parent\n${rows}`);

test('variable products are found by the SKUs of their variations', () => {
  // The old "Board" is "Board classic" on Shopify now; the new "Board" is another product.
  const r = plan([at('/product/board/')], {
    products: shop('board-classic,Board classic,active,B-158\nboard-classic,,,B-162\nboard,Board,active,N1\n'),
    wooProducts: exported('1,variable,,Board,\n2,variation,B-158,Board - 158,id:1\n3,variation,B-162,Board - 162,id:1\n'),
  });
  assert.deepEqual(pairs(r), []);
  assert.equal(r.review[0].to, '/products/board-classic');
  // WP-CLI lists no variations: the parent's SKU isn't on Shopify, so name and handle decide.
  const wpCli = (rows) => readWooProducts(`id,name,slug,sku,type\n${rows}`);
  const same = plan([at('/product/tee/')], { products: shop('tee,Tee,active,T-M\ntee,,,T-L\n'), wooProducts: wpCli('1,Tee,tee,TEE,variable\n') });
  assert.deepEqual(pairs(same), [['/product/tee', '/products/tee']]);
  const other = plan([at('/product/tee/')], { products: shop('classic-tee,Classic tee,active,T-M\ntee-2026,Tee,active,N1\n'), wooProducts: wpCli('1,Tee,tee,,variable\n') });
  assert.deepEqual(pairs(other), [], 'the same name at another address is not enough');
  assert.match(reasonOf(other, '/product/tee'), /^A variable product, and the WooCommerce file has no SKUs of its variations/);
});

test('a name is not enough when the SKU says it is another product', () => {
  const wooProducts = woo('1,simple,,Mug\n2,simple,C1,Cup\n3,simple,H1,Hat\n');
  const r = plan([at('/product/mug/')], { products: shop('mug,Mug,active,C1\nhat,Hat,active,H1\n'), wooProducts });
  assert.deepEqual(pairs(r), []);
  assert.match(reasonOf(r, '/product/mug'), /belongs to a WooCommerce product with another name \("Cup"\)/);
  // The migration kept the SKUs, and this one is in no WooCommerce product: a new product with the old name.
  const added = plan([at('/product/mug/')], { products: shop('mug,Mug,active,NEW\nhat,Hat,active,H1\ncup,Cup,active,C1\n'), wooProducts });
  assert.match(reasonOf(added, '/product/mug'), /may be a new product/);
});

test('real slugs: two old products that are variants of one Shopify product both redirect', () => {
  const r = plan([at('/product/board-red/'), at('/product/board-blue/')], {
    products: shop('board,Board,active,R1\nboard,,,B1\n'),
    wooProducts: readWooProducts('id,name,slug,sku,type\n1,Board red,board-red,R1,simple\n2,Board blue,board-blue,B1,simple\n'),
  });
  assert.deepEqual(r.redirects.map((x) => x.to), ['/products/board', '/products/board']);
});

test('real slugs: a slug that is in the file twice goes to review', () => {
  const r = plan([at('/product/board/')], {
    products: shop('board,Board,active,B1\nboard-deluxe,Board Deluxe,active,B2\n'),
    wooProducts: readWooProducts('id,name,slug,sku,type\n1,Board,board,B1,simple\n2,Board Deluxe,board,B2,simple\n'),
  });
  assert.deepEqual(pairs(r), []);
  assert.match(reasonOf(r, '/product/board'), /have this slug \(B1 → board, B2 → board-deluxe\)/);
  // The same product twice, from overlapping pages of the list, is still one product.
  const twice = readWooProducts('id,name,slug,sku,type\n1,Board,board,B1,simple\n1,Board,board,B1,simple\n');
  assert.equal(twice.length, 1);
});

test('a number that belongs to the name is not a WordPress duplicate', () => {
  const r = plan([at('/product/vitamin-d/'), at('/product/vitamin-d-1000/')], {
    products: shop('vit-d,Vitamin D,active,V1\nvit-d-strong,Vitamin D 1000,active,V2\n'),
    wooProducts: woo('1,simple,V1,Vitamin D\n2,simple,V2,Vitamin D 1000\n'),
  });
  assert.deepEqual(pairs(r), [['/product/vitamin-d', '/products/vit-d'], ['/product/vitamin-d-1000', '/products/vit-d-strong']]);
  // Titles edited after the import: "board-1" shows that Shopify numbered "board" too.
  const edited = plan([at('/product/board/')], { products: shop('board,Board red,active,B1\nboard-1,Board blue,active,B2\n') });
  assert.deepEqual(pairs(edited), []);
});

test('long names are cut where WordPress cuts them (200 characters, percent-encoded)', () => {
  const name = 'Комплект постельного белья из сатина двуспальный';
  const slug = wpSlug(name);
  assert.equal(slug, 'комплект-постельного-белья-из-сатина');
  assert.ok(encodeURIComponent(slug).length <= 200);
  assert.equal(wpSlug('a'.repeat(250)).length, 200);
  assert.equal(wpSlug(`${'50% Off '.repeat(26)}Bundle`), `${'50-off-'.repeat(26)}bundle`, '% is removed before the cut');
  assert.deepEqual(pairs(plan([at(`/product/${encodeURIComponent(slug)}/`)], { products: shop(`linen,${name},active,L\n`) })).map((x) => x[1]), ['/products/linen']);
});

test('tag filter paths go to review; shared permalink bases are noticed', () => {
  const r = plan([at('/collections/snow/park/')], { products: [], collections: ['park'], bases: { category: 'collections' } });
  assert.deepEqual(pairs(r), []);
  assert.match(reasonOf(r, '/collections/snow/park'), /tag filter/);
  assert.equal(basesOverlap({ product: 'shop/%product_cat%', category: 'shop' }), true);
  assert.equal(basesOverlap({ product: 'shop/%product_cat%', category: 'shop/category' }), false);
  assert.equal(basesOverlap({}), false);
});

// --- The command line, against a local server (never a real store) ---

test('CLI: gzip sitemaps, a dead child sitemap, error messages, mixed sites', async () => {
  const { createServer } = await import('node:http');
  const { execFile } = await import('node:child_process');
  const { mkdtempSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { gzipSync } = await import('node:zlib');
  const run = (...args) => new Promise((done) => {
    execFile(process.execPath, [new URL('../redirects.mjs', import.meta.url).pathname, ...args], (error, stdout, stderr) => done({ code: error?.code ?? 0, stdout, stderr }));
  });
  const products = fixture('woo-sitemap-products.xml');
  let secretAsked = false;
  const server = createServer((req, res) => {
    const base = `http://127.0.0.1:${server.address().port}`;
    const sitemap = (urls) => `<urlset>${urls.map((u) => `<url><loc>${u}</loc></url>`).join('')}</urlset>`;
    if (req.url === '/index.xml') {
      res.end(`<sitemapindex>${['/encoded.xml.gz', '/plain.xml.gz', '/missing.xml', '/reset.xml', '/other.xml'].map((p) => `<sitemap><loc>${base}${p}</loc></sitemap>`).join('')}</sitemapindex>`);
    } else if (req.url === '/encoded.xml.gz') {
      res.writeHead(200, { 'Content-Encoding': 'gzip' }); res.end(gzipSync(products));
    } else if (req.url === '/plain.xml.gz') {
      res.writeHead(200, { 'Content-Type': 'application/x-gzip' }); res.end(gzipSync(sitemap(['https://www.old-store.example/about-us/'])));
    } else if (req.url === '/reset.xml') {
      req.socket.destroy();
    } else if (req.url === '/away-index.xml') {
      res.end(`<sitemapindex><sitemap><loc>${base}/away.xml</loc></sitemap><sitemap><loc>${base}/hop.xml</loc></sitemap></sitemapindex>`);
    } else if (req.url === '/away.xml') {
      // A child sitemap on the same site that redirects to another one: never requested there.
      res.writeHead(302, { Location: `http://localhost:${server.address().port}/secret.xml` }); res.end();
    } else if (req.url === '/hop.xml') {
      res.writeHead(301, { Location: '/ok.xml' }); res.end();
    } else if (req.url === '/secret.xml') {
      secretAsked = true; res.end(sitemap(['https://internal.example/product/secret/']));
    } else if (req.url === '/other.xml') {
      res.end(sitemap(['https://other.example/product/x/']));
    } else if (req.url === '/page.html' || req.url === '/html-index.xml') {
      // An HTML page (a 404 page, a bot check) whose text holds paths and URLs: never read as a list.
      res.end(req.url === '/page.html'
        ? '<!doctype html><html><body>\n/product/fake/\nhttps://evil.example/product/x\n</body></html>'
        : `<sitemapindex><sitemap><loc>${base}/page.html</loc></sitemap><sitemap><loc>${base}/ok.xml</loc></sitemap></sitemapindex>`);
    } else if (req.url === '/ok.xml') {
      res.end(sitemap(['https://old-store.example/product/summit-freeride/']));
    } else if (req.url === '/moved.xml') {
      // Redirects to another host name; the index there lists sitemaps on that host.
      res.writeHead(301, { Location: `http://localhost:${server.address().port}/local-index.xml` }); res.end();
    } else if (req.url === '/local-index.xml') {
      res.end(`<sitemapindex><sitemap><loc>http://localhost:${server.address().port}/ok.xml</loc></sitemap></sitemapindex>`);
    } else { res.writeHead(404); res.end(); }
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  try {
    const dir = mkdtempSync(join(tmpdir(), 'wtsr-'));
    const shopify = new URL('fixtures/shopify-products.csv', import.meta.url).pathname;
    const index = `http://127.0.0.1:${server.address().port}/index.xml`;
    const r = await run('--old', index, '--products', shopify, '--out', join(dir, 'out'));
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /^11 old URLs, 6 Shopify products/, 'both .gz sitemaps read, with and without Content-Encoding');
    assert.match(r.stdout, /- 1 duplicate$/m);
    assert.match(r.stderr, /Warning: skipped a sitemap: http:\/\/127\.0\.0\.1:\d+\/missing\.xml answered 404/);
    assert.match(r.stderr, /Warning: skipped a sitemap: Could not fetch http:\/\/127\.0\.0\.1:\d+\/reset\.xml: \S+/);
    assert.match(r.stderr, /2 sites: old-store\.example \(10\), other\.example \(1\)/);
    assert.match(r.stdout, /^Before adding reviewed rows, copy redirects\.csv to a new file: the next run overwrites .*out\/\.$/m);

    const port = server.address().port;
    const html = await run('--old', `http://127.0.0.1:${port}/page.html`, '--products', shopify, '--out', join(dir, 'out'));
    assert.equal(html.code, 1);
    assert.match(html.stderr, /Error: not a sitemap: http:\/\/127\.0\.0\.1:\d+\/page\.html \(got HTML\)/);
    const htmlChild = await run('--old', `http://127.0.0.1:${port}/html-index.xml`, '--products', shopify, '--out', join(dir, 'out'));
    assert.match(htmlChild.stderr, /Warning: skipped a sitemap: not a sitemap: .*page\.html \(got HTML\)/);
    assert.match(htmlChild.stdout, /^1 old URL,/);
    const moved = await run('--old', `http://127.0.0.1:${port}/moved.xml`, '--products', shopify, '--out', join(dir, 'out'));
    assert.match(moved.stdout, /^1 old URL,/, 'children on the host the index redirected to are read');
    assert.doesNotMatch(moved.stderr, /not on the same site/);

    const away = await run('--old', `http://127.0.0.1:${port}/away-index.xml`, '--products', shopify, '--out', join(dir, 'out'));
    assert.match(away.stderr, /skipped a sitemap: .*away\.xml: it redirects to another site/);
    assert.match(away.stdout, /^1 old URL,/, 'a redirect on the same site is followed');
    assert.equal(secretAsked, false);

    // Excel's plain "CSV" is not UTF-8.
    const cp1250 = join(dir, 'cp1250.csv');
    writeFileSync(cp1250, Buffer.concat([Buffer.from('Title,URL handle\n'), Buffer.from([0x8a]), Buffer.from('kafer wax,wax\n')]));
    assert.match((await run('--old', new URL('fixtures/woo-sitemap-products.xml', import.meta.url).pathname, '--products', cp1250, '--out', join(dir, 'x'))).stderr, /cp1250\.csv is not UTF-8/);

    // Bare paths next to full URLs of one store: no multi-site warning, and review.csv shows the path as given.
    const list = join(dir, 'list.txt');
    writeFileSync(list, '/product/nope/\nhttps://old-store.example/product/summit-freeride/\n');
    const cols = join(dir, 'cols.txt');
    writeFileSync(cols, 'Park\n/pages/about-us\n');
    const bare = await run('--old', list, '--products', shopify, '--collections', cols, '--out', join(dir, 'bare'));
    assert.equal(bare.code, 0, bare.stderr);
    assert.doesNotMatch(bare.stderr, /sites:/);
    assert.match(bare.stderr, /Warning: --collections: ignored 1 line: not a collection handle or a \/collections\/… URL/);
    assert.match(readFileSync(join(dir, 'bare', 'review.csv'), 'utf8'), /^\/product\/nope\/,\/product\/nope,No matching Shopify product,/m);

    assert.match((await run('--old', list, '--products', shopify, '--wp-locale', 'constructor')).stderr, /--wp-locale must be/);
    assert.match((await run('--old', list, '--products', shopify, '--wp-locale', 'fr')).stderr, /--wp-locale must be one of: de, da, ca, sr, bs/);
    assert.match((await run('--old', list, '--products', shopify, '--product-base', '%product_cat%/item')).stderr, /%product_cat% must come last/);

    const local = join(dir, 'local.xml.txt');
    writeFileSync(local, gzipSync(products));
    assert.match((await run('--old', local, '--products', shopify, '--out', join(dir, 'out'))).stdout, /^9 old URLs/, 'a local gzip file without .gz in its name');

    // A port that was free a moment ago: nothing answers there.
    const closed = createServer();
    await new Promise((ok) => closed.listen(0, '127.0.0.1', ok));
    const free = closed.address().port;
    await new Promise((ok) => closed.close(ok));
    const dead = await run('--old', `http://127.0.0.1:${free}/sitemap.xml`, '--products', shopify, '--out', join(dir, 'out'));
    assert.equal(dead.code, 1);
    assert.match(dead.stderr, new RegExp(`Could not fetch http://127\\.0\\.0\\.1:${free}/sitemap\\.xml: ECONNREFUSED`));

    const missing = await run('--old', local, '--products', join(dir, 'nope.csv'), '--out', join(dir, 'out'));
    assert.match(missing.stderr, /Could not read --products .*nope\.csv: ENOENT/);
    writeFileSync(join(dir, 'woo.csv'), 'ID;Typ;Artikelnummer\n1;simple;A\n');
    const badWoo = await run('--old', local, '--products', shopify, '--woo-products', join(dir, 'woo.csv'), '--out', join(dir, 'out'));
    assert.match(badWoo.stderr, /--woo-products .*woo\.csv: The WooCommerce export needs the columns "Name" and "SKU"; found: ID, Typ, Artikelnummer/);
  } finally {
    server.close();
  }
});
