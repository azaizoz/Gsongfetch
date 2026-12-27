#!/usr/bin/env python3
"""Find queued songs inside YouTube Music albums: one listing per album instead of one search per song.

  venv/bin/python tools/album_map.py NN [NN...]     writes data/playlist_hits.jsonl, which get.py uses

Never takes an album as a whole: each song must have our title and be within 4 s of our length,
so bonus tracks and wrong uploads drop out. Songs not found here are searched one by one by get.py.
"""
import collections, json, os, sys, time, urllib.parse
from concurrent.futures import ThreadPoolExecutor
from names import BATCHES, HITS, LOG, ak, append, bare, key, load
from get import BADV, yt


def listing(url, *a):
    p = yt(['--flat-playlist', '-J', *a, url], 60)
    if p.returncode and not p.stdout.strip().startswith('{'):
        raise RuntimeError(p.stderr.strip()[-150:])
    return [e for e in (json.loads(p.stdout) or {}).get('entries') or [] if e]


def words(s):
    return {x.lower() for x in BADV.findall(s)}


def album(T):
    best = {}
    q = urllib.parse.quote('%s %s' % (T[0]['aa'], T[0]['album']))
    for a in listing('https://music.youtube.com/search?q=%s#albums' % q, '--playlist-items', '1:3'):
        E, used, got = listing(a['url']), set(), {}
        for t in T:
            c = [(abs((e.get('duration') or 0) - t['dur']), e['id'], e) for e in E if e.get('id') and e['id'] not in used and e.get('title')
                 and bare(e['title']) == bare(t['title']) and not words(e['title']) - words(t['title'])]
            c = [x for x in c if x[0] <= 4]
            if c:
                off, v, e = min(c, key=lambda x: x[:2])
                used.add(v)
                ch = e.get('channel') or e.get('uploader') or ''
                mine = any(x and (x in key(ch) or (len(key(ch)) > 3 and key(ch) in x)) for x in (ak(t['artist']), ak(t['aa'])))
                got[t['id']] = ([20 - off, v, e['title'], ch, e['duration']], mine)
        most = len(got) >= max(3, .6 * len(T))          # nearly the whole album fits: the channel name may be spelled otherwise
        best = max(best, {i: h for i, (h, mine) in got.items() if mine or most}, key=len)
        if len(best) >= .8 * len(T):
            break
    return best


def attempt(x):
    g, T = x
    for wait in (3, 15, None):
        try:
            return g, T, album(T)
        except Exception as e:
            if wait is None:
                print('ERR', g, str(e)[:120], flush=True)
                return g, T, None
            time.sleep(wait)


def run(nn):
    done = {r['id'] for r in load(LOG) if r['st'] in ('ok', 'nomatch')}
    old = {r['group'] for r in load(HITS)}
    G = collections.defaultdict(list)
    for t in load(os.path.join(BATCHES, nn + '.jsonl')):
        if t['id'] not in done:
            G['%s:%s' % (nn, t['dz_album'])].append(t)
    G = {g: T for g, T in G.items() if g not in old and len(T) > 1}
    with ThreadPoolExecutor(2) as p:
        for g, T, h in p.map(attempt, G.items()):
            print('found %d of %d  %s - %s' % (len(h or {}), len(T), T[0]['aa'], T[0]['album']), flush=True)
            if h is not None:
                append(HITS, dict(group=g, hits=h))


if __name__ == '__main__':
    if len(sys.argv) < 2 or sys.argv[1].startswith('-'):
        sys.exit(__doc__)
    for nn in sys.argv[1:]:
        run(nn)
