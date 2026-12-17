# WooCommerce to Shopify redirects

Turns the old URLs of a WooCommerce store into a Shopify URL redirect import file, so links and search rankings keep working after a migration.

It matches each old product, category and page URL to the new Shopify URL. A match it is sure of goes into `redirects.csv`, ready to import in the Shopify admin. Everything else goes into `review.csv` with the reason and, where there is one, a suggested target.

Node.js 22 or newer, no packages to install.

## Usage

1. Export the products from Shopify: **Products → Export → CSV**.
2. Get the old URLs: the WooCommerce site's sitemap (`/wp-sitemap.xml`, or `/sitemap_index.xml` with Yoast and Rank Math), a list with one URL or path per line, or a crawl export (for example Screaming Frog's "Internal" CSV). A crawl or a Search Console export also catches old URLs that are no longer in the sitemap. Lists and crawl exports are read from files; a URL given to `--old` must be an XML sitemap.
3. Check the store's permalink bases in WordPress: **Settings → Permalinks**, "Product base", "Product category base" and "Product tag base". The defaults are `product`, `product-category` and `product-tag`, but WooCommerce translates them in stores that don't run in English (a Slovenian store may use `izdelek`), so pass whatever the store uses. If the product base contains `%product_cat%` (product URLs with the category in them, like `/product/snowboards/park/loop-board/`), pass it as it is: `--product-base product/%product_cat%`.
4. Run:

```bash
node redirects.mjs --old https://old-store.example/wp-sitemap.xml --products products_export.csv
```

5. Copy `out/redirects.csv` to a new file outside `out/` first: the next run overwrites `out/`, and your additions with it. Then check `out/review.csv`. For each row you decide on, add a line to your copy with the row's "Redirect from" and your chosen target (the "Suggested target" or another path) as "Redirect to". Then import your copy: **Content → Menus → URL redirects → Import** in the Shopify admin.

| Option | What it does |
|---|---|
| `--old FILE\|URL` | Old URLs: a sitemap or sitemap index (also `.xml.gz`), a list, or a crawl CSV. Repeat for more sources. A URL must answer with an XML sitemap (an HTML page is an error, not a list). A remote sitemap index is followed on its own site (`www.` or not, after redirects); a child sitemap that can't be read is reported and skipped. |
| `--products FILE` | Shopify product export (current "URL handle" / "SKU" / "Published on online store" columns, or the older "Handle" / "Variant SKU" / "Published") |
| `--woo-products FILE` | Optional: WooCommerce product export (**Products → Export**), to match products by SKU when the Shopify handle differs from the old slug. Needs the "Name" and "SKU" columns. With a "Slug" column as well, the old product is known for certain ([below](#real-slugs-the-safest-match)). |
| `--collections FILE` | Optional: Shopify collection handles, one per line, or a CSV with a Handle column. Full URLs and paths (`https://store.example/collections/park`, `/collections/park`) work too. Lines that are other URLs (`/pages/…`, `/products/…`) are left out with a warning. |
| `--pages FILE` | Optional: Shopify page handles, the same way (with `/pages/…` URLs) |
| `--product-base`, `--category-base`, `--tag-base` | The store's WooCommerce permalink bases, if they are not `product`, `product-category`, `product-tag`. Upper or lower case doesn't matter, and a base may have several parts (`--product-base shop/item`). A product base ending in `%product_cat%` (`product/%product_cat%`, `shop/%product_cat%`) takes any number of category segments after the fixed part; the last segment is the product. |
| `--wp-locale de\|da\|ca\|sr\|bs` | The WordPress site language, if it is one that spells slugs its own way (see below) |
| `--out DIR` | Where to write the two files (default `out`) |

Shopify has no export for collection and page handles. Copy each handle from the admin (the end of the collection's or page's URL, or the "URL handle" field under search engine listing), or use an export from a bulk import/export app if the store has one. A list of the live URLs works as well. List only collections and pages that are live on the Online Store: a collection not available on the Online Store sales channel or a hidden page returns 404, so a redirect to it would end on a 404.

CSV files may be separated by `,` or by `;` (as Excel saves them in many European locales). Save them as UTF-8 ("CSV UTF-8" in Excel); the tool warns when a file is not.

Example output on the sample data in `test/fixtures`:

```
$ node redirects.mjs --old test/fixtures/woo-sitemap-products.xml --old test/fixtures/woo-sitemap-other.xml --products test/fixtures/shopify-products.csv --woo-products test/fixtures/woo-products.csv --collections test/fixtures/shopify-collections.txt --pages test/fixtures/shopify-pages.csv
21 old URLs, 6 Shopify products
- 7 redirects ready to import: out/redirects.csv
- 10 to review by hand: out/review.csv
- 3 skipped (home page, feeds, pagination, cart, account, WordPress files, .xml and .txt files)
- 1 duplicate
Before adding reviewed rows, copy redirects.csv to a new file: the next run overwrites out/.
```

## How it matches

| Old URL | Goes to | Sure when |
|---|---|---|
| `/product/{slug}/` | `/products/{handle}` | the handle equals the slug (as written, or made into a slug); or, with `--woo-products`, a SKU of the old product or its variations is on one Shopify product; or the Shopify title gives the same slug |
| `/product-category/…/{slug}/` | `/collections/{handle}` | a handle in `--collections` equals the last part of the path |
| `/{slug}/` (one level, a WordPress page) | `/pages/{handle}` | a handle in `--pages` equals the slug |

The WooCommerce export has no slug column, so the SKU match goes through the product name: WordPress makes the slug from the name when the product is first published, and so does this tool. A product renamed later keeps its old slug, so the name match is only a strong hint. It is sure when exactly one WooCommerce product has that name and its SKUs are on exactly one Shopify product. Variation rows in the export are not products of their own; their SKUs count as the parent's. Two products with the same name get the slugs `name` and `name-2` in WordPress, so a name shared by several products goes to `review.csv`. So does a SKU on several Shopify products, a title several Shopify products share, and a product that is a draft or pending in WooCommerce.

Matches that look sure but can point to the wrong product also go to `review.csv`:

- **Two names with the same slug**: WordPress makes `25-kg-dumbbell` from both "25 kg Dumbbell" and "2,5 kg Dumbbell". When the title of another Shopify product gives the old slug too, even the same handle is not sure.
- **A handle Shopify made from the title**: Shopify makes `a-b-board` from "A+B Board", WordPress `ab-board`. So an old `a-b-board` was another product.
- **Numbered duplicates**: Shopify numbers duplicate handles `-1`, `-2`, WordPress numbers duplicate slugs `-2`, `-3`. An old `board-2` is not taken as the handle `board-2`, or as a product called "Board 2", when several products are called "Board" or Shopify numbered the handles itself. With `--woo-products`, the reason lists the products with that name and where their SKUs are now.
- **Another old URL that differs only by a number** (`blue-mug` and `blue-mug-2`), when no product is called "Blue mug 2": the name may have moved to the newer product when the older one was renamed.
- **An old SKU on another product**: with `--woo-products`, the same handle is not sure when the old product's SKU is on a different Shopify product. A name match is not sure either when the Shopify product's SKU belongs to another WooCommerce product, or to none in a store that kept its SKUs.
- **An old SKU missing on Shopify**: with `--woo-products`, a title match is not sure when none of the old product's SKUs is on any Shopify product.
- **Several old URLs to one product**: a match by the product's own handle keeps its redirect; the other old URLs that reached the same product by name, SKU or title are listed for review.

A product that only shares most words with the old slug (for example `loop-park-board-2` and `loop-park-board`) is a suggestion in `review.csv`, never an automatic redirect. WordPress adds `-2` to duplicate slugs, so that can be a different product.

### Real slugs: the safest match

Names are not enough when a product was renamed and a newer one took over its old name: the old URL can then look like a sure match for the newer product. The real slugs settle that. WooCommerce's CSV export doesn't have them, but a list from [WP-CLI](https://developer.woocommerce.com/docs/wc-cli/cli-overview/) does. (The options below are from WooCommerce's source; this command was not tested.)

```bash
wp wc product list --user=1 --fields=id,name,slug,sku,type --format=csv --per_page=100 --page=1
```

It lists 100 products at a time, so repeat with `--page=2` and so on, and join the files under one header line. Pass the file with `--woo-products`. An old product URL is then sure when:

- the SKU of the product with that slug is on exactly one Shopify product, or
- it has no SKU, and exactly one product on each side has its name, or
- it is a variable product (WP-CLI doesn't list its variations' SKUs), and the Shopify product has the same name and the same handle.

Everything else goes to review: also an old URL that isn't in the file, and a slug that several products in the file share.

`node simulate.mjs` checks this on 20,000 made-up small stores full of similar names, renamed products, drafts, variable products and products added later. With real slugs, 33 of 57,657 sure redirects went to another product than the old one, and in all 33 the old product was deleted and a new one has the same name and handle. Without them, up to about 4% did, depending on how the store was migrated. Real stores are much easier than these, but without real slugs, look through `redirects.csv` before you import it.

### How slugs are made

Slugs are made the way WordPress makes them (`remove_accents` and `sanitize_title_with_dashes`). Spaces, dashes, `/` and `.` become `-`; other signs are removed (`2,5 kg` → `25-kg`, `A+B` → `ab`), `×` becomes `x` and `_` stays. WordPress cuts slugs at 200 characters, where a Cyrillic letter counts as 6. Letters are lower case with accents removed, `ß` → `s`, `æ` → `ae`, `ø` → `o`, `đ` → `d`, `ı` → `i` and so on. A few WordPress languages spell some letters differently; pass the site's language with `--wp-locale`:

| `--wp-locale` | WordPress locales | Spelled |
|---|---|---|
| `de` | German (`de_DE`, `de_CH`, `de_AT`, …) | `ä` → `ae`, `ö` → `oe`, `ü` → `ue`, `ß` → `ss` |
| `da` | Danish (`da_DK`) | `æ` → `ae`, `ø` → `oe`, `å` → `aa` |
| `ca` | Catalan (`ca`) | `l·l` → `ll` |
| `sr`, `bs` | Serbian (`sr_RS`), Bosnian (`bs_BA`) | `đ` → `dj` |

Cyrillic, Greek, Chinese and other non-Latin letters are kept as they are, as WordPress keeps them.

Multilingual stores (WPML or Polylang URLs like `/de/produkt/…`) and Shopify Markets language prefixes are not handled: run the tool once per language with that language's bases, or map those URLs by hand.

`review.csv` also lists:

- **Shopify products that are not live**: draft or archived, or not published on the Online Store. Their page returns 404, so a redirect to them would end on a 404. Unlisted products are live (their page opens from a direct link), so they get redirects.
- **Pages below a product** (`/product/board/board-image/`, `/product/board/amp/`, `/product/board/comment-page-2/`): attachment pages and extras, with a product as the suggested target (the last part of the path if it names a product, otherwise the product above it). If the product permalinks include the category (`/product/snowboards/loop-board/`) and `--product-base` doesn't say so, every product URL lands here; pass `--product-base product/%product_cat%`.
- **Plain WordPress links on the home page** (`/?p=123`, `/?product=…`): Shopify always answers `/` with the home page, so these can't be redirected. The suggested target only tells you which product it was.
- **Paths Shopify already uses**: `/shop`, `/products`, `/collections`, `/collections/all`, `/collections/vendors`, `/collections/types`, `/search` and `/account` are pages on every Shopify store, so a redirect from them never fires. Paths under `/services/` can't be redirected either.
- **Collection paths with a second part** (`/collections/snow/park`, from an old category base `collections`): Shopify reads the second part as a tag filter and, by its help page, never redirects from it.
- **Paths Shopify reserves, untested**: `/a`, `/community` and `/tools` (and paths under them), and the bare `/apps`, `/application`, `/carts` and `/orders`, are on Shopify's list of reserved paths, and it was not tested whether a redirect from them fires.
- **Product tags, blog posts and anything else**: Shopify has no tag pages, and blog URLs need the blog's handle, so these are left to you. Many unknown URLs usually mean the permalink bases need to be passed.

Skipped: the home page, feeds, pagination, the cart, checkout and account pages, WordPress files (`/wp-content/…`, `/wp-json/…`), and `.xml` and `.txt` files (sitemaps, `robots.txt`). An old URL that is already the same URL on Shopify (an old product base `products`, for example) needs no redirect and is left out.

If the old URLs come from more than one site (another domain, a staging site), the tool warns and lists the sites with their counts; check the list before you import. Bare paths in a list (`/product/board/`) are read as paths on the old store, are not counted as a site, and appear in `review.csv` as they were given.

## Before you import

- Shopify only follows a redirect when the old path returns 404 on the new store. Import after the products, collections and pages exist, and test a few old URLs on the live domain.
- If a "Redirect from" path already has a redirect in Shopify, the import changes that redirect's target.
- If you hide a product or collection and redirect its URL, Shopify deletes that redirect when you make it visible again.
- Shopify allows 100,000 URL redirects per store (more on Shopify Plus).
- Paths in `redirects.csv` are written the way Shopify stores them on import: lower case, no trailing slash, special characters encoded (`/product/%c5%a1kafer-wax`).

## What Shopify does with these redirects

Shopify's help page leaves some of this open, so it was tested on a development store on 2026-12-14 by importing test redirects and requesting each variant:

| Case | Result |
|---|---|
| Redirect type | `301` (permanent) |
| Trailing slash | Removed on import; `/old/path/` and `/old/path` both redirect |
| Upper and lower case | Lowered on import; `/OLD/Path` redirects too |
| `š` and other special characters | Encoded on import (`%c5%a1`); both spellings of the encoding redirect |
| Query on the old URL (`/old/path?utm_source=x`) | Redirects, and the query is passed on to the new URL |
| Redirect from a path with a query (`/old/path?product=a`) | Only that exact query redirects; this tool writes the bare path instead, which covers every query |
| `/?p=123` | Never redirects: the home page exists |
| `/shop/old-product`, `/apps/…`, `/application/…`, `/cart/…`, `/carts/…`, `/orders/…`, `/products/…`, `/collections/…` | Redirect when the path returns 404 (tested on a store with no apps), although the help page lists some of these prefixes as blocked |
| `/services/…` | Never redirects |
| `/shop` | Never redirects: Shopify has a page there |

So a WooCommerce store that used `/shop/` as its product base keeps its product URLs; only the `/shop` page itself needs a link change.

## Tests

```bash
node --test
```

## License

MIT, see [LICENSE](LICENSE).
