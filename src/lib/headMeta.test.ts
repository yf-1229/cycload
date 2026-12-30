import test from 'node:test'
import assert from 'node:assert/strict'
import { translate } from './i18n.ts'

// The two entry documents (index.html = ja, en/index.html = en) are static
// heads hand-written next to each other, so nothing in the build cross-checks
// them: a lang/canonical/hreflang/OGP drift between the two ships silently.
// These tests pin the contract both pages must keep: each declares its own
// language, its own canonical, the same hreflang set pointing at the two
// real URLs, and OGP/title/description values that match the one i18n
// dictionary (meta.title / meta.description).

const ROOT = new URL('../../', import.meta.url).pathname

async function readRepoFile(path: string): Promise<string> {
  const { readFile } = await import('node:fs/promises')
  return readFile(ROOT + path, 'utf8')
}

async function fileExists(path: string): Promise<boolean> {
  const { access } = await import('node:fs/promises')
  try { await access(ROOT + path); return true } catch { return false }
}

function attr(tag: string, name: string): string | null {
  return tag.match(new RegExp(`${name}="([^"]*)"`))?.[1] ?? null
}

function metaContent(html: string, key: string, byProperty = false): string | null {
  const pattern = byProperty ? `property="${key}"` : `name="${key}"`
  const tag = html.match(new RegExp(`<meta ${pattern} content="([^"]*)"`))?.[0]
  return tag ? attr(tag, 'content') : null
}

function linkHref(html: string, rel: string, extra = ''): string | null {
  const tag = html.match(new RegExp(`<link rel="${rel}"${extra}[^>]*>`))?.[0]
  return tag ? attr(tag, 'href') : null
}

const PAGES = [
  { file: 'index.html', lang: 'ja', canonical: 'https://cycload.branchead.com/' },
  { file: 'en/index.html', lang: 'en', canonical: 'https://cycload.branchead.com/en/' },
] as const

test('each entry page declares its own lang and canonical', async () => {
  for (const page of PAGES) {
    const html = await readRepoFile(page.file)
    assert.equal(html.match(/<html lang="([^"]*)">/)?.[1], page.lang, `${page.file} lang`)
    assert.equal(linkHref(html, 'canonical'), page.canonical, `${page.file} canonical`)
  }
})

test('hreflang alternates are identical on both pages and point at real URLs', async () => {
  const canonicals: string[] = PAGES.map((page) => page.canonical)
  const seen: Record<string, Record<string, string>> = {}
  for (const page of PAGES) {
    const html = await readRepoFile(page.file)
    const alternates: Record<string, string> = {}
    for (const tag of html.matchAll(/<link rel="alternate" hreflang="([^"]*)" href="([^"]*)"\s*\/?>/g)) {
      alternates[tag[1]] = tag[2]
    }
    // ja, en and x-default, each pointing at one of the two canonical URLs.
    assert.deepEqual(Object.keys(alternates).sort(), ['en', 'ja', 'x-default'], `${page.file} hreflang set`)
    assert.equal(alternates.ja, 'https://cycload.branchead.com/', `${page.file} hreflang ja`)
    assert.equal(alternates.en, 'https://cycload.branchead.com/en/', `${page.file} hreflang en`)
    assert.equal(alternates['x-default'], 'https://cycload.branchead.com/', `${page.file} hreflang x-default`)
    for (const href of Object.values(alternates)) assert.ok(canonicals.includes(href), `${page.file} hreflang href ${href} is not a canonical URL`)
    seen[page.file] = alternates
  }
  assert.deepEqual(seen['index.html'], seen['en/index.html'], 'hreflang sets differ between ja and en pages')
})

test('OGP, description and title match the i18n dictionary for the page language', async () => {
  for (const page of PAGES) {
    const html = await readRepoFile(page.file)
    const title = html.match(/<title>([^<]*)<\/title>/)?.[1]
    assert.equal(title, translate('meta.title', {}, page.lang), `${page.file} <title>`)
    assert.equal(metaContent(html, 'description'), translate('meta.description', {}, page.lang), `${page.file} meta description`)
    assert.equal(metaContent(html, 'og:title', true), translate('meta.title', {}, page.lang), `${page.file} og:title`)
    assert.equal(metaContent(html, 'og:description', true), translate('meta.description', {}, page.lang), `${page.file} og:description`)
    assert.equal(metaContent(html, 'og:url', true), page.canonical, `${page.file} og:url`)
    assert.equal(metaContent(html, 'og:locale', true), page.lang === 'en' ? 'en_US' : 'ja_JP', `${page.file} og:locale`)
    assert.equal(metaContent(html, 'og:type', true), 'website', `${page.file} og:type`)
    assert.equal(metaContent(html, 'og:site_name', true), 'Cycload', `${page.file} og:site_name`)
    assert.equal(metaContent(html, 'twitter:card'), 'summary_large_image', `${page.file} twitter:card`)
  }
})

test('og:locale:alternate points at the other page locale on both pages', async () => {
  for (const page of PAGES) {
    const html = await readRepoFile(page.file)
    const expected = page.lang === 'en' ? 'ja_JP' : 'en_US'
    assert.equal(metaContent(html, 'og:locale:alternate', true), expected, `${page.file} og:locale:alternate`)
  }
})

test('referenced head assets exist in public/', async () => {
  for (const page of PAGES) {
    const html = await readRepoFile(page.file)
    for (const href of [linkHref(html, 'icon'), linkHref(html, 'apple-touch-icon'), metaContent(html, 'og:image', true)]) {
      assert.ok(href, `${page.file} missing asset link`)
      const path = new URL(href!, 'https://cycload.branchead.com').pathname
      assert.ok(await fileExists(`public${path}`), `${page.file} references ${path} but public${path} does not exist`)
    }
    assert.equal(metaContent(html, 'og:image:width', true), '1200', `${page.file} og:image:width`)
    assert.equal(metaContent(html, 'og:image:height', true), '630', `${page.file} og:image:height`)
  }
})
