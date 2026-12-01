import test from 'node:test'
import assert from 'node:assert/strict'
import { copyFile, mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { attachmentUrl, buildPoem, cleanPoemFormatting, downloadPhoto, extractPoemPhotos, imageExtension, parseIssue, photoUrls } from './build-poem.mjs'

const first = 'https://github.com/user-attachments/assets/11111111-1111-1111-1111-111111111111'
const second = 'https://github.com/user-attachments/assets/22222222-2222-2222-2222-222222222222'
const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64')
const data = { week: '5', season: '2026', date: '2026-10-06', title: 'Z’s "North"', matchup: '_No response_', accentTeam: 'ravens', poem: 'First line,\nSecond line.\n\nNext stanza.' }
const okFetch = async () => new Response(gif)

test('cleans generator Markdown and escaped formatting without changing poem words', () => {
  const source = '\\# AFC North Recap Week 12 - 11/29/2026\\\n\\*"Thanksgiving Turmoil"\\*\\\n\\\n\\## Broncos @ Steelers — Ice Cream\\\n\\\nRodgers took the reins,  \\nAnother line.  \n\\*\\*27-5 — the Steel Curtain settled the score.\\*\\*\\\n\\\n\\---\\\n\\\n**Standings:** Bengals **8-3** | Steelers **7-4**'
  const result = cleanPoemFormatting(source)
  assert.ok(result.startsWith('AFC North Recap Week 12 - 11/29/2026\n"Thanksgiving Turmoil"\n\nBroncos @ Steelers — Ice Cream'))
  assert.ok(result.includes('27-5 — the Steel Curtain settled the score.'))
  assert.ok(result.endsWith('Standings: Bengals 8-3 | Steelers 7-4'))
  assert.ok(!result.includes('**'))
  assert.ok(!result.includes('\n---'))
  assert.equal(cleanPoemFormatting(result), result)
})

test('preserves plain verse punctuation, scores, and stanza breaks', () => {
  const plain = "We're 8-3 | they're 7-4 — that's football!\nC# and player_name stay.\n\nOne * lone star.\nA path: C:\\photos\\game.png"
  assert.equal(cleanPoemFormatting(plain), plain)
  assert.equal(cleanPoemFormatting('```markdown\n# Title\n\n***Victory***\n\n___Defeat___\n```'), 'Title\n\nVictory\n\nDefeat')
  assert.equal(cleanPoemFormatting('Line one  \\\n\\\nLine two  '), 'Line one\n\nLine two')
})

test('formatted poem uploads still import images and save clean text', async t => {
  const root = await workspace(t)
  const result = await buildPoem({ ...data, poem: `# Game recap\n\n**27-5**\n\n---\n\n![Photo](${first})` }, root, okFetch)
  assert.equal(result.photoCount, 1)
  const saved = await readFile(join(root, 'content/poems/2026-week-05.md'), 'utf8')
  assert.ok(saved.endsWith('Game recap\n\n27-5\n'))
})

const simpleIssue = {
  title: 'The North Strikes Back',
  created_at: '2026-12-01T02:00:00Z',
  body: "### Week number\n\n12\n\n### Which team's colors should theme this week's page?\n\nsteelers\n\n### The poem\n\nFirst line\nSecond line\n\n### A heading inside the poem\n\nFinal stanza\n\n### Postgame reel photos (optional)\n\n_No response_\n\n### Date override (optional)\n\n_No response_",
}

test('simplified issue derives Eastern submission date, season, and title', async t => {
  const parsed = parseIssue(simpleIssue)
  assert.equal(parsed.title, simpleIssue.title)
  assert.equal(parsed.date, '2026-11-30')
  assert.equal(parsed.season, '2026')
  assert.equal(parsed.poem, 'First line\nSecond line\n\n### A heading inside the poem\n\nFinal stanza')
  const root = await workspace(t)
  assert.equal((await buildPoem(parsed, root)).slug, '2026-week-12')
  const text = await readFile(join(root, 'content/poems/2026-week-12.md'), 'utf8')
  assert.ok(text.includes('title: "The North Strikes Back"'))
  assert.ok(text.includes('matchup: ""'))
})

test('automatic recap weeks align Sunday through Saturday and respect overrides', async t => {
  const root = await workspace(t)
  await buildPoem({ ...data, week: '1', date: '2026-09-14' }, root)
  for (const [date, week] of [['2026-09-19', '01'], ['2026-09-20', '02'], ['2026-09-21', '02'], ['2026-09-22', '02'], ['2026-11-30', '12'], ['2027-01-11', '18']]) {
    assert.equal((await buildPoem({ ...data, week: '', date }, root)).slug, `2026-week-${week}`)
  }
  assert.equal((await buildPoem({ ...data, week: '11', date: '2026-11-30' }, root)).slug, '2026-week-11')
  await assert.rejects(buildPoem({ ...data, week: '', date: '2026-08-01' }, root), /outside/)
  await assert.rejects(buildPoem({ ...data, week: '', season: '2027', date: '2027-09-13' }, root), /first recap/)
  const parsed = parseIssue({ ...simpleIssue, body: simpleIssue.body.replace('### Week number\n\n12', '### Week override (optional)\n\n_No response_') })
  assert.equal((await buildPoem(parsed, root)).slug, '2026-week-12')
})

test('title-only edits use the new title but preserve submission date and season', () => {
  const parsed = parseIssue({ ...simpleIssue, title: 'Updated title', updated_at: '2027-09-01T12:00:00Z' })
  assert.equal(parsed.title, 'Updated title')
  assert.equal(parsed.date, '2026-11-30')
  assert.equal(parsed.season, '2026')
})

test('January and February use the prior season, with timezone boundary and DST coverage', () => {
  for (const [created_at, date, season] of [
    ['2027-01-01T02:00:00Z', '2026-12-31', '2026'],
    ['2027-01-05T15:00:00Z', '2027-01-05', '2026'],
    ['2027-02-08T15:00:00Z', '2027-02-08', '2026'],
    ['2027-09-14T03:30:00Z', '2027-09-13', '2027'],
  ]) {
    const parsed = parseIssue({ ...simpleIssue, created_at })
    assert.equal(parsed.date, date)
    assert.equal(parsed.season, season)
  }
})

test('one optional override supplies both date and season; invalid overrides fail', async t => {
  const root = await workspace(t)
  const body = simpleIssue.body.replace(/### Date override \(optional\)[\s\S]*$/, '### Date override (optional)\n\n2025-01-06')
  const parsed = parseIssue({ ...simpleIssue, body })
  assert.equal(parsed.date, '2025-01-06')
  assert.equal(parsed.season, '2024')
  assert.equal((await buildPoem(parsed, root)).slug, '2024-week-12')
  await assert.rejects(buildPoem(parseIssue({ ...simpleIssue, body: body.replace('2025-01-06', '2025-02-30') }), root), /real date/)
})

test('legacy issues retain explicit title, date, season, and matchup on edits', () => {
  const body = `### Week number\n\n5\n\n### Season year\n\n2024\n\n### Date\n\n2025-01-06\n\n### Poem title\n\nLegacy title\n\n### Matchup or score line (optional)\n\nBAL 24 - CIN 17\n\n### Which team's colors should theme this week's page?\n\nravens\n\n### The poem\n\nFirst line\nSecond line\n\n### Postgame reel photos (optional)\n\n![image](${first})`
  const parsed = parseIssue({ ...simpleIssue, title: 'New poem', body })
  assert.equal(parsed.title, 'Legacy title')
  assert.equal(parsed.date, '2025-01-06')
  assert.equal(parsed.season, '2024')
  assert.equal(parsed.matchup, 'BAL 24 - CIN 17')
  assert.deepEqual(photoUrls(parsed.photos), [first])
})

async function workspace(t) {
  const root = await mkdtemp(join(tmpdir(), 'poem-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

test('accepts Markdown, GitHub HTML, legacy URLs, and deduplicates in order', () => {
  const legacy = 'https://user-images.githubusercontent.com/123/photo.png'
  assert.deepEqual(photoUrls(`![game](${first})\n<img width="800" src="${second}" />\n${first}\n${legacy}`), [first, second, legacy])
  assert.deepEqual(photoUrls('_No response_'), [])
  assert.deepEqual(photoUrls(''), [])
})

test('rejects unsupported sources, credentials, unfinished uploads, and excessive counts', () => {
  for (const url of ['http://github.com/user-attachments/assets/123', 'https://localhost/image.png', 'https://github.com.evil.test/image.png', 'https://github.com/owner/repo', 'https://user:pass@user-images.githubusercontent.com/a', 'https://user-images.githubusercontent.com:444/a']) {
    assert.throws(() => attachmentUrl(url))
  }
  assert.throws(() => photoUrls('Uploading photo.png...'))
  assert.throws(() => photoUrls(Array.from({ length: 11 }, (_, i) => `https://user-images.githubusercontent.com/123/${i}.png`).join('\n')))
})

test('downloads extensionless attachments and validates redirected hosts', async () => {
  let calls = 0
  const photo = await downloadPhoto(first, async (url, options) => {
    assert.equal(options.redirect, 'manual')
    assert.equal(options.headers, undefined, 'No credentials are forwarded')
    if (++calls === 1) return new Response(null, { status: 302, headers: { location: 'https://private-user-images.githubusercontent.com/123/image?token=test' } })
    return new Response(gif)
  })
  assert.equal(photo.extension, 'gif')
  assert.equal(calls, 2)
  await assert.rejects(downloadPhoto(first, async () => new Response(null, { status: 302, headers: { location: 'https://127.0.0.1/private' } })))
  await assert.rejects(downloadPhoto(first, async () => new Response(null, { status: 302, headers: { location: first } })), /too many/)
})

test('rejects broken links, HTML/SVG, and oversized bodies with or without length headers', async () => {
  await assert.rejects(downloadPhoto(first, async () => new Response('Not found', { status: 404 })), /HTTP 404/)
  await assert.rejects(downloadPhoto(first, async () => new Response('<html>sign in</html>')), /supported image/)
  assert.throws(() => imageExtension(Buffer.from('<svg></svg>')))
  await assert.rejects(downloadPhoto(first, async () => new Response(gif, { headers: { 'content-length': String(11 * 1024 * 1024) } })), /10 MB/)
  await assert.rejects(downloadPhoto(first, async () => new Response(Buffer.alloc(10 * 1024 * 1024 + 1))), /10 MB/)
})

test('publishes without photos, preserving stanza line breaks and quoted metadata', async t => {
  const root = await workspace(t)
  assert.deepEqual(await buildPoem(data, root), { slug: '2026-week-05', photoCount: 0 })
  const text = await readFile(join(root, 'content/poems/2026-week-05.md'), 'utf8')
  assert.ok(text.endsWith(data.poem + '\n'))
  assert.ok(text.includes('accentTeam: ravens'))
  assert.ok(text.includes('matchup: ""'))
  assert.equal(JSON.parse(text.split('\n')[1].slice(7)), data.title)
})

test('updates photos in field order, is repeatable, and preserves imported photos', async t => {
  const root = await workspace(t)
  const dir = join(root, 'content/poems/media/2026-week-05')
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, '01.jpeg'), 'original import')
  const fetcher = async url => new Response(Buffer.concat([gif, Buffer.from(url === first ? 'first' : 'second')]))
  const submission = { ...data, photos: `![two](${second})\n![one](${first})` }
  await buildPoem(submission, root, fetcher)
  await buildPoem(submission, root, fetcher)
  assert.deepEqual((await readdir(dir)).sort(), ['01.jpeg', 'issue-photo-01.gif', 'issue-photo-02.gif'])
  assert.ok((await readFile(join(dir, 'issue-photo-01.gif'))).toString().endsWith('second'))
  await buildPoem({ ...data, photos: first }, root, fetcher)
  assert.deepEqual((await readdir(dir)).sort(), ['01.jpeg', 'issue-photo-01.gif'])
  await buildPoem({ ...data, photos: '_No response_' }, root)
  assert.deepEqual(await readdir(dir), ['01.jpeg'])
})

test('failed download leaves previously published text and photos untouched', async t => {
  const root = await workspace(t)
  await buildPoem({ ...data, photos: first }, root, okFetch)
  const file = join(root, 'content/poems/2026-week-05.md')
  const original = await readFile(file, 'utf8')
  let count = 0
  await assert.rejects(buildPoem({ ...data, poem: 'Changed', photos: `${first}\n${second}` }, root, async () => ++count === 1 ? new Response(gif) : new Response('oops', { status: 403 })))
  assert.equal(await readFile(file, 'utf8'), original)
  assert.deepEqual(await readFile(join(root, 'content/poems/media/2026-week-05/issue-photo-01.gif')), gif)
})

test('rejects unsafe metadata and invalid dates before writes', async t => {
  const root = await workspace(t)
  for (const invalid of [{ season: '../../2026' }, { week: '5; echo bad' }, { date: '2026-02-30' }, { title: 'Title\naccentTeam: evil' }, { poem: '' }, { accentTeam: 'invalid' }]) {
    await assert.rejects(buildPoem({ ...data, ...invalid }, root))
  }
  assert.deepEqual(await readdir(root), [])
})

test('accepts issue parser text wrappers and dropdown arrays', async t => {
  const root = await workspace(t)
  const wrapped = Object.fromEntries(Object.entries(data).map(([key, value]) => [key, { text: value }]))
  wrapped.accentTeam = ['steelers']
  assert.equal((await buildPoem(wrapped, root)).slug, '2026-week-05')
})

test('GitHub HTML uploads inside poem text become local reel photos, not literal text', async t => {
  const root = await workspace(t)
  const verse = 'Opening line\nAnother line\n\nClosing stanza.'
  const submission = { ...data, poem: `${verse}\n\n<img width="1440" height="1625" alt="Image" src="${first}" />\n<img src='${second}' />`, photos: '_No response_' }
  const result = await buildPoem(submission, root, okFetch)
  assert.equal(result.photoCount, 2)
  const written = await readFile(join(root, 'content/poems/2026-week-05.md'), 'utf8')
  assert.ok(written.endsWith(verse + '\n'))
  assert.ok(!written.includes('<img'))
  assert.ok(!written.includes('user-attachments'))
  assert.deepEqual((await readdir(join(root, 'content/poems/media/2026-week-05'))).sort(), ['issue-photo-01.gif', 'issue-photo-02.gif'])
})

test('handles inline Markdown, multiline HTML, and standalone attachment URLs without losing verse', () => {
  const source = `First line\n\n![Photo](${first} "Game photo")\nMiddle line\n<img\n alt="Image"\n src="${second}" />\n${first}\nLast line`
  const parsed = extractPoemPhotos(source)
  assert.deepEqual(parsed.urls, [first, second, first])
  assert.ok(parsed.body.includes('First line\n\n'))
  assert.ok(parsed.body.includes('Middle line'))
  assert.ok(parsed.body.endsWith('Last line'))
  assert.ok(!parsed.body.includes('https://'))
  assert.equal(extractPoemPhotos('See [the schedule](https://example.com).').body, 'See [the schedule](https://example.com).')
  assert.throws(() => extractPoemPhotos('<img src="https://example.com/image.png" />'))
})

test('merges both attachment fields in order and deduplicates', async t => {
  const root = await workspace(t)
  const calls = []
  const result = await buildPoem({ ...data, poem: `${data.poem}\n![Photo](${second})`, photos: `${first}\n${second}` }, root, async url => {
    calls.push(url)
    return new Response(gif)
  })
  assert.equal(result.photoCount, 2)
  assert.deepEqual(calls, [second, first])
})

test('accepts GitHub actual S3 upload redirect without accepting arbitrary S3 buckets', async () => {
  let calls = 0
  const photo = await downloadPhoto(first, async () => ++calls === 1
    ? new Response(null, { status: 302, headers: { location: 'https://github-production-user-asset-6210df.s3.amazonaws.com/123/photo.jpeg?signature=test' } })
    : new Response(gif))
  assert.equal(photo.extension, 'gif')
  assert.throws(() => attachmentUrl('https://untrusted.s3.amazonaws.com/image.png', true))
})

test('enforces the combined size limit before writing', async t => {
  const root = await workspace(t)
  const bytes = Buffer.alloc(9 * 1024 * 1024)
  gif.copy(bytes)
  const photos = Array.from({ length: 6 }, (_, i) => `https://user-images.githubusercontent.com/123/${i}.gif`).join('\n')
  await assert.rejects(buildPoem({ ...data, photos }, root, async () => new Response(bytes)), /50 MB/)
  assert.deepEqual(await readdir(root), [])
})

test('uploaded photos load into the real gallery model with the GitHub Pages base path', async t => {
  const { createServer } = await import('vite')
  const root = await workspace(t)
  await mkdir(join(root, 'src/lib'), { recursive: true })
  await copyFile(new URL('../../src/lib/poems.ts', import.meta.url), join(root, 'src/lib/poems.ts'))
  await buildPoem({ ...data, photos: `${second}\n${first}` }, root, okFetch)
  const server = await createServer({ root, configFile: false, base: '/afc-north-poems/', server: { middlewareMode: true, watch: null } })
  try {
    const { poems } = await server.ssrLoadModule('/src/lib/poems.ts')
    assert.equal(poems.length, 1)
    assert.equal(poems[0].title, data.title)
    assert.equal(poems[0].body, data.poem)
    assert.equal(poems[0].accentTeam, 'ravens')
    assert.deepEqual(poems[0].images, [
      '/afc-north-poems/content/poems/media/2026-week-05/issue-photo-01.gif',
      '/afc-north-poems/content/poems/media/2026-week-05/issue-photo-02.gif',
    ])
  } finally { await server.close() }
})
