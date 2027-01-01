#!/usr/bin/env python3
"""Search, download, tag and check the songs of a batch.

  venv/bin/python tools/get.py find NN [LIMIT]   only search and print the picks, no download
  venv/bin/python tools/get.py get NN [LIMIT]    download (m4a, about 128 kbps), tag, add the cover -> data/incoming/NN/
                                                 (KNOWN_ONLY=1: only songs already found by album_map.py)
  venv/bin/python tools/get.py verify NN         compare the sound with Deezer's 30 s preview
  venv/bin/python tools/get.py add NN            good songs -> music folder, doubtful ones -> data/review/
  venv/bin/python tools/get.py status

Stop and rerun whenever you like: finished songs are skipped.
An upload is taken only if title and artist fit, the length is within 6 s and it is not a live / cover / remix version.
Stops by itself after 5 errors in a row (exit code 75, YouTube is refusing) or under 5 GB free disk space.
What YouTube refused is written to data/block.json. Exit code 76: it asks to sign in, so waiting will not help.
"""
import json, os, random, re, shutil, subprocess, sys, tempfile, threading, time
from concurrent.futures import ThreadPoolExecutor
from names import BATCHES, DATA, HITS, LOG, MUSIC, REVIEW, ROOT, STAGE, VERIFY, ak, append, bare, deezer, key, load, web

BADV = re.compile(r'(?i)\b(live|cover(?:ed)?|remix|slowed|sped|reverb|nightcore|karaoke|instrumental|reaction|tutorial|lesson|8d|bass boosted|'
                  r'full album|drumless|acoustic|demo|mashup|loop|hours?|remake|type beat|en vivo|ao vivo|rehearsal|tab|chopped|screwed|score|orchestral|breakdown|outro)\b')
YTDLP = os.path.join(ROOT, 'venv/bin/yt-dlp')

# YouTube's caps per hour, by yt-dlp's wiki: about 300 videos as a guest, about 2000 with an account.
# Optional: your own login, exported to data/cookies.txt, downloads 3 songs at once (see README).
COOKIES = os.path.join(DATA, 'cookies.txt')
ADDED = os.path.join(DATA, 'added.jsonl')   # final path of every file `add` moves, append-only
LOGIN = os.path.exists(COOKIES)
WORKERS, PACE = (3, 5.5) if LOGIN else (1, 13.0)      # PACE = seconds between two video requests, all workers together
BLOCK = os.path.join(DATA, 'block.json')
REFUSALS = (('bot', r'not a bot'),
            ('rate', r"rate.limited|HTTP Error 429|content isn.t available, try again later"),
            ('forbidden', r'HTTP Error 403'))
LAST, PACELOCK, LOCK, SLOT = [None], threading.Lock(), threading.Lock(), threading.local()
GONE, KNOWN, COVERS = set(), {}, {}                   # unavailable uploads; song id -> hit from an album; album covers


def yt(args, timeout):
    return subprocess.run([YTDLP, '--js-runtimes', 'node', '--ignore-config', '--no-warnings', '--socket-timeout', '20'] + args,
                          capture_output=True, text=True, timeout=timeout)


class YtError(RuntimeError):
    """yt-dlp failed; `kind` says how YouTube refused, read from the whole message before it is cut."""

    def __init__(self, stderr):
        super().__init__(stderr.strip()[-200:] or 'no file')
        self.kind = next((k for k, pattern in REFUSALS if re.search(pattern, stderr, re.I)), 'unknown')


def write_block(kinds, error):
    """The most frequent known refusal among the last errors, for the web app."""
    known = [k for k in kinds[-5:] if k != 'unknown']
    kind = max(known, key=known.count) if known else 'unknown'
    with open(BLOCK + '.tmp', 'w') as o:
        json.dump(dict(kind=kind, when=time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()), error=error[:200]), o)
    os.replace(BLOCK + '.tmp', BLOCK)
    return kind


def pace():
    with PACELOCK:
        if LAST[0] is not None:
            time.sleep(max(0, LAST[0] + PACE - time.monotonic()))
        LAST[0] = time.monotonic()


def login():
    """yt-dlp rewrites its cookie file, so each worker gets its own copy."""
    if not LOGIN:
        return []
    f = os.path.join(DATA, 'cookies-worker%s.txt' % SLOT.n)
    if not os.path.exists(f) or os.path.getmtime(f) < os.path.getmtime(COOKIES):
        with open(os.open(f, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), 'w') as o:
            o.write(open(COOKIES).read())
    return ['--cookies', f]


def plain(t):
    return re.sub(r'(?i)\s*[\(\[]\s*(feat|ft|with|prod)\b[^\)\]]*[\)\]]|\s+-\s+.*remaster.*$|\s*[\(\[][^\)\]]*remaster[^\)\]]*[\)\]]', '', t['title'])


def fits(t, e, n):
    """(score, id, title, channel, length) if this upload can be the song, else None."""
    title = plain(t)
    want, words = bare(title), [key(w) for w in re.findall(r"[\w']+", title) if key(w)]
    arts = {ak(t['artist']), ak(t['aa'])} - {''}
    vt, ch, d = e.get('title') or '', re.sub(r'(?i)\s*-\s*topic$|vevo$', '', e.get('channel') or ''), e.get('duration') or 0
    if not e.get('id') or e['id'] in GONE:
        return None
    off, vk, ck = abs(d - t['dur']), key(vt), key(ch)
    mine = any(a in ck or (len(ck) > 3 and ck in a) for a in arts)          # the artist's own channel
    if off > 6 or not (mine or any(a in key(vt) for a in arts)):
        return None
    exact = bare(vt) == want
    if not exact and not (want in re.sub(r'\W', '', vt.casefold()) or want in vk or (len(words) > 1 and all(w in vk for w in words))):
        return None
    if {x.lower() for x in BADV.findall(vt)} - {x.lower() for x in BADV.findall(title)}:
        return None
    return (10 - off * 1.2 + (6 if mine else 0) + (3 if exact else 0) - n * 0.3, e['id'], vt, ch, d)


def find(t):
    if t['id'] in KNOWN and KNOWN[t['id']][1] not in GONE:
        return KNOWN[t['id']]
    best = None
    for q in ('%s %s' % (t['artist'], plain(t)), '%s %s %s' % (t['artist'], plain(t), t['album'])):
        p = yt(['--flat-playlist', '-J', 'ytsearch8:' + q], 90)
        if p.returncode:
            raise YtError(p.stderr)
        for n, e in enumerate(json.loads(p.stdout).get('entries') or []):
            h = fits(t, e, n)
            if h and (best is None or h[0] > best[0]):
                best = h
        if best and best[0] >= 12:
            break
    return best


def cover(url):
    if url not in COVERS:
        data = web(url)
        if data[:3] != b'\xff\xd8\xff' or len(data) < 5000:
            raise RuntimeError('cover is not a picture')
        COVERS[url] = data
    return COVERS[url]


def fetch(t, hit, d):
    from mutagen.mp4 import MP4, MP4Cover
    out = os.path.join(d, hit[1] + '.m4a')
    for wait in (0, 8, 25):                           # YouTube answers 403 now and then; the next try usually works
        time.sleep(wait)
        pace()
        p = yt(login() + ['-f', '140/bestaudio[ext=m4a]', '--no-playlist', '--retries', '3', '-o', out, 'https://www.youtube.com/watch?v=' + hit[1]], 400)
        if p.returncode == 0:
            break
    if p.returncode or not os.path.exists(out):
        raise YtError(p.stderr)
    m = MP4(out)
    if abs(m.info.length - t['dur']) > 8:
        os.remove(out)
        raise RuntimeError('length %.0f, expected %d' % (m.info.length, t['dur']))
    if m.tags is None:
        m.add_tags()
    m['\xa9nam'], m['\xa9ART'], m['aART'], m['\xa9alb'] = [t['title']], [t['artist']], [t['aa']], [t['album']]
    m['trkn'], m['disk'] = [(t['tn'], 0)], [(t['disc'], 0)]
    if t['genre']:
        m['\xa9gen'] = [t['genre']]
    if t['year']:
        m['\xa9day'] = [str(t['year'])]
    if t['cover_url']:
        m['covr'] = [MP4Cover(cover(t['cover_url']), imageformat=MP4Cover.FORMAT_JPEG)]
    m.save()
    return out


def log(**r):
    with LOCK:
        append(LOG, dict(r, when=time.strftime('%F %T')))


def one(t, d):
    hit = find(t)
    for _ in range(4):
        if not hit:
            break
        try:
            return hit, fetch(t, hit, d)
        except RuntimeError as x:                     # upload gone: take the next best one
            if not re.search('not available|unavailable|private video|removed|confirm your age|Premium members|members.only', str(x), re.I):
                raise
            GONE.add(hit[1])
            hit = find(t)
    return None, None


def get(nn, limit=None):
    d = os.path.join(STAGE, nn)
    os.makedirs(d, exist_ok=True)
    done = {r['id'] for r in load(LOG) if r['st'] in ('ok', 'nomatch')}
    for r in load(HITS):
        KNOWN.update({i: tuple(h) for i, h in r['hits'].items()})
    todo = [t for t in load(os.path.join(BATCHES, nn + '.jsonl'))
            if t['id'] not in done and (t['id'] in KNOWN or not os.environ.get('KNOWN_ONLY'))][:limit]
    state, it = dict(bad=0, stop=None, kinds=[]), iter(todo)

    def worker(slot):
        SLOT.n = slot
        while True:
            with LOCK:
                t = None if state['stop'] else next(it, None)
            if t is None:
                return
            if shutil.disk_usage(STAGE).free < 5e9:
                state['stop'] = ('under 5 GB free, stopped', 1)
                return
            song = '%s - %s' % (t['artist'], t['title'])
            try:
                hit, path = one(t, d)
                if path:
                    log(id=t['id'], batch=nn, song=song, st='ok', yt=hit[1], video=hit[2], channel=hit[3], off=hit[4] - t['dur'], file=path)
                else:
                    log(id=t['id'], batch=nn, song=song, st='nomatch')
                state['bad'], state['kinds'] = 0, []
                print('ok ' if path else 'NO ', song, flush=True)
            except Exception as x:
                state['bad'] += 1
                bad = state['bad']
                log(id=t['id'], batch=nn, song=song, st='error', why=str(x)[:200])
                print('ERR', song, str(x)[:120], flush=True)
                state['kinds'].append(getattr(x, 'kind', 'unknown'))
                if bad >= 5:
                    kind = write_block(state['kinds'], str(x))
                    state['stop'] = ('5 errors in a row, stopped (YouTube may be refusing: %s)' % kind,
                                     76 if kind == 'bot' else 75)
                    return
                time.sleep(20 * bad)
            time.sleep(random.uniform(0.5, 1.5))

    with ThreadPoolExecutor(WORKERS) as w:
        for f in [w.submit(worker, i) for i in range(WORKERS)]:
            f.result()
    if state['stop']:
        print(state['stop'][0], flush=True)
        sys.exit(state['stop'][1])


def fingerprint(path):
    import numpy as np
    out = subprocess.run(['ffmpeg', '-v', 'quiet', '-t', '420', '-i', path, '-ac', '1', '-f', 'chromaprint', '-fp_format', 'raw', '-'],
                         capture_output=True, timeout=300).stdout
    return np.frombuffer(out[:len(out) // 4 * 4], dtype='<u4') if len(out) >= 64 else None


def difference(a, b, shift_s=430, overlap_s=20, fps=8.07):
    """Share of differing fingerprint bits at the best alignment: same recording about 0.01-0.20, another song 0.35 and up."""
    import numpy as np
    pop = np.array([bin(i).count('1') for i in range(256)], dtype=np.uint8)
    need, best, m = max(40, int(min(overlap_s * fps, .8 * min(len(a), len(b))))), 1.0, int(shift_s * fps)
    for off in range(-m, m + 1):
        x, y = (a[off:], b) if off >= 0 else (a, b[-off:])
        n = min(len(x), len(y))
        if n >= need:
            best = min(best, pop[np.bitwise_xor(x[:n], y[:n]).view(np.uint8)].sum(dtype=np.int64) / (n * 32.0))
    return float(best)


def verify(nn):
    done = {r['id'] for r in load(VERIFY)}
    T = {t['id']: t for t in load(os.path.join(BATCHES, nn + '.jsonl'))}
    for r in load(LOG):
        if r['batch'] != nn or r['st'] != 'ok' or r['id'] in done or not os.path.exists(r['file']):
            continue
        t, e = T[r['id']], None
        url = (deezer('track/%s' % t['dz']) or {}).get('preview')
        if url:
            try:
                with tempfile.NamedTemporaryFile(suffix='.mp3') as tmp:
                    tmp.write(web(url))
                    tmp.flush()
                    a, b = fingerprint(r['file']), fingerprint(tmp.name)
                e = round(difference(a, b), 3) if a is not None and b is not None else None
            except Exception as x:
                print('no sound check for', r['song'], x)
        sure = ak(t['artist']) in key(r['channel']) and bare(r['video']) == bare(t['title']) and abs(r['off']) <= 3
        st = ('ok' if e <= .25 else 'review' if e < .33 else 'bad') if e is not None else ('ok-nopreview' if sure else 'review')
        append(VERIFY, dict(id=r['id'], batch=nn, song=r['song'], yt=r['yt'], err=e, st=st))
        print('%-12s %s %s' % (st, e, r['song']), flush=True)


def safe(s):
    return re.sub(r'[\\/:*?"<>|\x00-\x1f]', '_', s).strip(' .')[:100] or '_'


def add(nn):
    st = {r['id']: r['st'] for r in load(VERIFY)}
    T = {t['id']: t for t in load(os.path.join(BATCHES, nn + '.jsonl'))}
    n = {'music': 0, 'review': 0}
    for r in load(LOG):
        if r['batch'] != nn or r['st'] != 'ok' or r['id'] not in st or not os.path.exists(r['file']):
            continue
        t, good = T[r['id']], st[r['id']].startswith('ok')
        d = os.path.join(MUSIC, safe(t['aa']), safe(t['album'])) if good else os.path.join(REVIEW, nn)
        os.makedirs(d, exist_ok=True)
        base = safe('%s%02d %s' % ('%d-' % t['disc'] if t['disc'] > 1 else '', t['tn'], t['title']))
        name, k = base + '.m4a', 2
        while os.path.exists(os.path.join(d, name)):
            name, k = '%s (%d).m4a' % (base, k), k + 1
        dest = os.path.join(d, name)
        shutil.move(r['file'], dest)
        append(ADDED, dict(id=r['id'], batch=nn, st='music' if good else 'review',
                           path=dest, when=time.strftime('%F %T')))
        n['music' if good else 'review'] += 1
    print('batch %s: %d songs to %s, %d to %s' % (nn, n['music'], MUSIC, n['review'], REVIEW))


def status():
    L = {r['id']: r['st'] for r in load(LOG)}
    for b in sorted(f for f in os.listdir(BATCHES) if f.endswith('.jsonl')):
        c = [L.get(t['id'], 'todo') for t in load(os.path.join(BATCHES, b))]
        print('batch', b[:-6], len(c), 'songs', {s: c.count(s) for s in sorted(set(c))})


if __name__ == '__main__':
    a = sys.argv[1:]
    if a == ['status']:
        status()
        sys.exit()
    if len(a) not in (2, 3) or a[0] not in ('find', 'get', 'verify', 'add'):
        sys.exit(__doc__)
    if not os.path.exists(os.path.join(BATCHES, a[1] + '.jsonl')):
        sys.exit('no batch %s' % a[1])
    lim = int(a[2]) if len(a) > 2 else None
    if a[0] == 'find':
        for t in load(os.path.join(BATCHES, a[1] + '.jsonl'))[:lim]:
            h = find(t)
            print('%-50s %4d -> %s' % ((t['artist'] + ' - ' + t['title'])[:50], t['dur'], '%.1f %s | %s | %d' % (h[0], h[2], h[3], h[4]) if h else 'NO MATCH'), flush=True)
    elif a[0] == 'get':
        get(a[1], lim)
    else:
        dict(verify=verify, add=add)[a[0]](a[1])
