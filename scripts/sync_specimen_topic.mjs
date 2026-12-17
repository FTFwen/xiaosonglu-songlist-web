import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { validateSnapshot } from '../functions/api/specimen.js'

const target = fileURLToPath(new URL('../data/specimen/index.json', import.meta.url))
const topicId = 1345549
const endpoint = 'https://app.bilibili.com/x/topic/web/details/cards?topic_id=1345549&sort_by=3&page_size=20'
const media = /^(?:av|archive|pgc|ugc_season|collection|season|live|video|medialist)(?:_|$)/i

export function isVideo(card) {
  if (!card) return false
  const dynamic = card.modules?.module_dynamic
  return [card, dynamic?.major, dynamic?.additional].some(part => part && (
    media.test(part.type?.replace(/^(DYNAMIC|MAJOR|ADDITIONAL)_TYPE_/, '')) ||
    Object.keys(part).some(key => media.test(key) && part[key])
  )) || isVideo(card.orig)
}

function cdn(value = '') {
  const url = value.replace(/^http:|^(?=\/\/)/, 'https:')
  return /^https:\/\/[\w.-]+\.hdslb\.com\//i.test(url) ? url : ''
}

function normalize(card) {
  const { module_author: a, module_dynamic: d, module_stat: stats } = card.modules
  const major = d.major ?? {}
  const kind = major.type?.replace(/^MAJOR_TYPE_/, '') ?? card.type.replace(/^DYNAMIC_TYPE_/, '')
  if (!['DRAW','ARTICLE','WORD','OPUS','FORWARD'].includes(kind)) throw Error('Unsupported major ' + kind)
  const type = kind === 'WORD' ? 'text' : kind.toLowerCase()
  const article = major.article
  const opus = major.opus
  const text = (opus?.summary?.text || article?.desc || d.desc?.text || '').trim()
  const title = (opus?.title || article?.title || text.split('\n')[0].slice(0, 80) || a.name + '的动态').trim()
  const pics = major.draw?.items ?? opus?.pics ?? article?.covers ?? []
  const images = pics.map(p => cdn(typeof p === 'string' ? p : p.src ?? p.url)).filter(Boolean)
  const id = card.id_str
  return {
    id, type, title, text, url: 'https://t.bilibili.com/' + id,
    publishedAt: new Date(a.pub_ts * 1000).toISOString(),
    author: { mid: String(a.mid), name: a.name, face: cdn(a.face) },
    images, stats: Object.fromEntries(['like','comment','forward'].map(k => [k, stats?.[k]?.count ?? 0]))
  }
}

async function fetchPage(offset) {
  if (offset) await delay(400)
  const res = await fetch(endpoint + (offset ? '&offset=' + encodeURIComponent(offset) : ''),
    { signal: AbortSignal.timeout(20000) })
  if (!res.ok) throw Error('Topic HTTP ' + res.status)
  return res.json()
}

export async function collect(load = fetchPage) {
  const ids = new Set(), cursors = new Set(), items = []
  let offset = '', excludedVideoCount = 0
  for (;;) {
    const body = await load(offset)
    const page = body?.data?.topic_card_list
    if (body?.code !== 0 || !Array.isArray(page?.items) || !page.items.length ||
        typeof page.has_more !== 'boolean') throw Error('Invalid topic page ' + offset)
    for (const entry of page.items) {
      if (entry.topic_type === 'FOLD') continue
      const c = entry.dynamic_card_item
      if (typeof c?.id_str !== 'string' || !/^\d+$/.test(c.id_str) ||
          (c.topic_id && Number(c.topic_id) !== topicId)) throw Error('Invalid topic card')
      if (ids.has(c.id_str)) continue
      ids.add(c.id_str)
      if (isVideo(c)) { excludedVideoCount++; continue }
      let visible = true
      for (let node = c; node; node = node.orig) {
        if (node.visible === false || node.type === 'DYNAMIC_TYPE_NONE' ||
            (node.type === 'DYNAMIC_TYPE_FORWARD' && !node.orig)) { visible = false; break }
        if (!/^DYNAMIC_TYPE_(DRAW|ARTICLE|WORD|OPUS|FORWARD)$/.test(node.type))
          throw Error('Unknown dynamic ' + node.type)
      }
      if (visible) items.push(normalize(c))
    }
    if (!page.has_more) break
    offset = page.offset
    if (typeof offset !== 'string' || !offset || cursors.has(offset) || cursors.size >= 2000)
      throw Error('Invalid or repeated cursor')
    cursors.add(offset)
  }
  items.sort((a,b) => b.publishedAt.localeCompare(a.publishedAt) || b.id.localeCompare(a.id))
  const result = { topicId, topicName: '小松绿的标本馆',
    sourceUrl: 'https://www.bilibili.com/v/topic/detail/?topic_id=' + topicId,
    updatedAt: new Date().toISOString(), totalCount: items.length, excludedVideoCount, items }
  validateSnapshot(result)
  return result
}

export async function save(snapshot, file = target) {
  validateSnapshot(snapshot)
  const old = await readFile(file, 'utf8').catch(e => {
    if (e.code !== 'ENOENT') throw e
  })
  if (old) {
    const previous = JSON.parse(old)
    if (Date.parse(previous.updatedAt) &&
        JSON.stringify({ ...previous, updatedAt: snapshot.updatedAt }) === JSON.stringify(snapshot)) return false
  }
  await mkdir(dirname(file), { recursive: true })
  const tmp = file + '.' + crypto.randomUUID() + '.tmp'
  try {
    await writeFile(tmp, JSON.stringify(snapshot, null, 2) + '\n', { flag: 'wx' })
    await rename(tmp, file)
  } finally { await rm(tmp, { force: true }) }
  return true
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.slice(2).some(arg => arg !== '--check')) throw Error('Expected [--check]')
  const check = process.argv.includes('--check')
  const snapshot = check ? JSON.parse(await readFile(target, 'utf8')) : await collect()
  validateSnapshot(snapshot)
  const { items, ...summary } = snapshot
  console.log({ ...summary, changed: !check && await save(snapshot) })
}
