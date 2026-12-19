import json, os, shutil, sys
DIR = os.path.dirname(os.path.abspath(__file__))
MANIFEST = os.path.join(DIR, 'manifest.json')
def unescape(s):
    return s.replace('\\n', '\n')
if sys.argv[1] == 'apply':
    files = sys.argv[2].split('|')
    olds = unescape(sys.argv[3]).split('|||')
    news = unescape(sys.argv[4]).split('|||')
    assert len(files) == len(olds) == len(news), (files, olds, news)
    saved = []
    for i, f in enumerate(files):
        backup = os.path.join(DIR, f'backup-{i}')
        shutil.copyfile(f, backup)
        saved.append([f, backup])
    json.dump(saved, open(MANIFEST, 'w'))
    for f, old, new in zip(files, olds, news):
        s = open(f).read()
        n = s.count(old)
        if n != 1:
            print(f'NOT APPLIED: {n} occurrences in {f}')
            sys.exit(3)
        open(f, 'w').write(s.replace(old, new, 1))
elif sys.argv[1] == 'restore':
    for f, backup in json.load(open(MANIFEST)):
        shutil.copyfile(backup, f)
    os.remove(MANIFEST)
