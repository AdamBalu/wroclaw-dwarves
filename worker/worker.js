// Sync service for shared dwarf albums. One album = one secret 10-character code; whoever knows the code can read
// and write that album. Photos are kept as JPEG blobs in D1 (free plan), so sizes are capped here.
const ORIGINS = ['https://adambalu.github.io', 'http://localhost:4321', 'http://127.0.0.1:4321'];
const ALBUM = /^[A-HJKMNP-TV-Z2-9]{10}$/, DWARF = /^\d{1,14}$/, WHEN = /^\d{4}-\d\d-\d\dT[\d:.]{5,15}Z$/;
const MAX_PHOTO = 700000, MAX_THUMB = 80000, MAX_PER_ALBUM = 900, MAX_PHOTOS = 4000, MAX_ALBUMS = 300, PAGE = 500;

class Fail extends Error { constructor(status, code) { super(code); this.status = status; } }

let ready;
function init(db) {
  ready = ready || db.batch([
    db.prepare('CREATE TABLE IF NOT EXISTS albums (album TEXT PRIMARY KEY, created TEXT NOT NULL)'),
    db.prepare('CREATE TABLE IF NOT EXISTS catches (album TEXT NOT NULL, dwarf TEXT NOT NULL, at TEXT NOT NULL, by TEXT NOT NULL, seq INTEGER NOT NULL, has_photo INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (album, dwarf))'),
    db.prepare('CREATE INDEX IF NOT EXISTS catches_seq ON catches (album, seq)'),
    db.prepare('CREATE TABLE IF NOT EXISTS photos (album TEXT NOT NULL, dwarf TEXT NOT NULL, thumb BLOB, photo BLOB, PRIMARY KEY (album, dwarf))'),
  ]).catch(e => { ready = null; throw e; });
  return ready;
}
const NEXT_SEQ = '(SELECT COALESCE(MAX(seq),0)+1 FROM catches WHERE album=?1)';

async function jpeg(part, max) {
  if (!part || typeof part === 'string') return null;
  if (part.size > max) throw new Fail(413, 'too_big');
  const buf = await part.arrayBuffer(), v = new Uint8Array(buf);
  if (v.length < 4 || v[0] !== 0xFF || v[1] !== 0xD8) throw new Fail(400, 'not_jpeg');
  return buf;
}

async function route(req, env, url) {
  const m = url.pathname.match(/^\/a\/([^/]+)(?:\/(changes)|\/c\/([^/]+)(?:\/(thumb|photo))?)?$/);
  if (!m) throw new Fail(404, 'not_found');
  const [, album, changes, dwarf, part] = m, db = env.DB, method = req.method;
  if (!ALBUM.test(album) || (dwarf && !DWARF.test(dwarf))) throw new Fail(400, 'bad_id');
  await init(db);

  if (!changes && !dwarf) {            // PUT /a/CODE : open an album
    if (method !== 'PUT') throw new Fail(405, 'method');
    const have = await db.prepare('SELECT 1 AS x FROM albums WHERE album=?1').bind(album).first('x');
    if (!have) {
      if (await db.prepare('SELECT COUNT(*) AS n FROM albums').first('n') >= MAX_ALBUMS) throw new Fail(507, 'full');
      await db.prepare('INSERT OR IGNORE INTO albums (album, created) VALUES (?1, ?2)').bind(album, new Date().toISOString()).run();
    }
    return { ok: true };
  }
  if (!await db.prepare('SELECT 1 AS x FROM albums WHERE album=?1').bind(album).first('x')) throw new Fail(404, 'no_album');

  if (changes) {                       // GET /a/CODE/changes?since=N
    if (method !== 'GET') throw new Fail(405, 'method');
    const since = Math.max(0, parseInt(url.searchParams.get('since'), 10) || 0);
    const { results } = await db.prepare('SELECT dwarf AS d, at, by, seq, has_photo AS photo, deleted AS del FROM catches WHERE album=?1 AND seq>?2 ORDER BY seq LIMIT ' + PAGE).bind(album, since).all();
    const top = results.length === PAGE ? results[PAGE - 1].seq : await db.prepare('SELECT COALESCE(MAX(seq),0) AS s FROM catches WHERE album=?1').bind(album).first('s');
    return { seq: top, changes: results };
  }

  if (part) {                          // GET /a/CODE/c/ID/thumb|photo
    if (method !== 'GET') throw new Fail(405, 'method');
    const b = await db.prepare('SELECT ' + (part === 'thumb' ? 'thumb' : 'photo') + ' AS b FROM photos WHERE album=?1 AND dwarf=?2').bind(album, dwarf).first('b');
    if (!b) throw new Fail(404, 'no_photo');
    return new Response(new Uint8Array(b), { headers: { 'content-type': 'image/jpeg', 'cache-control': 'public, max-age=31536000, immutable' } });
  }

  if (method === 'PUT') {              // PUT /a/CODE/c/ID : a catch, with or without a photo
    const f = await req.formData(), at = String(f.get('at') || ''), by = String(f.get('by') || '').trim().slice(0, 24);
    if (!WHEN.test(at)) throw new Fail(400, 'bad_time');
    const photo = await jpeg(f.get('photo'), MAX_PHOTO), thumb = photo ? await jpeg(f.get('thumb'), MAX_THUMB) : null;
    const row = await db.prepare('SELECT has_photo AS p FROM catches WHERE album=?1 AND dwarf=?2').bind(album, dwarf).first();
    if (!row && await db.prepare('SELECT COUNT(*) AS n FROM catches WHERE album=?1').bind(album).first('n') >= MAX_PER_ALBUM) throw new Fail(507, 'full');
    if (photo && !(row && row.p) && await db.prepare('SELECT COUNT(*) AS n FROM photos').first('n') >= MAX_PHOTOS) throw new Fail(507, 'full');
    const out = await db.batch([
      db.prepare('INSERT INTO catches (album,dwarf,at,by,seq,has_photo,deleted) VALUES (?1,?2,?3,?4,' + NEXT_SEQ + ',?5,0) ' +
        'ON CONFLICT(album,dwarf) DO UPDATE SET at=excluded.at, by=excluded.by, seq=excluded.seq, has_photo=excluded.has_photo, deleted=0 RETURNING seq').bind(album, dwarf, at, by, photo ? 1 : 0),
      photo
        ? db.prepare('INSERT INTO photos (album,dwarf,thumb,photo) VALUES (?1,?2,?3,?4) ON CONFLICT(album,dwarf) DO UPDATE SET thumb=excluded.thumb, photo=excluded.photo').bind(album, dwarf, thumb, photo)
        : db.prepare('DELETE FROM photos WHERE album=?1 AND dwarf=?2').bind(album, dwarf),
    ]);
    return { seq: out[0].results[0].seq };
  }
  if (method === 'DELETE') {           // DELETE /a/CODE/c/ID : released again
    const out = await db.batch([
      db.prepare('UPDATE catches SET deleted=1, has_photo=0, seq=' + NEXT_SEQ + ' WHERE album=?1 AND dwarf=?2 RETURNING seq').bind(album, dwarf),
      db.prepare('DELETE FROM photos WHERE album=?1 AND dwarf=?2').bind(album, dwarf),
    ]);
    return { seq: out[0].results.length ? out[0].results[0].seq : null };
  }
  throw new Fail(405, 'method');
}

export default {
  async fetch(req, env) {
    const origin = req.headers.get('origin'), cors = { vary: 'origin' };
    if (ORIGINS.includes(origin)) Object.assign(cors, { 'access-control-allow-origin': origin, 'access-control-allow-methods': 'GET,PUT,DELETE,OPTIONS', 'access-control-allow-headers': 'content-type', 'access-control-max-age': '86400' });
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    let res;
    try {
      const out = await route(req, env, new URL(req.url));
      res = out instanceof Response ? out : Response.json(out, { headers: { 'cache-control': 'no-store' } });
    } catch (e) {
      const known = e instanceof Fail;
      res = Response.json({ error: known ? e.message : 'server' }, { status: known ? e.status : 500, headers: { 'cache-control': 'no-store' } });
    }
    for (const [k, v] of Object.entries(cors)) res.headers.set(k, v);
    return res;
  },
};
