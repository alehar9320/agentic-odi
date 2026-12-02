const { execSync } = require('child_process');

const output = execSync('gh issue list --state open --json number,title,labels,closedByPullRequestsReferences --limit 100', { encoding: 'utf8' });
const issues = JSON.parse(output);

const eligible = issues.filter(issue => {
    const labels = issue.labels.map(l => l.name);
    
    // Must have no PR references
    if (issue.closedByPullRequestsReferences.length > 0) return false;
    
    // Must have ready-for-dev
    if (!labels.includes('ready-for-dev')) return false;
    
    // Must be size XS or S
    const hasSize = labels.some(l => ['size/XS', 'size/S', 'size:S', 'size:XS'].includes(l));
    if (!hasSize) return false;
    
    // Must NOT have status/in-progress
    if (labels.includes('status/in-progress')) return false;
    
    // Must NOT have openhands-bot
    if (labels.includes('openhands-bot')) return false;
    
    // Must NOT have any claim labels
    const hasClaim = labels.some(l => 
        l.startsWith('kilo/') || l.startsWith('openhands/') || 
        l.startsWith('kiro/') || l.startsWith('freebuff/') || 
        l.startsWith('qoder/') || l === 'kilocode-bot'
    );
    if (hasClaim) return false;
    
    return true;
});

if (eligible.length === 0) {
    console.log("No candidate issues eligible for automated implementation.");
    process.exit(0);
}

const priorityOrder = { 'priority/high': 0, 'priority/medium': 1, 'priority/low': 2 };
eligible.sort((a, b) => {
    const aLabels = a.labels.map(l => l.name);
    const bLabels = b.labels.map(l => l.name);
    const aPriority = aLabels.find(l => l.startsWith('priority/')) || 'priority/low';
    const bPriority = bLabels.find(l => l.startsWith('priority/')) || 'priority/low';
    const pDiff = priorityOrder[aPriority] - priorityOrder[bPriority];
    if (pDiff !== 0) return pDiff;
    return a.number - b.number;
});

for (const issue of eligible) {
    const labels = issue.labels.map(l => l.name);
    console.log(`Issue #${issue.number}: ${issue.title}`);
    console.log(`  Labels: ${labels.join(', ')}`);
    console.log();
}