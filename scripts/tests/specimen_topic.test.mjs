import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { collect, isVideo, save } from '../sync_specimen_topic.mjs'
import { onRequest, validateSnapshot } from '../../functions/api/specimen.js'

const card = (id, type = 'WORD') => ({
  id_str: String(id), type: 'DYNAMIC_TYPE_' + type,
  modules: { module_author: { mid: 7, name: 'Alice', pub_ts: 1700000000 + id },
    module_dynamic: { desc: { text: '直播视频观后感' } } }
})
const page = (cards, offset = '') => ({ code: 0, data: { topic_card_list: {
  items: cards.map(dynamic_card_item => ({ dynamic_card_item })), offset, has_more: !!offset
} } })
const snapshot = await collect(() => page([card(1), card(2), card(3,'OPUS')]))

test('video types, major and nested forwards', () => {
  for (const kind of ['AV','ARCHIVE','PGC','UGC_SEASON','LIVE_RCMD','COLLECTION']) {
    assert.ok(isVideo(card(1, kind)))
    const original = card(2)
    original.modules.module_dynamic.major = { type: 'MAJOR_TYPE_' + kind }
    assert.ok(isVideo({ ...card(3,'FORWARD'), orig: { orig: original } }))
  }
  assert.equal(isVideo(card(1)), false)
})

test('cursor pagination deduplicates both groups and rejects incomplete pages', async () => {
  const video = card(4,'AV')
  const first = page([card(1), video], 'next')
  const result = await collect(offset => offset ? page([video, card(1), card(2),
    { ...card(5,'FORWARD'), orig: video }, card(6,'FORWARD')]) : first)
  assert.equal(result.excludedVideoCount, 2)
  assert.deepEqual(result.items.map(i => i.id), ['2','1'])
  await assert.rejects(collect(() => first), /cursor/)
  await assert.rejects(collect(offset => offset ? { code: -1 } : first), /page/)
})

test('invalid or identical snapshot leaves file untouched', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'specimen-'))
  t.after(() => rm(dir, { recursive: true }))
  const file = join(dir, 'index.json')
  await save(snapshot, file)
  const before = await readFile(file, 'utf8')
  assert.equal(await save({ ...snapshot, updatedAt: '2026-01-01T00:00:00Z' }, file), false)
  await assert.rejects(save({ ...snapshot, totalCount: 0 }, file))
  assert.throws(() => validateSnapshot({ ...snapshot, items: Array(3).fill(snapshot.items[0]) }))
  assert.equal(await readFile(file, 'utf8'), before)
})

function api(query, method = 'GET', fetch = req => {
  assert.equal(req.url, 'https://example.org/data/specimen/index.json')
  return Response.json(snapshot)
}) {
  return onRequest({ request: new Request('https://example.org/api/specimen?' + query, { method }),
    env: { ASSETS: { fetch } } })
}

test('filters before slicing and returns public CORS', async () => {
  const response = await api('type=text&q=ALICE&limit=1&offset=1')
  assert.equal(response.headers.get('access-control-allow-origin'), '*')
  const data = await response.json()
  assert.equal(data.total, 2)
  assert.equal(data.totalCount, 3)
  assert.equal(data.items[0].id, '1')
  assert.equal(data.hasMore, false)
})

test('bad queries, methods and asset failures', async () => {
  for (const q of ['limit=101','limit=0','offset=-1','type=av','offset=1e2','q='+'a'.repeat(101)])
    assert.equal((await api(q)).status, 400)
  assert.equal((await api('', 'OPTIONS')).status, 204)
  assert.equal((await api('', 'POST')).status, 405)
  for (const fetch of [() => Response.json({}), () => new Response('html'), () => { throw Error('private') }]) {
    const result = await api('', 'GET', fetch)
    assert.equal(result.status, 503)
    assert.equal(result.headers.get('cache-control'), 'no-store')
    assert.doesNotMatch(await result.text(), /private/)
  }
})
