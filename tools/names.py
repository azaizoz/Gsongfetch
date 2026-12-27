"""Paths, name normalising and small helpers shared by all scripts."""
import json, os, re, threading, time, unicodedata, urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.abspath(os.environ.get('SONGFETCH_DATA') or os.path.join(ROOT, 'data'))
MUSIC = os.path.abspath(os.environ.get('SONGFETCH_MUSIC') or os.path.join(DATA, 'music'))
BATCHES, STAGE, REVIEW = (os.path.join(DATA, d) for d in ('batches', 'incoming', 'review'))
LOG, HITS, VERIFY = (os.path.join(DATA, f) for f in ('get_log.jsonl', 'playlist_hits.jsonl', 'verify.jsonl'))
for d in (BATCHES, STAGE, REVIEW, MUSIC):
    os.makedirs(d, exist_ok=True)

VERSION_WORDS = ['live', 'remix', 'acoustic', 'slowed', 'sped up', 'speed up', 'nightcore', 'cover', 'instrumental', 'demo',
                 'reverb', 'radio edit', 'extended', 'unplugged', 'karaoke', '8d', 'bass boosted', 'phonk remix', 'mashup']
NOISE = (r'(official\s*(music\s*)?(video|audio|visuali[sz]er|lyric video)?|lyrics?(\s*video)?|audio|hd|hq|4k|explicit|clean|'
         r'visuali[sz]er|music video|video oficial|clip officiel|full album|remaster(ed)?(\s*\d{4})?|\d{4}\s*remaster(ed)?)')


def fold(s):
    s = unicodedata.normalize('NFKD', s.replace('\ufeff', ''))
    s = ''.join(c for c in s if not unicodedata.combining(c)).lower()
    return s.replace('&', ' and ').replace('$', 's')


def has_version(s):
    return any(re.search(r'\b' + re.escape(v) + r'\b', s) for v in VERSION_WORDS)


def norm_title(t):
    f = fold(t)
    f = re.sub(r'[\(\[]\s*(feat|ft|with|prod)\.?\b[^\)\]]*[\)\]]', ' ', f)
    f = re.sub(r'\s(feat|ft)\.?\s.*$', ' ', f)
    f = re.sub(r'[\(\[][^\)\]]*\b' + NOISE + r'\b[^\)\]]*[\)\]]', ' ', f)
    f = re.sub(r'[\(\[][^\)\]]*[\)\]]', lambda m: m.group(0) if has_version(m.group(0)) else ' ', f)
    return re.sub(r'[\W_]+', ' ', f).strip()


def norm_artist(a):
    f = re.sub(r'vevo$', '', re.sub(r'\s*-\s*topic$', '', fold(a)))
    f = re.split(r'\s*(,|;| x | feat\.? | ft\.? | and | with |/)\s*', f)[0]
    return re.sub(r'[\W_]+', '', re.sub(r'^the\s+', '', f))


def key(s):
    return norm_title(s or '').replace(' ', '') or re.sub(r'\W', '', (s or '').casefold()) or (s or '').strip()


def ak(s):
    return norm_artist(s or '') or key(s)


def bare(t):
    """Title key without brackets, ' - Remastered 2011' tails and feat."""
    t = re.sub(r'(?i)\s+-\s+.*\b(remaster|remastered|version|mix|mono|stereo|edit|from)\b.*$', '', t or '')
    t2 = re.sub(r'\s*[\(\[【][^\)\]】]*[\)\]】]', ' ', t)
    return key(t2 if key(t2) else t)


def load(p):
    out = []
    if os.path.exists(p):
        with open(p, encoding='utf8') as f:
            for l in f:
                try:
                    out.append(json.loads(l))
                except ValueError:
                    pass                  # half a line after a crash
    return out


def append(p, row):
    with open(p, 'a', encoding='utf8') as f:
        f.write(json.dumps(row, ensure_ascii=False) + '\n')


def web(url):
    return urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': 'songfetch/0.1'}), timeout=30).read()


_LOCK, _NEXT = threading.Lock(), [0.0]


def deezer(path):
    """Deezer's public API, at most about 7 calls a second. {} = not found, None = no answer."""
    for i in range(5):
        with _LOCK:
            wait = _NEXT[0] - time.time()
            _NEXT[0] = max(time.time(), _NEXT[0]) + 0.14
        time.sleep(max(0, wait))
        try:
            d = json.loads(web('https://api.deezer.com/' + path))
            if not d.get('error'):
                return d
            if d['error'].get('code') == 800:
                return {}
        except Exception:
            pass
        time.sleep(1.5 * (i + 1))
    return None
