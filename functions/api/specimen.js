const types = ['draw', 'article', 'text', 'opus', 'forward']
const count = n => Number.isSafeInteger(n) && n >= 0
const image = s => typeof s === 'string' && /^https:\/\/[\w.-]+\.hdslb\.com\//i.test(s)
const date = s => typeof s === 'string' && Date.parse(s) > 0

export function validateSnapshot(data) {
  if (data?.topicId !== 1345549 || data.topicName !== '小松绿的标本馆' ||
      data.sourceUrl !== 'https://www.bilibili.com/v/topic/detail/?topic_id=1345549' ||
      !date(data.updatedAt) || !count(data.excludedVideoCount) || !Array.isArray(data.items) ||
      !data.items.length || data.totalCount !== data.items.length) throw Error('Invalid snapshot')
  const seen = new Set()
  for (const item of data.items) {
    if (typeof item?.id !== 'string' || !/^\d+$/.test(item.id) || seen.has(item.id) ||
        !types.includes(item.type) || !date(item.publishedAt) ||
        item.url !== 'https://t.bilibili.com/' + item.id ||
        typeof item.title !== 'string' || !item.title || typeof item.text !== 'string' ||
        typeof item.author?.name !== 'string' || !item.author.name || !/^\d+$/.test(item.author.mid) ||
        (item.author.face !== '' && !image(item.author.face)) ||
        !Array.isArray(item.images) || !item.images.every(image) ||
        !['like','comment','forward'].every(k => count(item.stats?.[k]))) throw Error('Invalid specimen ' + item?.id)
    seen.add(item.id)
  }
}

export async function onRequest({ request, env }) {
  const headers = {
    'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type', 'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store', Allow: 'GET, OPTIONS'
  }
  const fail = (status, error) => Response.json({ error }, { status, headers })
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers })
  if (request.method !== 'GET') return fail(405, 'Method not allowed')
  const params = new URL(request.url).searchParams
  const type = params.get('type') || 'all'
  const q = (params.get('q') || '').trim().toLowerCase()
  function integer(key, fallback) {
    const value = params.get(key) ?? String(fallback)
    return /^\d+$/.test(value) ? Number(value) : NaN
  }
  const limit = integer('limit', 24), offset = integer('offset', 0)
  if ((type !== 'all' && !types.includes(type)) || q.length > 100 ||
      !count(limit) || !limit || limit > 100 || !count(offset)) return fail(400, 'Invalid query')
  try {
    const response = await env.ASSETS.fetch(new Request(new URL('/data/specimen/index.json', request.url)))
    if (!response.ok) return fail(503, 'Snapshot unavailable')
    const data = await response.json()
    validateSnapshot(data)
    const matches = data.items.filter(i => (type === 'all' || type === i.type) &&
      (!q || [i.title, i.text, i.author.name].some(s => s.toLowerCase().includes(q))))
    headers['Cache-Control'] = 'public, max-age=60, s-maxage=300'
    return Response.json({ ...data, total: matches.length, offset, limit,
      hasMore: offset + limit < matches.length, items: matches.slice(offset, offset + limit) }, { headers })
  } catch {
    return fail(503, 'Snapshot unavailable')
  }
}
