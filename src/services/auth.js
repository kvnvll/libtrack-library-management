import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { HttpError } from '../utils/errors.js';

const derive = promisify(scrypt);
export async function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  return salt + ':' + (await derive(password, salt, 64)).toString('hex');
}

export async function checkPassword(password, stored) {
  const valid=typeof stored==='string' && /^[a-f0-9]{32}:[a-f0-9]{128}$/.test(stored);
  const [salt,hash]=valid?stored.split(':'):['unregistered','00'.repeat(64)];
  return timingSafeEqual(await derive(password,salt,64),Buffer.from(hash,'hex')) && valid;
}

export const digest = token => createHash('sha256').update(token).digest('hex');
export const identity = 'id,name,email,role,enabled';
export const cookieOptions = { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', path: '/' };
export const sessionToken = req => /(?:^|;\s*)libtrack=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie ?? '')?.[1];

export function authenticate(db) {
  return async (req, res, next) => {
    const token = sessionToken(req);
    if (!token) throw new HttpError(401, 'Sign in to continue.');
    const { rows } = await db.query(
      'SELECT u.id,u.name,u.email,u.role,u.enabled FROM sessions s JOIN users u ON s.user_id=u.id WHERE token_hash=$1 AND expires_at>now() AND u.enabled',
      [digest(token)]
    );
    if (!rows[0]) throw new HttpError(401, 'Sign in to continue.');
    req.user = rows[0];
    next();
  };
}

export const requireRole = role => (req,res,next) => {
  if (req.user.role !== role) throw new HttpError(403, 'This action requires ' + role + ' access.');
  next();
};

export async function startSession(db, res, id) {
  const token = randomBytes(32).toString('hex');
  await db.query("INSERT INTO sessions VALUES($1,$2,now()+interval '8 hours')", [digest(token), id]);
  res.cookie('libtrack', token, { ...cookieOptions, maxAge: 8 * 3600000 });
}
