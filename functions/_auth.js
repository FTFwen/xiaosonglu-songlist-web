// _auth.js - Pages Functions 共享鉴权模块（`_` 前缀不会被注册为路由，可 import）
// 管理员账号列表 + HMAC token：登录校验后签发，写操作带 Bearer header
// 管理员账号和签名密钥必须来自 Cloudflare Pages Secrets；没有 Secret 时明确拒绝登录。
const TTL_SECONDS = 7 * 24 * 3600; // token 有效 7 天

function secret(env) { return String(env.BUTTONS_ADMIN_SECRET || ''); }
// 解析管理员账号列表：优先 Secret JSON 数组；否则兼容旧单账号环境变量；缺失时返回空列表
function admins(env) {
  if (env.BUTTONS_ADMIN_ACCOUNTS) {
    try {
      const arr = JSON.parse(env.BUTTONS_ADMIN_ACCOUNTS);
      if (Array.isArray(arr) && arr.length) {
        return arr.filter(a => a && a.user && a.pass);
      }
    } catch (e) { /* ignore malformed */ }
  }
  if (env.BUTTONS_ADMIN_USER && env.BUTTONS_ADMIN_PASS) {
    return [{ user: env.BUTTONS_ADMIN_USER, pass: env.BUTTONS_ADMIN_PASS }];
  }
  return [];
}

function b64encode(buf) {
  let bin = '';
  const bytes = new Uint8Array(buf);
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}
function b64decode(str) {
  const bin = atob(str);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes.buffer;
}

async function hmacKey(env, usages) {
  return crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret(env)),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    usages
  );
}

async function hmac(env, msg) {
  const key = await hmacKey(env, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(msg));
  return b64encode(sig);
}

async function verifyHmac(env, msg, sigB64) {
  if (!sigB64 || typeof sigB64 !== 'string') return false;
  let sigBuf;
  try {
    sigBuf = b64decode(sigB64);
  } catch (e) {
    return false;
  }
  const key = await hmacKey(env, ['verify']);
  return crypto.subtle.verify('HMAC', key, sigBuf, new TextEncoder().encode(msg));
}

async function timingSafeEqualText(left, right) {
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(String(left))),
    crypto.subtle.digest('SHA-256', enc.encode(String(right))),
  ]);
  const bytesA = new Uint8Array(a);
  const bytesB = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < bytesA.length; i++) diff |= bytesA[i] ^ bytesB[i];
  return diff === 0;
}

// 校验管理员账号密码，成功返回 token（否则 null）
export async function makeToken(env, user, pass) {
  const signingSecret = secret(env);
  const list = admins(env);
  if (!signingSecret || !list.length || typeof user !== 'string' || typeof pass !== 'string') return null;
  let matched = false;
  for (const a of list) {
    const [userOk, passOk] = await Promise.all([
      timingSafeEqualText(a.user, user),
      timingSafeEqualText(a.pass, pass),
    ]);
    if (userOk && passOk) matched = true;
  }
  if (!matched) return null;
  const exp = Math.floor(Date.now() / 1000) + TTL_SECONDS;
  const payload = b64encode(new TextEncoder().encode(JSON.stringify({ u: user, exp })));
  const sig = await hmac(env, payload);
  return `${payload}.${sig}`;
}

// 校验 Bearer token，成功返回 true
export async function checkToken(env, request) {
  if (!secret(env)) return false;
  const auth = request.headers.get('Authorization') || '';
  const m = auth.match(/^Bearer\s+(.+)$/);
  if (!m) return false;
  const token = m[1].trim();
  const dot = token.lastIndexOf('.');
  if (dot <= 0) return false;
  const payload = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  if (!sig) return false;
  const validSig = await verifyHmac(env, payload, sig);
  if (!validSig) return false;
  try {
    const data = JSON.parse(new TextDecoder().decode(b64decode(payload)));
    if (!data || typeof data !== 'object') return false;
    if (typeof data.u !== 'string' || !data.u) return false;
    if (typeof data.exp !== 'number' || !Number.isFinite(data.exp) || data.exp < Math.floor(Date.now() / 1000)) {
      return false;
    }
    const list = admins(env);
    if (!list.some(a => a.user === data.u)) return false;
    return true;
  } catch (e) {
    return false;
  }
}

// 便捷：校验请求是否为管理员（写操作调用）
export async function isAdmin(env, request) {
  return checkToken(env, request);
}

// 返回 401 响应
export function unauth() {
  return new Response(JSON.stringify({ error: 'unauthorized' }), {
    status: 401,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}
