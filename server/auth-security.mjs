import crypto from 'node:crypto';
import { db, getSetting, setSetting, uid } from './db.mjs';

const SESSION_COOKIE = 'zapflow_sid';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

// Ensure auth tables exist
db.exec(`
  CREATE TABLE IF NOT EXISTS auth_users (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    role TEXT NOT NULL DEFAULT 'admin',
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS auth_sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    ip TEXT,
    user_agent TEXT,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS auth_audit_log (
    id TEXT PRIMARY KEY,
    event TEXT NOT NULL,
    email TEXT,
    ip TEXT,
    user_agent TEXT,
    detail TEXT,
    created_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_auth_sessions_token ON auth_sessions(token_hash);
  CREATE INDEX IF NOT EXISTS idx_auth_sessions_user ON auth_sessions(user_id);
`);

function sha256(input) {
  return crypto.createHash('sha256').update(String(input)).digest('hex');
}

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, 64, { N: 16384, r: 8, p: 1 }).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifyPassword(password, stored) {
  if (!stored || typeof stored !== 'string') return false;
  const parts = stored.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, hex] = parts;
  try {
    const expected = Buffer.from(hex, 'hex');
    const actual = crypto.scryptSync(String(password), salt, expected.length, { N: 16384, r: 8, p: 1 });
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

export function validatePasswordStrength(password) {
  const s = String(password || '');
  if (s.length < 8) return 'A senha precisa ter pelo menos 8 caracteres.';
  if (s.length > 128) return 'A senha excede o limite máximo de 128 caracteres.';
  if (!/[A-Za-zÀ-ÿ]/.test(s) || !/\d/.test(s)) {
    return 'A senha precisa conter pelo menos uma letra e um número.';
  }
  return null;
}

function getClientIp(req) {
  // req.ip respeita o 'trust proxy' do Express. Ler o primeiro item do
  // X-Forwarded-For deixava qualquer um trocar de "IP" a cada tentativa e
  // driblar o limite de login.
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

function parseCookies(req) {
  const header = req.headers.cookie;
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

function isHttpsRequest(req) {
  return Boolean(req.secure || String(req.headers['x-forwarded-proto'] || '').toLowerCase().includes('https'));
}

function setSessionCookie(req, res, rawToken) {
  const parts = [
    `${SESSION_COOKIE}=${encodeURIComponent(rawToken)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
  ];
  if (isHttpsRequest(req)) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(req, res) {
  const parts = [`${SESSION_COOKIE}=`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0'];
  if (isHttpsRequest(req)) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

function logAudit(event, req, email = null, detail = null) {
  try {
    db.prepare(
      'INSERT INTO auth_audit_log (id, event, email, ip, user_agent, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run(
      uid('aud'),
      event,
      email ? String(email).toLowerCase().slice(0, 160) : null,
      getClientIp(req).slice(0, 80),
      String(req.headers['user-agent'] || '').slice(0, 220),
      detail ? String(detail).slice(0, 300) : null,
      new Date().toISOString()
    );
  } catch {}
}

function createSession(userId, req) {
  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = sha256(rawToken);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + SESSION_TTL_MS).toISOString();
  db.prepare(
    'INSERT INTO auth_sessions (id, user_id, token_hash, ip, user_agent, expires_at, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(
    uid('ses'),
    userId,
    tokenHash,
    getClientIp(req).slice(0, 80),
    String(req.headers['user-agent'] || '').slice(0, 220),
    expiresAt,
    now.toISOString(),
    now.toISOString()
  );
  // Cleanup expired sessions opportunistically
  db.prepare('DELETE FROM auth_sessions WHERE expires_at < ?').run(now.toISOString());
  return rawToken;
}

export function getSessionUser(req) {
  const cookies = parseCookies(req);
  const rawToken = cookies[SESSION_COOKIE];
  if (!rawToken) return null;
  const tokenHash = sha256(rawToken);
  const nowIso = new Date().toISOString();
  const row = db
    .prepare(
      `SELECT s.id as session_id, s.expires_at, u.id, u.name, u.email, u.role
       FROM auth_sessions s
       JOIN auth_users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > ?`
    )
    .get(tokenHash, nowIso);
  if (!row) return null;
  db.prepare('UPDATE auth_sessions SET last_seen_at = ? WHERE id = ?').run(nowIso, row.session_id);
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role,
    sessionId: row.session_id,
  };
}

export function hasAnyUser() {
  const row = db.prepare('SELECT COUNT(*) as c FROM auth_users').get();
  return Number(row?.c || 0) > 0;
}

// --- In-memory Sliding Window Rate Limiters ---
function createRateLimiter({ windowMs, max }) {
  const hits = new Map();
  return (req, res, next) => {
    const ip = getClientIp(req);
    const now = Date.now();
    const arr = (hits.get(ip) || []).filter((ts) => now - ts < windowMs);
    if (arr.length >= max) {
      const retrySec = Math.max(1, Math.ceil((windowMs - (now - arr[0])) / 1000));
      res.setHeader('Retry-After', String(retrySec));
      return res.status(429).json({
        error: `Muitas tentativas. Aguarde ${retrySec}s antes de tentar novamente.`,
        retryAfterSeconds: retrySec,
      });
    }
    arr.push(now);
    hits.set(ip, arr);
    if (hits.size > 5000) {
      for (const [k, v] of hits.entries()) {
        if (!v.length || now - v[v.length - 1] >= windowMs) hits.delete(k);
      }
    }
    return next();
  };
}

const authRateLimiter = createRateLimiter({ windowMs: 15 * 60 * 1000, max: 10 });
const apiRateLimiter = createRateLimiter({ windowMs: 60 * 1000, max: 400 });
// O /mcp fica fora da /api; sem limite, dava para testar tokens sem parar.
export const mcpRateLimiter = createRateLimiter({ windowMs: 60 * 1000, max: 120 });

// --- Security Headers Middleware ---
export function securityHeadersMiddleware(req, res, next) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(self), geolocation=()');
  res.setHeader('X-XSS-Protection', '0');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  // O SDK de rastreamento é carregado pelos sites dos clientes (outra origem); o resto fica só aqui.
  res.setHeader('Cross-Origin-Resource-Policy', req.path === '/t/sdk.js' ? 'cross-origin' : 'same-origin');
  res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
  if (isHttpsRequest(req)) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  res.setHeader(
    'Content-Security-Policy',
    [
      "default-src 'self'",
      "base-uri 'self'",
      "object-src 'none'",
      "frame-ancestors 'none'",
      "frame-src 'none'",
      "form-action 'self'",
      "manifest-src 'self'",
      "worker-src 'self' blob:",
      // Foto de catálogo e de perfil podem vir de qualquer site https; imagem não executa script.
      "img-src 'self' data: blob: https:",
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "font-src 'self' data: https://fonts.gstatic.com",
      // Sem script inline: um XSS que escapar não consegue rodar código.
      "script-src 'self'",
      "connect-src 'self'",
      "media-src 'self' blob: data:",
    ].join('; ')
  );
  next();
}

// --- Strict Origin-Checked CORS (no wildcard '*') ---
function isAllowedOrigin(origin, req) {
  if (!origin) return true;
  try {
    const u = new URL(origin);
    const reqHost = String(req.headers.host || '').toLowerCase();
    if (u.host.toLowerCase() === reqHost) return true;
    const configuredUrl = String(process.env.APP_URL || '').trim();
    if (configuredUrl) {
      try {
        if (new URL(configuredUrl).origin === u.origin) return true;
      } catch {}
    }
    // Antes também liberava qualquer origem em localhost ou rede privada: qualquer outro app
    // ou página nessas origens lia a API e mandava POST com a sessão do admin.
    // Acesso pela rede local continua funcionando, porque a origem é o mesmo host da requisição.
    return false;
  } catch {
    return false;
  }
}

// Origem cadastrada em algum site ativo do Rastreamento (campo "origens permitidas").
function isTrackingSiteOrigin(origin) {
  try {
    const rows = db.prepare('SELECT allowed_origins FROM tracking_sites WHERE active = 1').all();
    return rows.some((r) => String(r.allowed_origins || '').split(/[,\s]+/).includes(origin));
  } catch {
    return false;
  }
}

export function strictCorsMiddleware(req, res, next) {
  const origin = req.headers.origin;
  // /t/collect recebe eventos do SDK instalado nos sites dos clientes (outra origem). Sem estes
  // cabeçalhos o navegador barra o envio. Só para origens cadastradas, e sem cookie (sem credenciais):
  // a rota é pública e não dá acesso ao painel.
  if (req.path === '/t/collect' && origin && isTrackingSiteOrigin(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-ZapFlow-Signature, X-ZapFlow-Timestamp');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Max-Age', '600');
    if (req.method === 'OPTIONS') return res.status(204).end();
    return next();
  }
  if (origin && isAllowedOrigin(origin, req)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  }
  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }
  return next();
}

// --- Bearer API Key / MCP Token verification ---
function verifyBearerToken(req) {
  const auth = String(req.headers.authorization || '');
  if (!auth.startsWith('Bearer ')) return false;
  const raw = auth.slice(7).trim();
  if (!raw) return false;

  // Check MCP token
  const mcpToken = String(getSetting('mcp_token', '') || '');
  if (mcpToken && raw.length === mcpToken.length) {
    try {
      if (crypto.timingSafeEqual(Buffer.from(raw), Buffer.from(mcpToken))) return true;
    } catch {}
  }

  // Check saved API keys table (garimpo_api_keys)
  try {
    const hash = sha256(raw);
    const row = db
      .prepare('SELECT id FROM api_keys WHERE key_hash = ? AND active = 1')
      .get(hash);
    if (row) {
      db.prepare('UPDATE api_keys SET last_used_at = ? WHERE id = ?').run(new Date().toISOString(), row.id);
      return true;
    }
  } catch {}
  return false;
}

// Public API allowlist (strictly minimal!)
const PUBLIC_API_PATHS = new Set([
  '/api/health',
  '/api/auth/status',
  '/api/auth/setup',
  '/api/auth/login',
  '/api/auth/logout',
  '/api/whatsapp/webhook',
  '/api/integrations/google-calendar/callback',
]);

const MEMBER_PATHS = new Set(['/api/auth/logout-all', '/api/auth/change-password']);
const isMemberPath = (path) => MEMBER_PATHS.has(path) || path === '/api/company-inbox' || path.startsWith('/api/company-inbox/');

export function requireAuthMiddleware(req, res, next) {
  // As rotas do Express não diferenciam maiúsculas: /API/bootstrap cai em /api/bootstrap.
  // O filtro precisa enxergar o caminho do mesmo jeito, senão /API/... passa sem login.
  const path = req.path.toLowerCase();
  if (path !== '/api' && !path.startsWith('/api/')) return next();
  if (PUBLIC_API_PATHS.has(path) || path.startsWith('/api/checkout-hook/')) return next();

  // Check API rate limit on all API requests
  return apiRateLimiter(req, res, () => {
    // 1) Bearer API Key / MCP token (stateless, no CSRF needed) — só na API pública /api/v1.
    // Antes valia em toda a /api: um token de integração vazado virava acesso de admin.
    if (path.startsWith('/api/v1/') && verifyBearerToken(req)) {
      req.authType = 'bearer';
      return next();
    }

    // 2) HttpOnly session cookie
    const user = getSessionUser(req);
    if (!user) {
      return res.status(401).json({
        error: 'Autenticação necessária para acessar este recurso.',
        code: 'AUTH_REQUIRED',
      });
    }

    // 3) CSRF Origin check on state-changing cookie requests
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      const origin = req.headers.origin;
      if (origin && !isAllowedOrigin(origin, req)) {
        logAudit('csrf_blocked', req, user.email, `Origin rejeitada: ${origin}`);
        return res.status(403).json({ error: 'Origem da requisição bloqueada por proteção CSRF.' });
      }
    }

    // Só o dono acessa o sistema inteiro. Os demais usuários ficam restritos ao atendimento
    // das próprias empresas, porque os outros módulos ainda não são separados por empresa.
    if (user.role !== 'admin' && !isMemberPath(path)) {
      return res.status(403).json({ error: 'Seu usuário só tem acesso ao atendimento das suas empresas.' });
    }

    req.authUser = user;
    req.authType = 'session';
    return next();
  });
}

// --- Código de instalação ---
// Impede que alguém da rede crie a conta admin antes do dono. Quem acessa da própria máquina não precisa dele.
const SETUP_CODE = crypto.randomBytes(4).toString('hex');

function isLocalRequest(req) {
  const addr = String(req.socket?.remoteAddress || '');
  const loopback = addr === '::1' || addr.startsWith('127.') || addr.startsWith('::ffff:127.');
  const proxied = req.headers['x-forwarded-for'] || req.headers['x-real-ip'] || req.headers.forwarded;
  const host = String(req.headers.host || '').replace(/:\d+$/, '').toLowerCase();
  return loopback && !proxied && ['localhost', '127.0.0.1', '[::1]'].includes(host);
}

export function announceSetupCode() {
  if (!hasAnyUser()) console.log(`[ZapFlow OS] código de instalação (só para acesso remoto): ${SETUP_CODE}`);
}

// --- Register Auth Routes ---
export function registerAuthRoutes(app) {
  // Estas rotas são registradas antes do requireAuthMiddleware, então
  // req.authUser ainda não existe aqui: lê a sessão direto do cookie.
  app.use('/api/auth', (req, _res, next) => {
    if (!req.authUser) {
      const user = getSessionUser(req);
      if (user) req.authUser = user;
    }
    next();
  });

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  app.get('/api/auth/status', (req, res) => {
    const initialized = hasAnyUser();
    const user = initialized ? getSessionUser(req) : null;
    let sessionsCount = 0;
    if (user) {
      sessionsCount = Number(
        db.prepare('SELECT COUNT(*) as c FROM auth_sessions WHERE user_id = ? AND expires_at > ?')
          .get(user.id, new Date().toISOString())?.c || 0
      );
    }
    res.json({
      initialized,
      needsSetupCode: !initialized && !isLocalRequest(req),
      authenticated: Boolean(user),
      user: user ? { id: user.id, name: user.name, email: user.email, role: user.role } : null,
      security: {
        https: isHttpsRequest(req),
        sessionsCount,
      },
    });
  });

  // First-run account creation + optional initial Company Profile (LOCKED permanently after 1st user!)
  app.post('/api/auth/setup', authRateLimiter, (req, res) => {
    if (hasAnyUser()) {
      logAudit('setup_blocked', req, req.body?.email, 'Tentativa de setup em instância já inicializada');
      return res.status(403).json({ error: 'Esta instalação já possui uma conta administradora. Faça login.' });
    }

    if (!isLocalRequest(req) && String(req.body?.setupCode || '').trim().toLowerCase() !== SETUP_CODE) {
      logAudit('setup_blocked', req, req.body?.email, 'Código de instalação ausente ou inválido');
      return res.status(403).json({ error: 'Informe o código de instalação mostrado no terminal do servidor.' });
    }

    const name = String(req.body?.name || '').trim();
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    if (!name || name.length < 2) {
      return res.status(400).json({ error: 'Informe seu nome completo.' });
    }
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ error: 'Informe um e-mail válido.' });
    }
    const pwdErr = validatePasswordStrength(password);
    if (pwdErr) return res.status(400).json({ error: pwdErr });

    const now = new Date().toISOString();
    const id = uid('usr');
    db.prepare(
      'INSERT INTO auth_users (id, name, email, role, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run(id, name.slice(0, 120), email.slice(0, 160), 'admin', hashPassword(password), now, now);

    // Sync operator profile in system_config
    const sysCfg = getSetting('system_config', {}) || {};
    setSetting('system_config', {
      ...sysCfg,
      operatorName: name.slice(0, 120),
      operatorEmail: email.slice(0, 160),
    });

    // Save initial Company Profile if provided during onboarding!
    if (req.body?.companyProfile && typeof req.body.companyProfile === 'object') {
      const cp = req.body.companyProfile;
      const cleanList = (val) => {
        if (Array.isArray(val)) return val.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 80);
        if (typeof val === 'string') return val.split(/[\n,;]+/).map((x) => x.trim()).filter(Boolean).slice(0, 80);
        return [];
      };
      setSetting('company_profile', {
        companyName: String(cp.companyName || '').trim().slice(0, 120),
        segment: String(cp.segment || '').trim().slice(0, 120),
        whatWeDo: String(cp.whatWeDo || '').trim().slice(0, 1200),
        whoWeServe: String(cp.whoWeServe || '').trim().slice(0, 1000),
        differentials: String(cp.differentials || '').trim().slice(0, 1000),
        toneOfVoice: String(cp.toneOfVoice || '').trim().slice(0, 500),
        blacklist: cleanList(cp.blacklist),
        forbiddenJargon: cleanList(cp.forbiddenJargon),
        serviceRules: String(cp.serviceRules || '').trim().slice(0, 1200),
        businessHours: String(cp.businessHours || '').trim().slice(0, 240),
        updatedAt: now,
      });
    }

    const token = createSession(id, req);
    setSessionCookie(req, res, token);
    logAudit('setup', req, email, 'Conta administradora criada');
    return res.json({ ok: true, user: { id, name, email, role: 'admin' } });
  });

  app.post('/api/auth/login', authRateLimiter, (req, res) => {
    if (!hasAnyUser()) {
      return res.status(400).json({ error: 'Nenhuma conta cadastrada ainda. Crie a conta inicial.' });
    }
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    const user = db.prepare('SELECT * FROM auth_users WHERE email = ?').get(email);
    if (!user || !verifyPassword(password, user.password_hash)) {
      logAudit('login_fail', req, email, 'Credenciais inválidas');
      return res.status(401).json({ error: 'E-mail ou senha incorretos.' });
    }
    const token = createSession(user.id, req);
    setSessionCookie(req, res, token);
    logAudit('login_ok', req, user.email, 'Login realizado');
    return res.json({
      ok: true,
      user: { id: user.id, name: user.name, email: user.email, role: user.role },
    });
  });

  app.post('/api/auth/logout', (req, res) => {
    const cookies = parseCookies(req);
    const rawToken = cookies[SESSION_COOKIE];
    if (rawToken) {
      db.prepare('DELETE FROM auth_sessions WHERE token_hash = ?').run(sha256(rawToken));
    }
    clearSessionCookie(req, res);
    logAudit('logout', req, req.authUser?.email || null, 'Sessão encerrada');
    return res.json({ ok: true });
  });

  app.post('/api/auth/logout-all', (req, res) => {
    if (!req.authUser) return res.status(401).json({ error: 'Não autenticado.' });
    db.prepare('DELETE FROM auth_sessions WHERE user_id = ?').run(req.authUser.id);
    clearSessionCookie(req, res);
    logAudit('logout_all', req, req.authUser.email, 'Todas as sessões encerradas');
    return res.json({ ok: true });
  });

  app.post('/api/auth/change-password', authRateLimiter, (req, res) => {
    if (!req.authUser) return res.status(401).json({ error: 'Não autenticado.' });
    const currentPassword = String(req.body?.currentPassword || '');
    const newPassword = String(req.body?.newPassword || '');
    const user = db.prepare('SELECT * FROM auth_users WHERE id = ?').get(req.authUser.id);
    if (!user || !verifyPassword(currentPassword, user.password_hash)) {
      return res.status(401).json({ error: 'Senha atual incorreta.' });
    }
    const pwdErr = validatePasswordStrength(newPassword);
    if (pwdErr) return res.status(400).json({ error: pwdErr });

    db.prepare('UPDATE auth_users SET password_hash = ?, updated_at = ? WHERE id = ?').run(
      hashPassword(newPassword),
      new Date().toISOString(),
      user.id
    );
    // Revoke all other sessions
    db.prepare('DELETE FROM auth_sessions WHERE user_id = ? AND id != ?').run(user.id, req.authUser.sessionId || '');
    logAudit('password_change', req, user.email, 'Senha alterada e outras sessões revogadas');
    return res.json({ ok: true });
  });

  app.get('/api/auth/audit', (req, res) => {
    if (!req.authUser) return res.status(401).json({ error: 'Não autenticado.' });
    const items = db
      .prepare('SELECT id, event, email, ip, detail, created_at FROM auth_audit_log ORDER BY created_at DESC LIMIT 30')
      .all();
    return res.json({ items });
  });
}
