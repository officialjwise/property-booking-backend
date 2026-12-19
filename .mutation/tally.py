import json, re, sys
# usage: tally.py report.json target-spec-substring name-regex
report, target, pattern = sys.argv[1], sys.argv[2], sys.argv[3]
data = json.load(open(report))
rx = re.compile(pattern)
matched = []
others = {'passed': 0, 'failed': 0}
for f in data['testResults']:
    for t in f['assertionResults']:
        if re.search(target, f['name']) and rx.search(t['fullName']):
            msg = ''
            if t['status'] == 'failed' and t.get('failureMessages'):
                msg = t['failureMessages'][0].split('\n')[0][:160]
            matched.append((t['status'], t['title'], msg))
        elif t['status'] in others:
            others[t['status']] += 1
failed = sum(1 for s, _, _ in matched if s == 'failed')
passed = sum(1 for s, _, _ in matched if s == 'passed')
print(f"target: {failed} failed, {passed} passed, {len(matched) - failed - passed} other, of {len(matched)} | beside it: {others['failed']} failed, {others['passed']} passed")
for s, title, msg in matched:
    print(f"  {s:7} {title[:110]}" + (f"\n          {msg}" if msg else ''))
