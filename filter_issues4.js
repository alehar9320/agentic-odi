const { execSync } = require('child_process');
const output = execSync('gh issue list --state open --limit 200 --json number,title,labels,closedByPullRequestsReferences,body', { encoding: 'utf-8' });
const data = JSON.parse(output);

console.log("=== Issues with no in-progress, no needs-breakdown, no PR, no blocked, no epic ===");
for (const issue of data) {
    const labels = issue.labels.map(l => l.name);
    const has_in_progress = labels.includes('status/in-progress');
    const has_needs_breakdown = labels.includes('needs-human-breakdown');
    const has_pr = issue.closedByPullRequestsReferences.length > 0;
    const has_blocked = labels.includes('blocked');
    const has_epic = labels.includes('epic');
    const has_ready = labels.includes('ready-for-dev');
    
    if (!has_in_progress && !has_needs_breakdown && !has_pr && !has_blocked && !has_epic) {
        console.log(`Issue #${issue.number}: ${issue.title}`);
        console.log(`  Labels: ${labels.join(', ')}`);
        console.log(`  ready-for-dev: ${has_ready}`);
        console.log();
    }
}