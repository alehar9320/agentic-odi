const { execSync } = require('child_process');
const output = execSync('gh issue list --state open --limit 200 --json number,title,labels,closedByPullRequestsReferences', { encoding: 'utf-8' });
const data = JSON.parse(output);

console.log("=== Issues with size:S OR size/S (no in-progress, no needs-breakdown, no PR) ===");
for (const issue of data) {
    const labels = issue.labels.map(l => l.name);
    const has_size_s = labels.includes('size:S') || labels.includes('size/S');
    const has_in_progress = labels.includes('status/in-progress');
    const has_needs_breakdown = labels.includes('needs-human-breakdown');
    const has_pr = issue.closedByPullRequestsReferences.length > 0;
    
    if (has_size_s && !has_in_progress && !has_needs_breakdown && !has_pr) {
        console.log(`Issue #${issue.number}: ${issue.title}`);
        console.log(`  Labels: ${labels.join(', ')}`);
        console.log();
    }
}