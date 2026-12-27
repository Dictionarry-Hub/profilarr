import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { expect, test } from 'vitest';
import { runCommand } from '#utils/command.ts';
import {
	createGitHubClient,
	findCurrentMilestone,
	parseWebhookEvent,
	planItemSync,
	planReleaseSync,
	syncRelease,
	TRIAGE_LABEL,
	type IssueSnapshot,
	type MilestoneRef,
	type ProjectBoardItem,
	type PullRequestSnapshot
} from '#scripts/roadmap-sync.ts';

const CURRENT_MILESTONE: MilestoneRef = { number: 3, title: 'v2.4.0' };
const FUTURE_MILESTONE: MilestoneRef = { number: 5, title: 'v2.5.0' };

function makeIssue(overrides: Partial<IssueSnapshot> = {}): IssueSnapshot {
	return {
		kind: 'issue',
		nodeId: 'I_kwDOExample1',
		number: 1100,
		state: 'OPEN',
		author: 'contributor',
		labels: [],
		issueType: null,
		milestone: null,
		projectItem: null,
		...overrides
	};
}

function makePullRequest(overrides: Partial<PullRequestSnapshot> = {}): PullRequestSnapshot {
	return {
		kind: 'pull_request',
		nodeId: 'PR_kwDOExample1',
		number: 1101,
		state: 'OPEN',
		merged: false,
		isDraft: false,
		baseRefName: 'develop',
		author: 'contributor',
		labels: [],
		milestone: null,
		projectItem: null,
		...overrides
	};
}

// ---------------------------------------------------------------------------
// Earliest open semver milestone resolution
// ---------------------------------------------------------------------------

test('findCurrentMilestone picks the lowest semver vMAJOR.MINOR.PATCH and ignores non-semver', () => {
	const milestones: MilestoneRef[] = [
		{ number: 1, title: '2.0.0' },
		{ number: 2, title: 'v2.x.x' },
		{ number: 3, title: 'backlog' },
		{ number: 4, title: 'v2.10.0' },
		{ number: 5, title: 'v2.4.0' },
		{ number: 6, title: 'v2.4.1' },
		{ number: 7, title: 'v3.0.0' },
		{ number: 8, title: 'v2.4.0-rc.1' }
	];

	expect(findCurrentMilestone(milestones)).toStrictEqual({ number: 5, title: 'v2.4.0' });
});

test('findCurrentMilestone compares major, minor, and patch numerically', () => {
	expect(
		findCurrentMilestone([
			{ number: 1, title: 'v10.0.0' },
			{ number: 2, title: 'v2.9.10' },
			{ number: 3, title: 'v2.9.2' }
		])
	).toStrictEqual({ number: 3, title: 'v2.9.2' });

	expect(findCurrentMilestone([{ number: 1, title: 'unversioned' }])).toBeNull();
	expect(findCurrentMilestone([])).toBeNull();
});

// ---------------------------------------------------------------------------
// Issue transitions
// ---------------------------------------------------------------------------

test('issue opened with triage label and no type is added to Needs Triage', () => {
	const issue = makeIssue({
		labels: [TRIAGE_LABEL],
		issueType: null,
		projectItem: null
	});

	expect(planItemSync(issue, CURRENT_MILESTONE, 'opened')).toStrictEqual([
		{ type: 'add_to_project', contentId: issue.nodeId },
		{ type: 'set_status', status: 'Needs Triage', contentId: issue.nodeId }
	]);
});

test('issue stays in Needs Triage when unlabeled without a native issueType', () => {
	const issue = makeIssue({
		labels: [],
		issueType: null,
		projectItem: { itemId: 'PVTI_1', status: 'Needs Triage', isArchived: false }
	});

	expect(planItemSync(issue, CURRENT_MILESTONE, 'unlabeled')).toStrictEqual([]);
});

test('issue stays in Needs Triage when typed while triage label is still present', () => {
	const issue = makeIssue({
		labels: [TRIAGE_LABEL],
		issueType: '🐛 Bug',
		projectItem: { itemId: 'PVTI_1', status: 'Needs Triage', isArchived: false }
	});

	expect(planItemSync(issue, CURRENT_MILESTONE, 'typed')).toStrictEqual([]);
});

test('issue moves to Backlog once triage label is removed and native issueType is set', () => {
	const issue = makeIssue({
		labels: [],
		issueType: '🚀 Feature',
		milestone: null,
		projectItem: { itemId: 'PVTI_1', status: 'Needs Triage', isArchived: false }
	});

	expect(planItemSync(issue, CURRENT_MILESTONE, 'unlabeled')).toStrictEqual([
		{ type: 'set_status', status: 'Backlog', itemId: 'PVTI_1', contentId: issue.nodeId }
	]);
});

test('issue with current milestone moves to In Progress and strips triage label', () => {
	const issue = makeIssue({
		labels: [TRIAGE_LABEL],
		issueType: null,
		milestone: CURRENT_MILESTONE,
		projectItem: { itemId: 'PVTI_1', status: 'Needs Triage', isArchived: false }
	});

	expect(planItemSync(issue, CURRENT_MILESTONE, 'milestoned')).toStrictEqual([
		{ type: 'remove_label', number: issue.number, label: TRIAGE_LABEL },
		{ type: 'set_status', status: 'In Progress', itemId: 'PVTI_1', contentId: issue.nodeId }
	]);
});

test('issue with future milestone goes to Backlog when triaged', () => {
	const issue = makeIssue({
		labels: [],
		issueType: '🐛 Bug',
		milestone: FUTURE_MILESTONE,
		projectItem: { itemId: 'PVTI_1', status: 'Needs Triage', isArchived: false }
	});

	expect(planItemSync(issue, CURRENT_MILESTONE, 'milestoned')).toStrictEqual([
		{ type: 'set_status', status: 'Backlog', itemId: 'PVTI_1', contentId: issue.nodeId }
	]);
});

test('issue demilestoned from current milestone regresses to Backlog when triaged', () => {
	const issue = makeIssue({
		labels: [],
		issueType: '🐛 Bug',
		milestone: null,
		projectItem: { itemId: 'PVTI_1', status: 'In Progress', isArchived: false }
	});

	expect(planItemSync(issue, CURRENT_MILESTONE, 'demilestoned')).toStrictEqual([
		{ type: 'set_status', status: 'Backlog', itemId: 'PVTI_1', contentId: issue.nodeId }
	]);
});

test('closed issue is deleted from the project board', () => {
	const issue = makeIssue({
		state: 'CLOSED',
		projectItem: { itemId: 'PVTI_1', status: 'In Progress', isArchived: false }
	});

	expect(planItemSync(issue, CURRENT_MILESTONE, 'closed')).toStrictEqual([
		{ type: 'delete_project_item', itemId: 'PVTI_1' }
	]);

	const offBoard = makeIssue({ state: 'CLOSED', projectItem: null });
	expect(planItemSync(offBoard, CURRENT_MILESTONE, 'closed')).toStrictEqual([]);
});

test('reopened issue is re-added to the board according to current fields', () => {
	const issue = makeIssue({
		state: 'OPEN',
		labels: [],
		issueType: '🐛 Bug',
		milestone: null,
		projectItem: null
	});

	expect(planItemSync(issue, CURRENT_MILESTONE, 'reopened')).toStrictEqual([
		{ type: 'add_to_project', contentId: issue.nodeId },
		{ type: 'set_status', status: 'Backlog', contentId: issue.nodeId }
	]);
});

test('pinned meta-issue #936 is always ignored', () => {
	const issue = makeIssue({
		number: 936,
		labels: [TRIAGE_LABEL],
		projectItem: null
	});

	expect(planItemSync(issue, CURRENT_MILESTONE, 'opened')).toStrictEqual([]);
	expect(
		parseWebhookEvent('issues', {
			action: 'opened',
			issue: { node_id: 'I_936', number: 936, user: { login: 'santiagosayshey' } }
		})
	).toStrictEqual({ kind: 'skip', reason: 'ignored issue #936' });
});

// ---------------------------------------------------------------------------
// Pull request transitions
// ---------------------------------------------------------------------------

test('opened non-draft PR without current milestone gets triage label and moves to Needs Triage', () => {
	const pr = makePullRequest({
		labels: [],
		milestone: null,
		projectItem: null
	});

	expect(planItemSync(pr, CURRENT_MILESTONE, 'opened')).toStrictEqual([
		{ type: 'add_label', number: pr.number, label: TRIAGE_LABEL },
		{ type: 'add_to_project', contentId: pr.nodeId },
		{ type: 'set_status', status: 'Needs Triage', contentId: pr.nodeId }
	]);
});

test('draft PR stays off the board and converted_to_draft removes an existing card', () => {
	const newDraft = makePullRequest({ isDraft: true, projectItem: null });
	expect(planItemSync(newDraft, CURRENT_MILESTONE, 'opened')).toStrictEqual([]);

	const convertedDraft = makePullRequest({
		isDraft: true,
		projectItem: { itemId: 'PVTI_PR1', status: 'Needs Triage', isArchived: false }
	});
	expect(planItemSync(convertedDraft, CURRENT_MILESTONE, 'converted_to_draft')).toStrictEqual([
		{ type: 'delete_project_item', itemId: 'PVTI_PR1' }
	]);
});

test('ready_for_review PR without current milestone gets triage label and moves to Needs Triage', () => {
	const pr = makePullRequest({
		isDraft: false,
		labels: [],
		milestone: null,
		projectItem: null
	});

	expect(planItemSync(pr, CURRENT_MILESTONE, 'ready_for_review')).toStrictEqual([
		{ type: 'add_label', number: pr.number, label: TRIAGE_LABEL },
		{ type: 'add_to_project', contentId: pr.nodeId },
		{ type: 'set_status', status: 'Needs Triage', contentId: pr.nodeId }
	]);
});

test('open PR moves to Backlog when triage label is removed', () => {
	const pr = makePullRequest({
		labels: [],
		milestone: null,
		projectItem: { itemId: 'PVTI_PR1', status: 'Needs Triage', isArchived: false }
	});

	expect(planItemSync(pr, CURRENT_MILESTONE, 'unlabeled')).toStrictEqual([
		{ type: 'set_status', status: 'Backlog', itemId: 'PVTI_PR1', contentId: pr.nodeId }
	]);
});

test('open PR with current milestone strips triage label and moves to In Progress', () => {
	const pr = makePullRequest({
		labels: [TRIAGE_LABEL],
		milestone: CURRENT_MILESTONE,
		projectItem: { itemId: 'PVTI_PR1', status: 'Needs Triage', isArchived: false }
	});

	expect(planItemSync(pr, CURRENT_MILESTONE, 'milestoned')).toStrictEqual([
		{ type: 'remove_label', number: pr.number, label: TRIAGE_LABEL },
		{ type: 'set_status', status: 'In Progress', itemId: 'PVTI_PR1', contentId: pr.nodeId }
	]);
});

test('open PR with future milestone stays in Backlog when not triage-labeled', () => {
	const pr = makePullRequest({
		labels: [],
		milestone: FUTURE_MILESTONE,
		projectItem: { itemId: 'PVTI_PR1', status: 'In Progress', isArchived: false }
	});

	expect(planItemSync(pr, CURRENT_MILESTONE, 'milestoned')).toStrictEqual([
		{ type: 'set_status', status: 'Backlog', itemId: 'PVTI_PR1', contentId: pr.nodeId }
	]);
});

test('PR merged into develop with existing milestone moves to Testing', () => {
	const pr = makePullRequest({
		state: 'MERGED',
		merged: true,
		baseRefName: 'develop',
		milestone: CURRENT_MILESTONE,
		labels: [],
		projectItem: { itemId: 'PVTI_PR1', status: 'In Progress', isArchived: false }
	});

	expect(planItemSync(pr, CURRENT_MILESTONE, 'closed')).toStrictEqual([
		{ type: 'set_status', status: 'Testing', itemId: 'PVTI_PR1', contentId: pr.nodeId }
	]);
});

test('PR merged into develop without milestone assigns current milestone, clears triage, and moves to Testing', () => {
	const pr = makePullRequest({
		state: 'MERGED',
		merged: true,
		baseRefName: 'develop',
		milestone: null,
		labels: [TRIAGE_LABEL],
		projectItem: { itemId: 'PVTI_PR1', status: 'Needs Triage', isArchived: false }
	});

	expect(planItemSync(pr, CURRENT_MILESTONE, 'closed')).toStrictEqual([
		{
			type: 'set_milestone',
			number: pr.number,
			milestoneNumber: CURRENT_MILESTONE.number,
			milestoneTitle: CURRENT_MILESTONE.title
		},
		{ type: 'remove_label', number: pr.number, label: TRIAGE_LABEL },
		{ type: 'set_status', status: 'Testing', itemId: 'PVTI_PR1', contentId: pr.nodeId }
	]);
});

test('PR merged into non-develop branch is ignored', () => {
	const pr = makePullRequest({
		state: 'MERGED',
		merged: true,
		baseRefName: 'hotfix/v2.3.1',
		milestone: null,
		projectItem: null
	});

	expect(planItemSync(pr, CURRENT_MILESTONE, 'closed')).toStrictEqual([]);
});

test('closed unmerged PR is deleted from the project board', () => {
	const pr = makePullRequest({
		state: 'CLOSED',
		merged: false,
		projectItem: { itemId: 'PVTI_PR1', status: 'Backlog', isArchived: false }
	});

	expect(planItemSync(pr, CURRENT_MILESTONE, 'closed')).toStrictEqual([
		{ type: 'delete_project_item', itemId: 'PVTI_PR1' }
	]);
});

test('Released status is terminal and never regressed on merged PR updates', () => {
	const pr = makePullRequest({
		state: 'MERGED',
		merged: true,
		baseRefName: 'develop',
		milestone: CURRENT_MILESTONE,
		labels: [TRIAGE_LABEL],
		projectItem: { itemId: 'PVTI_PR1', status: 'Released', isArchived: false }
	});

	expect(planItemSync(pr, CURRENT_MILESTONE, 'labeled')).toStrictEqual([]);
});

test('dependabot and dependabot[bot] are ignored in both planner and webhook parser', () => {
	for (const author of ['dependabot', 'dependabot[bot]']) {
		const pr = makePullRequest({ author, projectItem: null });
		expect(planItemSync(pr, CURRENT_MILESTONE, 'opened')).toStrictEqual([]);

		expect(
			parseWebhookEvent('pull_request_target', {
				action: 'opened',
				pull_request: {
					node_id: 'PR_dep',
					number: 1200,
					user: { login: author }
				}
			})
		).toStrictEqual({ kind: 'skip', reason: `ignored author ${author}` });
	}
});

// ---------------------------------------------------------------------------
// Release rollover planning & pagination
// ---------------------------------------------------------------------------

test('planReleaseSync moves matching Testing items to Released, closes matching milestone, and ignores Backlog/other milestones', () => {
	const items: ProjectBoardItem[] = [
		{
			itemId: 'PVTI_1',
			isArchived: false,
			status: 'Testing',
			contentId: 'PR_1',
			milestoneTitle: 'v2.4.0'
		},
		{
			itemId: 'PVTI_2',
			isArchived: false,
			status: 'Testing',
			contentId: 'PR_2',
			milestoneTitle: 'v2.5.0'
		},
		{
			itemId: 'PVTI_3',
			isArchived: false,
			status: 'Backlog',
			contentId: 'I_3',
			milestoneTitle: 'v2.5.0'
		},
		{
			itemId: 'PVTI_4',
			isArchived: false,
			status: 'In Progress',
			contentId: 'PR_4',
			milestoneTitle: 'v2.4.0'
		},
		{
			itemId: 'PVTI_5',
			isArchived: false,
			status: 'Released',
			contentId: 'PR_5',
			milestoneTitle: 'v2.4.0'
		},
		{
			itemId: 'PVTI_6',
			isArchived: true,
			status: 'Testing',
			contentId: 'PR_6',
			milestoneTitle: 'v2.4.0'
		}
	];

	const actions = planReleaseSync('v2.4.0', items, [CURRENT_MILESTONE, FUTURE_MILESTONE]);
	expect(actions).toStrictEqual([
		{ type: 'set_status', status: 'Released', itemId: 'PVTI_1', contentId: 'PR_1' },
		{
			type: 'close_milestone',
			milestoneNumber: CURRENT_MILESTONE.number,
			milestoneTitle: CURRENT_MILESTONE.title
		}
	]);
});

test('planReleaseSync is a clean no-op for hotfix tags with no matching cards or milestone', () => {
	const items: ProjectBoardItem[] = [
		{
			itemId: 'PVTI_1',
			isArchived: false,
			status: 'Testing',
			contentId: 'PR_1',
			milestoneTitle: 'v2.4.0'
		}
	];

	expect(planReleaseSync('v2.3.2', items, [CURRENT_MILESTONE, FUTURE_MILESTONE])).toStrictEqual([]);
});

test('syncRelease paginates across multiple ProjectV2 item pages and executes planned actions', async () => {
	const requests: { url: string; method: string; body: unknown }[] = [];
	let pageCall = 0;

	const mockFetch: typeof fetch = async (input, init) => {
		const url = String(input);
		const method = init?.method ?? 'GET';
		const body = init?.body ? JSON.parse(String(init.body)) : null;
		requests.push({ url, method, body });

		if (url.endsWith('/graphql')) {
			const query = (body as { query: string }).query;
			if (query.includes('FetchProjectItems')) {
				pageCall += 1;
				if (pageCall === 1) {
					return new Response(
						JSON.stringify({
							data: {
								node: {
									items: {
										pageInfo: { hasNextPage: true, endCursor: 'cursor-1' },
										nodes: [
											{
												id: 'PVTI_page1',
												isArchived: false,
												fieldValueByName: { name: 'Testing' },
												content: { id: 'PR_page1', milestone: { title: 'v2.4.0' } }
											}
										]
									}
								}
							}
						}),
						{ status: 200 }
					);
				}
				return new Response(
					JSON.stringify({
						data: {
							node: {
								items: {
									pageInfo: { hasNextPage: false, endCursor: null },
									nodes: [
										{
											id: 'PVTI_page2',
											isArchived: false,
											fieldValueByName: { name: 'Testing' },
											content: { id: 'PR_page2', milestone: { title: 'v2.4.0' } }
										},
										{
											id: 'PVTI_future',
											isArchived: false,
											fieldValueByName: { name: 'Backlog' },
											content: { id: 'I_future', milestone: { title: 'v2.5.0' } }
										}
									]
								}
							}
						}
					}),
					{ status: 200 }
				);
			}
			if (query.includes('FetchOpenMilestones')) {
				return new Response(
					JSON.stringify({
						data: {
							repository: {
								milestones: {
									nodes: [CURRENT_MILESTONE, FUTURE_MILESTONE]
								}
							}
						}
					}),
					{ status: 200 }
				);
			}
			return new Response(
				JSON.stringify({
					data: { updateProjectV2ItemFieldValue: { projectV2Item: { id: 'ok' } } }
				}),
				{ status: 200 }
			);
		}

		// REST milestone close
		return new Response(JSON.stringify({ number: 3, state: 'closed' }), { status: 200 });
	};

	const client = createGitHubClient({
		token: 'test-token',
		owner: 'Dictionarry-Hub',
		repo: 'profilarr',
		fetchFn: mockFetch
	});

	const actions = await syncRelease(client, 'v2.4.0', { dryRun: false });

	expect(pageCall).toStrictEqual(2);
	expect(actions).toStrictEqual([
		{ type: 'set_status', status: 'Released', itemId: 'PVTI_page1', contentId: 'PR_page1' },
		{ type: 'set_status', status: 'Released', itemId: 'PVTI_page2', contentId: 'PR_page2' },
		{ type: 'close_milestone', milestoneNumber: 3, milestoneTitle: 'v2.4.0' }
	]);

	const patchCalls = requests.filter((req) => req.method === 'PATCH');
	expect(patchCalls.length).toStrictEqual(1);
	expect(patchCalls[0].url).toContain('/repos/Dictionarry-Hub/profilarr/milestones/3');
	expect(patchCalls[0].body).toStrictEqual({ state: 'closed' });
});

// ---------------------------------------------------------------------------
// CLI --dry-run smoke test
// ---------------------------------------------------------------------------

test('CLI --dry-run plans actions from a synthetic webhook JSON fixture under Node permission sandbox', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'roadmap-sync-'));
	const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
	try {
		const fixturePath = join(directory, 'event.json');
		await writeFile(
			fixturePath,
			JSON.stringify({
				action: 'opened',
				pull_request: {
					node_id: 'PR_kwDOExampleDryRun',
					number: 1234,
					state: 'open',
					draft: false,
					merged: false,
					base: { ref: 'develop' },
					user: { login: 'contributor' },
					labels: [],
					milestone: null
				}
			})
		);

		const result = await runCommand(
			process.execPath,
			[
				'--permission',
				`--allow-fs-read=${fixturePath}`,
				'scripts/roadmap-sync.ts',
				'--dry-run',
				'--event-name',
				'pull_request_target',
				'--event-path',
				fixturePath
			],
			{ env: {} }
		);

		expect(result.code, decode(result.stderr)).toStrictEqual(0);
		const stdout = decode(result.stdout);
		expect(stdout).toContain('[dry-run]');
		expect(stdout).toContain('add_label');
		expect(stdout).toContain('Needs Triage');
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});
