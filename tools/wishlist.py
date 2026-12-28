#!/usr/bin/env python3
"""Album wish list -> download batches.

  venv/bin/python tools/wishlist.py albums.txt          show what would be queued
  venv/bin/python tools/wishlist.py albums.txt --go     write data/batches/NN.jsonl
  --own FOLDER   skip songs you already have (reads the tags of mp3 / m4a / flac files)
  --size N       songs per batch (150)

One album per line: artist|album|year|genre   (year and genre may be left out; # starts a comment)
Takes the plain Deezer edition, without deluxe discs, live takes, demos and remixes.

lookup() is the reusable core (the web server's preview/jobs use it);
main() is a thin CLI wrapper with the original output and batch writing.
"""
import argparse, collections, json, os, re, urllib.parse
from concurrent.futures import ThreadPoolExecutor
from names import BATCHES, ak, bare, deezer, fold, load

ED = re.compile(r'(?i)deluxe|super|expanded|anniversary|legacy|collector|instrumental|remix|bonus|dub version|special')
TAIL = re.compile(r'(?i)\s*[\(\[][^\)\]]*(remaster|album version|mono|stereo|\d{4} mix|edition|explicit|single version|lp version|digital)[^\)\]]*[\]\)]'
                  r'|\s+-\s+.*(remaster|version|mono|stereo).*$')
BONUS = re.compile(r'(?i)[\(\[][^\)\]]*\blive\b|\s-\s.*\blive\b|\blive (?:at|in|from|version)\b|demo\b|\bouttake|alternate|remix|rehearsal|\bmix\b|bonus|'
                   r'\btake \d|backing track|a cappella|acapella|radio edit|interview|commentary|early version|unreleased|instrumental')


def n(s):
    return re.sub(r'\W+', '', fold(s or ''))


def na(s):
    return re.sub(r'^the', '', n(s))


def album(line):
    a, b = line[:2]
    found = {}
    for q in ('artist:"%s" album:"%s"' % (a, b), a + ' ' + b):
        for x in (deezer('search/album?limit=25&q=' + urllib.parse.quote(q)) or {}).get('data', []):
            found[x['id']] = x
    c = [x for x in found.values()
         if (na(a) in na(x['artist']['name']) or na(x['artist']['name']) in na(a)) and n(b) in n(x['title']) and x['nb_tracks'] > 3
         and not re.search(r'(?i)tribute|karaoke|\blive\b|symphonic|in the style', x['title'].replace(b, ''))]
    c.sort(key=lambda x: (na(a) != na(x['artist']['name']), bool(ED.search(x['title'].replace(b, ''))), len(x['title']), x['nb_tracks']))
    if not c:
        return line, None, None
    return line, deezer('album/%d' % c[0]['id']), deezer('album/%d/tracks?limit=200' % c[0]['id'])


def owned(folder):
    import mutagen
    out = set()
    for root, _, files in os.walk(folder):
        for f in files:
            if f.lower().endswith(('.mp3', '.m4a', '.flac')):
                try:
                    t = mutagen.File(os.path.join(root, f), easy=True)
                    for a in (t.get('artist') or []) + (t.get('albumartist') or []):
                        out.add((ak(a), bare(t['title'][0])))
                except Exception:
                    pass                  # unreadable or untagged file: treated as not owned
    return out


def batch_numbers(batches_dir=None):
    batches_dir = batches_dir or BATCHES
    if not os.path.isdir(batches_dir):
        return []
    return [int(f[:-6]) for f in os.listdir(batches_dir) if re.fullmatch(r'\d+\.jsonl', f)]


def queued_keys(batches_dir=None):
    """(artist, title) keys of every song any batch already queued,
    including failed or deleted ones: they are never queued again."""
    batches_dir = batches_dir or BATCHES
    return {(ak(t['artist']), bare(t['title']))
            for k in batch_numbers(batches_dir)
            for t in load(os.path.join(batches_dir, '%02d.jsonl' % k))}


def lookup(lines, have=None, queued=None, batches_dir=None):
    """Look up albums on Deezer and filter their tracks. Writes nothing.

    lines: [(artist, album, year, genre), ...]
    have: set of (artist-key, title-key) already owned (see owned())
    queued: set of keys already in a batch; loaded from batches_dir if None.
            It is updated in place as tracks are kept, like the CLI always did.

    Returns {'albums': [...], 'tracks': [...], 'drop': Counter, 'nums': [...]}
    where each album entry has the input, found/check flags, the matched
    Deezer album, kept track dicts (same fields as batch rows) and dropped
    tracks with reasons.
    """
    have = have if have is not None else set()
    nums = batch_numbers(batches_dir)
    if queued is None:
        queued = queued_keys(batches_dir)
    with ThreadPoolExecutor(4) as pool:
        got = list(pool.map(album, lines))
    albums, out, drop = [], [], collections.Counter()
    for (a, b, year, genre), al, tr in got:
        entry = {'input': {'artist': a, 'album': b, 'year': year, 'genre': genre},
                 'found': False, 'check': False, 'matched': None,
                 'tracks': [], 'dropped': [], 'size_mb': 0.0}
        albums.append(entry)
        if not al or not (tr or {}).get('data'):
            continue
        entry['found'] = True
        entry['check'] = na(a) != na(al['artist']['name']) or n(b) != n(al['title'])
        entry['matched'] = {'artist': al['artist']['name'], 'title': al['title'],
                            'cover_url': al.get('cover_xl') or '',
                            'year': (al.get('release_date') or '')[:4],
                            'dz_album': al['id']}
        for t in tr['data']:
            title, artist = TAIL.sub('', t['title']).strip() or t['title'], t['artist']['name']
            k = (ak(artist), bare(title))
            why = ('bonus disc' if t['disk_number'] > 1 and ED.search(al['title']) else
                   'live / demo / remix' if BONUS.search(t['title']) and not re.search('(?i)live', b) else
                   'odd length' if not 40 <= t['duration'] <= 1600 else
                   'already queued' if k in queued else 'already owned' if k in have else None)
            if why:
                drop[why] += 1
                entry['dropped'].append({'id': 'dz%d' % t['id'], 'dz': t['id'],
                                         'title': title, 'artist': artist,
                                         'disc': t['disk_number'],
                                         'tn': t['track_position'],
                                         'dur': t['duration'], 'reason': why})
                continue
            queued.add(k)
            row = dict(id='dz%d' % t['id'], dz=t['id'], title=title, artist=artist, aa=a, album=b, tn=t['track_position'], disc=t['disk_number'],
                       dur=t['duration'], genre=genre, year=year or (al.get('release_date') or '')[:4], dz_album=al['id'], cover_url=al.get('cover_xl') or '')
            entry['tracks'].append(row)
            out.append(row)
        entry['size_mb'] = sum(t['dur'] for t in entry['tracks']) * .0162
    return {'albums': albums, 'tracks': out, 'drop': drop, 'nums': nums}


def write_batches(tracks, size=150, batches_dir=None):
    """Write track rows to the next NN.jsonl batch files. Returns ['NN', ...]."""
    batches_dir = batches_dir or BATCHES
    os.makedirs(batches_dir, exist_ok=True)
    nums = batch_numbers(batches_dir)
    names = []
    for i in range(0, len(tracks), size):
        k = max(nums, default=0) + 1 + i // size
        with open(os.path.join(batches_dir, '%02d.jsonl' % k), 'x', encoding='utf8') as f:
            f.writelines(json.dumps(t, ensure_ascii=False) + '\n' for t in tracks[i:i + size])
        names.append('%02d' % k)
    return names


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument('list')
    p.add_argument('--go', action='store_true')
    p.add_argument('--own')
    p.add_argument('--size', type=int, default=150)
    o = p.parse_args()
    if o.own and not os.path.isdir(o.own):
        p.error('no such folder: ' + o.own)
    lines = []
    for l in open(o.list, encoding='utf8'):
        if l.strip() and not l.startswith('#'):
            parts = [x.strip() for x in l.split('|')]
            if len(parts) < 2 or not parts[0] or not parts[1]:
                p.error('need artist|album: ' + l.strip())
            lines.append((parts + ['', ''])[:4])
    have = owned(o.own) if o.own else set()
    result = lookup(lines, have=have)
    out, drop, nums = result['tracks'], result['drop'], result['nums']
    for entry in result['albums']:
        a, b = entry['input']['artist'], entry['input']['album']
        if not entry['found']:
            print('NOT FOUND ', a, '-', b)
        elif entry['check']:
            print('CHECK     ', a, '-', b, '<-', entry['matched']['artist'], '-', entry['matched']['title'])
    print('%d songs from %d albums, about %.0f MB' % (len(out), len({t['dz_album'] for t in out}), sum(t['dur'] for t in out) * .0162),
          '| left out:', dict(drop) or 'nothing')
    if o.go:
        for name in write_batches(out, size=o.size):
            print('batch %s written' % name)
    else:
        for i in range(0, len(out), o.size):
            k = max(nums, default=0) + 1 + i // o.size
            print('batch %02d (dry run, add --go)' % k)


if __name__ == '__main__':
    main()
