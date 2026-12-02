import json
import subprocess
import sys

# Get issues from gh CLI
result = subprocess.run(
    ['gh', 'issue', 'list', '--state', 'open', '--json', 'number,title,labels,closedByPullRequestsReferences', '--limit', '100'],
    capture_output=True, text=True
)
data = json.loads(result.stdout)

eligible = []
for issue in data:
    labels = [l['name'] for l in issue['labels']]
    
    # Must have no PR references
    if issue['closedByPullRequestsReferences']:
        continue
    
    # Must have ready-for-dev
    if 'ready-for-dev' not in labels:
        continue
    
    # Must be size XS or S
    has_size = any(l in labels for l in ['size/XS', 'size/S', 'size:S', 'size:XS'])
    if not has_size:
        continue
    
    # Must NOT have status/in-progress
    if 'status/in-progress' in labels:
        continue
    
    # Must NOT have openhands-bot
    if 'openhands-bot' in labels:
        continue
    
    # Must NOT have any claim labels
    has_claim = any(l.startswith(('kilo/', 'openhands/', 'kiro/', 'freebuff/', 'qoder/')) or l == 'kilocode-bot' for l in labels)
    if has_claim:
        continue
    
    eligible.append(issue)

if not eligible:
    print("No candidate issues eligible for automated implementation.")
    sys.exit(0)

# Sort by priority (high first), then by number
priority_order = {'priority/high': 0, 'priority/medium': 1, 'priority/low': 2}
eligible.sort(key=lambda i: (priority_order.get(next((l for l in [l['name'] for l in i['labels']] if l.startswith('priority/')), 'priority/low')), i['number']))

for issue in eligible:
    labels = [l['name'] for l in issue['labels']]
    print(f"Issue #{issue['number']}: {issue['title']}")
    print(f"  Labels: {labels}")
    print()
