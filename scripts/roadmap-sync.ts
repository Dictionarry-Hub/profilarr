/**
 * Automates GitHub Project #3 (Profilarr Roadmap) card transitions and release
 * milestone rollovers. Runs directly on Node 24 with zero third-party packages.
 */

import { readFile } from 'node:fs/promises';
import process from 'node:process';

export const PROJECT_ID = 'PVT_kwDOCjbMFM4BZB2H';
export const STATUS_FIELD_ID = 'PVTSSF_lADOCjbMFM4BZB2HzhUDceY';
export const TRIAGE_LABEL = '🔍 needs triage';
export const IGNORED_ISSUES: ReadonlySet<number> = new Set([936]);

export type StatusName = 'Needs Triage' | 'Backlog' | 'In Progress' | 'Testing' | 'Released';

export const STATUS_OPTIONS: Readonly<Record<StatusName, string>> = {
	'Needs Triage': 'cc1fe7a4',
	Backlog: 'e8b8e523',
	'In Progress': '28312267',
	Testing: 'aaa7a442',
	Released: '27cb2bd9'
};

const SEMVER_MILESTONE_PATTERN = /^v(\d+)\.(\d+)\.(\d+)$/;
const IGNORED_AUTHORS: ReadonlySet<string> = new Set(['dependabot', 'dependabot[bot]']);
const GITHUB_API_BASE = 'https://api.github.com';
const MAX_BOARD_PAGES = 50;

export interface MilestoneRef {
	number: number;
	title: string;
}

export interface ProjectItemState {
	itemId: string;
	status: StatusName | null;
	isArchived: boolean;
}

export interface IssueSnapshot {
	kind: 'issue';
	nodeId: string;
	number: number;
	state: 'OPEN' | 'CLOSED';
	author: string | null;
	labels: string[];
	issueType: string | null;
	milestone: MilestoneRef | null;
	projectItem: ProjectItemState | null;
}

export interface PullRequestSnapshot {
	kind: 'pull_request';
	nodeId: string;
	number: number;
	state: 'OPEN' | 'CLOSED' | 'MERGED';
	merged: boolean;
	isDraft: boolean;
	baseRefName: string;
	author: string | null;
	labels: string[];
	milestone: MilestoneRef | null;
	projectItem: ProjectItemState | null;
}

export type ItemSnapshot = IssueSnapshot | PullRequestSnapshot;

export interface ProjectBoardItem {
	itemId: string;
	isArchived: boolean;
	status: StatusName | null;
	contentId: string | null;
	milestoneTitle: string | null;
}

export type PlannedAction =
	| { type: 'add_label'; number: number; label: string }
	| { type: 'remove_label'; number: number; label: string }
	| { type: 'set_milestone'; number: number; milestoneNumber: number; milestoneTitle: string }
	| { type: 'add_to_project'; contentId: string }
	| { type: 'unarchive_project_item'; itemId: string }
	| { type: 'set_status'; status: StatusName; itemId?: string; contentId: string }
	| { type: 'delete_project_item'; itemId: string }
	| { type: 'close_milestone'; milestoneNumber: number; milestoneTitle: string };

export type SyncTarget =
	| {
			kind: 'item';
			contentId: string;
			number: number;
			action: string;
			itemType: 'issue' | 'pull_request';
	  }
	| { kind: 'release'; tag: string }
	| { kind: 'skip'; reason: string };

export interface GitHubClient {
	fetchItemAndMilestones(contentId: string): Promise<{
		item: ItemSnapshot | null;
		openMilestones: MilestoneRef[];
	}>;
	hasPublishedRelease(tag: string): Promise<boolean>;
	fetchProjectBoardItems(): Promise<ProjectBoardItem[]>;
	fetchOpenMilestones(): Promise<MilestoneRef[]>;
	executeActions(actions: readonly PlannedAction[]): Promise<void>;
}

interface ParsedSemver {
	major: number;
	minor: number;
	patch: number;
}

function parseSemverMilestone(title: string): ParsedSemver | null {
	const match = SEMVER_MILESTONE_PATTERN.exec(title);
	if (!match) return null;
	return {
		major: Number(match[1]),
		minor: Number(match[2]),
		patch: Number(match[3])
	};
}

function compareSemver(a: ParsedSemver, b: ParsedSemver): number {
	if (a.major !== b.major) return a.major - b.major;
	if (a.minor !== b.minor) return a.minor - b.minor;
	return a.patch - b.patch;
}

export function isStatusName(value: unknown): value is StatusName {
	return typeof value === 'string' && Object.prototype.hasOwnProperty.call(STATUS_OPTIONS, value);
}

export function isIgnoredAuthor(login: string | null | undefined): boolean {
	if (!login) return false;
	return IGNORED_AUTHORS.has(login.toLowerCase());
}

export function findCurrentMilestone(milestones: readonly MilestoneRef[]): MilestoneRef | null {
	let best: { milestone: MilestoneRef; version: ParsedSemver } | null = null;
	for (const milestone of milestones) {
		const version = parseSemverMilestone(milestone.title);
		if (!version) continue;
		if (!best || compareSemver(version, best.version) < 0) {
			best = { milestone, version };
		}
	}
	return best ? best.milestone : null;
}

function ensureProjectStatus(
	contentId: string,
	projectItem: ProjectItemState | null,
	targetStatus: StatusName,
	actions: PlannedAction[]
): void {
	if (!projectItem) {
		actions.push({ type: 'add_to_project', contentId });
		actions.push({ type: 'set_status', status: targetStatus, contentId });
		return;
	}
	if (projectItem.isArchived) {
		actions.push({ type: 'unarchive_project_item', itemId: projectItem.itemId });
	}
	if (projectItem.status !== targetStatus) {
		actions.push({
			type: 'set_status',
			status: targetStatus,
			itemId: projectItem.itemId,
			contentId
		});
	}
}

export function planItemSync(
	item: ItemSnapshot,
	currentMilestone: MilestoneRef | null,
	eventAction?: string,
	options?: { milestoneReleased?: boolean }
): PlannedAction[] {
	if (isIgnoredAuthor(item.author)) return [];
	if (item.kind === 'issue' && IGNORED_ISSUES.has(item.number)) return [];

	const actions: PlannedAction[] = [];

	if (item.kind === 'issue') {
		if (item.state === 'CLOSED') {
			if (item.projectItem) {
				actions.push({ type: 'delete_project_item', itemId: item.projectItem.itemId });
			}
			return actions;
		}

		const hasTriageLabel = item.labels.includes(TRIAGE_LABEL);
		const hasCurrentMilestone =
			currentMilestone !== null && item.milestone?.title === currentMilestone.title;

		let targetStatus: StatusName;
		if (hasCurrentMilestone) {
			if (hasTriageLabel) {
				actions.push({ type: 'remove_label', number: item.number, label: TRIAGE_LABEL });
			}
			targetStatus = 'In Progress';
		} else if (hasTriageLabel || item.issueType === null) {
			targetStatus = 'Needs Triage';
		} else {
			targetStatus = 'Backlog';
		}

		ensureProjectStatus(item.nodeId, item.projectItem, targetStatus, actions);
		return actions;
	}

	const isMerged = item.merged || item.state === 'MERGED';
	if (isMerged) {
		if (item.projectItem?.status === 'Released') {
			return [];
		}
		if (item.baseRefName !== 'develop') {
			if (item.projectItem) {
				actions.push({ type: 'delete_project_item', itemId: item.projectItem.itemId });
			}
			return actions;
		}

		if (item.milestone === null && currentMilestone !== null) {
			actions.push({
				type: 'set_milestone',
				number: item.number,
				milestoneNumber: currentMilestone.number,
				milestoneTitle: currentMilestone.title
			});
		}
		if (item.labels.includes(TRIAGE_LABEL)) {
			actions.push({ type: 'remove_label', number: item.number, label: TRIAGE_LABEL });
		}
		const targetStatus: StatusName =
			item.milestone !== null && options?.milestoneReleased ? 'Released' : 'Testing';
		ensureProjectStatus(item.nodeId, item.projectItem, targetStatus, actions);
		return actions;
	}

	if (item.state === 'CLOSED') {
		if (item.projectItem) {
			actions.push({ type: 'delete_project_item', itemId: item.projectItem.itemId });
		}
		return actions;
	}

	if (item.isDraft) {
		if (item.projectItem) {
			actions.push({ type: 'delete_project_item', itemId: item.projectItem.itemId });
		}
		return actions;
	}

	const hasTriageLabel = item.labels.includes(TRIAGE_LABEL);
	const hasCurrentMilestone =
		currentMilestone !== null && item.milestone?.title === currentMilestone.title;

	let targetStatus: StatusName;
	if (hasCurrentMilestone) {
		if (hasTriageLabel) {
			actions.push({ type: 'remove_label', number: item.number, label: TRIAGE_LABEL });
		}
		targetStatus = 'In Progress';
	} else {
		const shouldApplyTriage =
			!hasTriageLabel &&
			(eventAction === 'opened' ||
				eventAction === 'ready_for_review' ||
				(eventAction === 'reopened' && item.milestone === null));
		if (shouldApplyTriage) {
			actions.push({ type: 'add_label', number: item.number, label: TRIAGE_LABEL });
		}
		const effectiveHasTriage = hasTriageLabel || shouldApplyTriage;
		targetStatus = effectiveHasTriage ? 'Needs Triage' : 'Backlog';
	}

	ensureProjectStatus(item.nodeId, item.projectItem, targetStatus, actions);
	return actions;
}

export function planReleaseSync(
	tag: string,
	boardItems: readonly ProjectBoardItem[],
	openMilestones: readonly MilestoneRef[]
): PlannedAction[] {
	const actions: PlannedAction[] = [];

	for (const item of boardItems) {
		if (item.isArchived) continue;
		if (item.status !== 'Testing') continue;
		if (item.milestoneTitle !== tag) continue;
		if (!item.contentId) continue;

		actions.push({
			type: 'set_status',
			status: 'Released',
			itemId: item.itemId,
			contentId: item.contentId
		});
	}

	const matchingMilestone = openMilestones.find((milestone) => milestone.title === tag);
	if (matchingMilestone) {
		actions.push({
			type: 'close_milestone',
			milestoneNumber: matchingMilestone.number,
			milestoneTitle: matchingMilestone.title
		});
	}

	return actions;
}

function asRecord(value: unknown): Record<string, unknown> | null {
	if (typeof value !== 'object' || value === null) return null;
	return value as Record<string, unknown>;
}

function asString(value: unknown): string | null {
	return typeof value === 'string' ? value : null;
}

function asNumber(value: unknown): number | null {
	return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function parseWebhookEvent(eventName: string, payload: unknown): SyncTarget {
	const root = asRecord(payload);
	if (!root) {
		return { kind: 'skip', reason: 'invalid webhook payload' };
	}

	const action = asString(root.action) ?? '';

	if (eventName === 'issues') {
		const issue = asRecord(root.issue);
		const nodeId = asString(issue?.node_id);
		const number = asNumber(issue?.number);
		const author = asString(asRecord(issue?.user)?.login);
		if (!nodeId || number === null) {
			return { kind: 'skip', reason: 'missing issue metadata in webhook payload' };
		}
		if (isIgnoredAuthor(author)) {
			return { kind: 'skip', reason: `ignored author ${author}` };
		}
		if (IGNORED_ISSUES.has(number)) {
			return { kind: 'skip', reason: `ignored issue #${number}` };
		}
		return { kind: 'item', contentId: nodeId, number, action, itemType: 'issue' };
	}

	if (eventName === 'pull_request_target' || eventName === 'pull_request') {
		const pr = asRecord(root.pull_request);
		const nodeId = asString(pr?.node_id);
		const number = asNumber(pr?.number);
		const author = asString(asRecord(pr?.user)?.login);
		if (!nodeId || number === null) {
			return { kind: 'skip', reason: 'missing pull request metadata in webhook payload' };
		}
		if (isIgnoredAuthor(author)) {
			return { kind: 'skip', reason: `ignored author ${author}` };
		}
		return { kind: 'item', contentId: nodeId, number, action, itemType: 'pull_request' };
	}

	if (eventName === 'release') {
		const release = asRecord(root.release);
		const tag = asString(release?.tag_name);
		if (!tag) {
			return { kind: 'skip', reason: 'missing release tag_name in webhook payload' };
		}
		if (release?.draft === true || release?.prerelease === true) {
			return { kind: 'skip', reason: `ignored draft or prerelease ${tag}` };
		}
		return { kind: 'release', tag };
	}

	return { kind: 'skip', reason: `unsupported event ${eventName}` };
}

function parseWebhookLabels(raw: unknown): string[] {
	if (!Array.isArray(raw)) return [];
	const names: string[] = [];
	for (const entry of raw) {
		const name = asString(asRecord(entry)?.name);
		if (name) names.push(name);
	}
	return names;
}

function parseWebhookMilestone(raw: unknown): MilestoneRef | null {
	const milestone = asRecord(raw);
	const number = asNumber(milestone?.number);
	const title = asString(milestone?.title);
	if (number === null || !title) return null;
	return { number, title };
}

/**
 * Builds a best-effort ItemSnapshot from a webhook payload for offline
 * `--dry-run` testing when no GitHub token is configured.
 */
export function snapshotFromWebhookPayload(
	eventName: string,
	payload: unknown
): ItemSnapshot | null {
	const root = asRecord(payload);
	if (!root) return null;

	if (eventName === 'issues') {
		const issue = asRecord(root.issue);
		const nodeId = asString(issue?.node_id);
		const number = asNumber(issue?.number);
		if (!nodeId || number === null) return null;
		const rawState = (asString(issue?.state) ?? 'open').toUpperCase();
		const issueType = asString(asRecord(issue?.type)?.name);
		return {
			kind: 'issue',
			nodeId,
			number,
			state: rawState === 'CLOSED' ? 'CLOSED' : 'OPEN',
			author: asString(asRecord(issue?.user)?.login),
			labels: parseWebhookLabels(issue?.labels),
			issueType,
			milestone: parseWebhookMilestone(issue?.milestone),
			projectItem: null
		};
	}

	if (eventName === 'pull_request_target' || eventName === 'pull_request') {
		const pr = asRecord(root.pull_request);
		const nodeId = asString(pr?.node_id);
		const number = asNumber(pr?.number);
		if (!nodeId || number === null) return null;
		const merged = pr?.merged === true;
		const rawState = (asString(pr?.state) ?? 'open').toUpperCase();
		const state: PullRequestSnapshot['state'] = merged
			? 'MERGED'
			: rawState === 'CLOSED'
				? 'CLOSED'
				: 'OPEN';
		return {
			kind: 'pull_request',
			nodeId,
			number,
			state,
			merged,
			isDraft: pr?.draft === true,
			baseRefName: asString(asRecord(pr?.base)?.ref) ?? '',
			author: asString(asRecord(pr?.user)?.login),
			labels: parseWebhookLabels(pr?.labels),
			milestone: parseWebhookMilestone(pr?.milestone),
			projectItem: null
		};
	}

	return null;
}

const FETCH_ITEM_AND_MILESTONES_QUERY = `
query FetchItemAndMilestones($contentId: ID!, $owner: String!, $repo: String!) {
  node(id: $contentId) {
    __typename
    ... on Issue {
      id
      number
      state
      author { login }
      labels(first: 50) { nodes { name } }
      issueType { name }
      milestone { number title }
      projectItems(first: 20) {
        nodes {
          id
          isArchived
          project { id }
          fieldValueByName(name: "Status") {
            ... on ProjectV2ItemFieldSingleSelectValue { name }
          }
        }
      }
    }
    ... on PullRequest {
      id
      number
      state
      merged
      isDraft
      baseRefName
      author { login }
      labels(first: 50) { nodes { name } }
      milestone { number title }
      projectItems(first: 20) {
        nodes {
          id
          isArchived
          project { id }
          fieldValueByName(name: "Status") {
            ... on ProjectV2ItemFieldSingleSelectValue { name }
          }
        }
      }
    }
  }
  repository(owner: $owner, name: $repo) {
    milestones(states: [OPEN], first: 50) {
      nodes { number title }
    }
  }
}
`;

const FETCH_PROJECT_ITEMS_QUERY = `
query FetchProjectItems($projectId: ID!, $cursor: String) {
  node(id: $projectId) {
    ... on ProjectV2 {
      items(first: 100, after: $cursor) {
        pageInfo {
          hasNextPage
          endCursor
        }
        nodes {
          id
          isArchived
          fieldValueByName(name: "Status") {
            ... on ProjectV2ItemFieldSingleSelectValue { name }
          }
          content {
            __typename
            ... on Issue {
              id
              milestone { title }
            }
            ... on PullRequest {
              id
              milestone { title }
            }
          }
        }
      }
    }
  }
}
`;

const FETCH_OPEN_MILESTONES_QUERY = `
query FetchOpenMilestones($owner: String!, $repo: String!) {
  repository(owner: $owner, name: $repo) {
    milestones(states: [OPEN], first: 50) {
      nodes { number title }
    }
  }
}
`;

const FETCH_RELEASE_BY_TAG_QUERY = `
query FetchReleaseByTag($owner: String!, $repo: String!, $tag: String!) {
  repository(owner: $owner, name: $repo) {
    release(tagName: $tag) {
      isDraft
      isPrerelease
    }
  }
}
`;

const ADD_PROJECT_ITEM_MUTATION = `
mutation AddProjectItem($projectId: ID!, $contentId: ID!) {
  addProjectV2ItemById(input: { projectId: $projectId, contentId: $contentId }) {
    item { id }
  }
}
`;

const UNARCHIVE_PROJECT_ITEM_MUTATION = `
mutation UnarchiveProjectItem($projectId: ID!, $itemId: ID!) {
  unarchiveProjectV2Item(input: { projectId: $projectId, itemId: $itemId }) {
    item { id }
  }
}
`;

const UPDATE_ITEM_STATUS_MUTATION = `
mutation UpdateItemStatus($projectId: ID!, $itemId: ID!, $fieldId: ID!, $optionId: String!) {
  updateProjectV2ItemFieldValue(
    input: {
      projectId: $projectId
      itemId: $itemId
      fieldId: $fieldId
      value: { singleSelectOptionId: $optionId }
    }
  ) {
    projectV2Item { id }
  }
}
`;

const DELETE_PROJECT_ITEM_MUTATION = `
mutation DeleteProjectItem($projectId: ID!, $itemId: ID!) {
  deleteProjectV2Item(input: { projectId: $projectId, itemId: $itemId }) {
    deletedItemId
  }
}
`;

interface GraphQLProjectItemNode {
	id: string;
	isArchived: boolean;
	project: { id: string } | null;
	fieldValueByName: { name?: string | null } | null;
}

interface GraphQLContentNode {
	__typename: string;
	id: string;
	number: number;
	state: string;
	merged?: boolean;
	isDraft?: boolean;
	baseRefName?: string;
	author: { login: string } | null;
	labels: { nodes: ({ name: string } | null)[] };
	issueType?: { name: string } | null;
	milestone: { number: number; title: string } | null;
	projectItems: { nodes: (GraphQLProjectItemNode | null)[] };
}

interface GraphQLBoardItemNode {
	id: string;
	isArchived: boolean;
	fieldValueByName: { name?: string | null } | null;
	content: {
		id?: string;
		milestone?: { title: string } | null;
	} | null;
}

interface GraphQLResponse<T> {
	data?: T;
	errors?: { message: string }[];
}

function extractProjectItem(
	nodes: (GraphQLProjectItemNode | null)[] | undefined
): ProjectItemState | null {
	if (!nodes) return null;
	for (const node of nodes) {
		if (!node || node.project?.id !== PROJECT_ID) continue;
		const statusName = node.fieldValueByName?.name ?? null;
		return {
			itemId: node.id,
			status: isStatusName(statusName) ? statusName : null,
			isArchived: node.isArchived
		};
	}
	return null;
}

function parseGraphQLItem(node: GraphQLContentNode | null): ItemSnapshot | null {
	if (!node) return null;
	const labels = node.labels.nodes
		.filter((label): label is { name: string } => label !== null)
		.map((label) => label.name);
	const projectItem = extractProjectItem(node.projectItems.nodes);

	if (node.__typename === 'Issue') {
		return {
			kind: 'issue',
			nodeId: node.id,
			number: node.number,
			state: node.state === 'CLOSED' ? 'CLOSED' : 'OPEN',
			author: node.author?.login ?? null,
			labels,
			issueType: node.issueType?.name ?? null,
			milestone: node.milestone,
			projectItem
		};
	}

	if (node.__typename === 'PullRequest') {
		const merged = node.merged === true || node.state === 'MERGED';
		const state: PullRequestSnapshot['state'] = merged
			? 'MERGED'
			: node.state === 'CLOSED'
				? 'CLOSED'
				: 'OPEN';
		return {
			kind: 'pull_request',
			nodeId: node.id,
			number: node.number,
			state,
			merged,
			isDraft: node.isDraft === true,
			baseRefName: node.baseRefName ?? '',
			author: node.author?.login ?? null,
			labels,
			milestone: node.milestone,
			projectItem
		};
	}

	return null;
}

export function createGitHubClient(options: {
	token: string;
	owner: string;
	repo: string;
	fetchFn?: typeof fetch;
}): GitHubClient {
	const { token, owner, repo } = options;
	const fetchFn = options.fetchFn ?? globalThis.fetch;

	const baseHeaders = {
		Accept: 'application/vnd.github+json',
		Authorization: `Bearer ${token}`,
		'X-GitHub-Api-Version': '2022-11-28',
		'User-Agent': 'profilarr-roadmap-sync'
	};

	async function graphql<T>(query: string, variables: Record<string, unknown>): Promise<T> {
		const response = await fetchFn(`${GITHUB_API_BASE}/graphql`, {
			method: 'POST',
			headers: { ...baseHeaders, 'Content-Type': 'application/json' },
			body: JSON.stringify({ query, variables })
		});

		if (!response.ok) {
			const text = await response.text();
			throw new Error(`GitHub GraphQL HTTP ${response.status}: ${text}`);
		}

		const payload = (await response.json()) as GraphQLResponse<T>;
		if (payload.errors && payload.errors.length > 0) {
			const summary = payload.errors.map((err) => err.message).join('; ');
			throw new Error(`GitHub GraphQL error: ${summary}`);
		}
		if (!payload.data) {
			throw new Error('GitHub GraphQL response missing data');
		}
		return payload.data;
	}

	async function rest(
		method: 'POST' | 'PATCH' | 'DELETE',
		path: string,
		body?: unknown,
		allowNotFound = false
	): Promise<void> {
		const response = await fetchFn(`${GITHUB_API_BASE}${path}`, {
			method,
			headers:
				body === undefined ? baseHeaders : { ...baseHeaders, 'Content-Type': 'application/json' },
			body: body === undefined ? undefined : JSON.stringify(body)
		});

		if (allowNotFound && response.status === 404) {
			return;
		}
		if (!response.ok) {
			const text = await response.text();
			throw new Error(`GitHub REST ${method} ${path} HTTP ${response.status}: ${text}`);
		}
	}

	const repoPrefix = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;

	return {
		async fetchItemAndMilestones(contentId: string) {
			const data = await graphql<{
				node: GraphQLContentNode | null;
				repository: { milestones: { nodes: (MilestoneRef | null)[] } } | null;
			}>(FETCH_ITEM_AND_MILESTONES_QUERY, { contentId, owner, repo });

			const openMilestones = (data.repository?.milestones.nodes ?? []).filter(
				(milestone): milestone is MilestoneRef => milestone !== null
			);

			return {
				item: parseGraphQLItem(data.node),
				openMilestones
			};
		},

		async hasPublishedRelease(tag: string) {
			const data = await graphql<{
				repository: {
					release: { isDraft: boolean; isPrerelease: boolean } | null;
				} | null;
			}>(FETCH_RELEASE_BY_TAG_QUERY, { owner, repo, tag });

			const release = data.repository?.release;
			return release !== null && release !== undefined && !release.isDraft && !release.isPrerelease;
		},

		async fetchProjectBoardItems() {
			const items: ProjectBoardItem[] = [];
			let cursor: string | null = null;

			for (let page = 0; page < MAX_BOARD_PAGES; page += 1) {
				const data = await graphql<{
					node: {
						items?: {
							pageInfo: { hasNextPage: boolean; endCursor: string | null };
							nodes: (GraphQLBoardItemNode | null)[];
						};
					} | null;
				}>(FETCH_PROJECT_ITEMS_QUERY, { projectId: PROJECT_ID, cursor });

				const connection = data.node?.items;
				if (!connection) {
					throw new Error('Unable to load Project #3 items; check token scopes and PROJECT_ID.');
				}

				for (const node of connection.nodes) {
					if (!node) continue;
					const statusName = node.fieldValueByName?.name ?? null;
					items.push({
						itemId: node.id,
						isArchived: node.isArchived,
						status: isStatusName(statusName) ? statusName : null,
						contentId: node.content?.id ?? null,
						milestoneTitle: node.content?.milestone?.title ?? null
					});
				}

				if (!connection.pageInfo.hasNextPage) {
					return items;
				}
				if (!connection.pageInfo.endCursor) {
					throw new Error('Unable to paginate Project #3 items: missing endCursor.');
				}
				cursor = connection.pageInfo.endCursor;
			}

			throw new Error(
				`Project #3 items exceeded maximum pagination limit of ${MAX_BOARD_PAGES} pages.`
			);
		},

		async fetchOpenMilestones() {
			const data = await graphql<{
				repository: { milestones: { nodes: (MilestoneRef | null)[] } } | null;
			}>(FETCH_OPEN_MILESTONES_QUERY, { owner, repo });

			return (data.repository?.milestones.nodes ?? []).filter(
				(milestone): milestone is MilestoneRef => milestone !== null
			);
		},

		async executeActions(actions: readonly PlannedAction[]) {
			const resolvedItemIds = new Map<string, string>();

			for (const action of actions) {
				switch (action.type) {
					case 'add_label':
						await rest('POST', `${repoPrefix}/issues/${action.number}/labels`, {
							labels: [action.label]
						});
						break;

					case 'remove_label':
						await rest(
							'DELETE',
							`${repoPrefix}/issues/${action.number}/labels/${encodeURIComponent(action.label)}`,
							undefined,
							true
						);
						break;

					case 'set_milestone':
						await rest('PATCH', `${repoPrefix}/issues/${action.number}`, {
							milestone: action.milestoneNumber
						});
						break;

					case 'add_to_project': {
						const added = await graphql<{
							addProjectV2ItemById: { item: { id: string } | null } | null;
						}>(ADD_PROJECT_ITEM_MUTATION, {
							projectId: PROJECT_ID,
							contentId: action.contentId
						});
						const itemId = added.addProjectV2ItemById?.item?.id;
						if (!itemId) {
							throw new Error(`Failed to add ${action.contentId} to Project #3`);
						}
						resolvedItemIds.set(action.contentId, itemId);
						break;
					}

					case 'unarchive_project_item':
						await graphql(UNARCHIVE_PROJECT_ITEM_MUTATION, {
							projectId: PROJECT_ID,
							itemId: action.itemId
						});
						break;

					case 'set_status': {
						const itemId = action.itemId ?? resolvedItemIds.get(action.contentId);
						if (!itemId) {
							throw new Error(
								`Missing project itemId for set_status(${action.status}) on ${action.contentId}`
							);
						}
						await graphql(UPDATE_ITEM_STATUS_MUTATION, {
							projectId: PROJECT_ID,
							itemId,
							fieldId: STATUS_FIELD_ID,
							optionId: STATUS_OPTIONS[action.status]
						});
						break;
					}

					case 'delete_project_item':
						await graphql(DELETE_PROJECT_ITEM_MUTATION, {
							projectId: PROJECT_ID,
							itemId: action.itemId
						});
						break;

					case 'close_milestone':
						await rest('PATCH', `${repoPrefix}/milestones/${action.milestoneNumber}`, {
							state: 'closed'
						});
						break;
				}
			}
		}
	};
}

export async function syncItem(
	client: GitHubClient,
	contentId: string,
	eventAction: string,
	options: { dryRun?: boolean } = {}
): Promise<PlannedAction[]> {
	const { item, openMilestones } = await client.fetchItemAndMilestones(contentId);
	if (!item) return [];

	const currentMilestone = findCurrentMilestone(openMilestones);
	const milestoneTitle =
		item.kind === 'pull_request' &&
		(item.merged || item.state === 'MERGED') &&
		item.baseRefName === 'develop' &&
		item.projectItem?.status !== 'Released'
			? (item.milestone?.title ?? null)
			: null;
	const milestoneReleased = milestoneTitle
		? await client.hasPublishedRelease(milestoneTitle)
		: false;

	const actions = planItemSync(item, currentMilestone, eventAction, { milestoneReleased });
	if (!options.dryRun && actions.length > 0) {
		await client.executeActions(actions);
	}
	return actions;
}

export async function syncRelease(
	client: GitHubClient,
	tag: string,
	options: { dryRun?: boolean } = {}
): Promise<PlannedAction[]> {
	const [boardItems, openMilestones] = await Promise.all([
		client.fetchProjectBoardItems(),
		client.fetchOpenMilestones()
	]);
	const actions = planReleaseSync(tag, boardItems, openMilestones);
	if (!options.dryRun && actions.length > 0) {
		await client.executeActions(actions);
	}
	return actions;
}

export function formatAction(action: PlannedAction): string {
	switch (action.type) {
		case 'add_label':
			return `add_label #${action.number} "${action.label}"`;
		case 'remove_label':
			return `remove_label #${action.number} "${action.label}"`;
		case 'set_milestone':
			return `set_milestone #${action.number} -> ${action.milestoneTitle} (#${action.milestoneNumber})`;
		case 'add_to_project':
			return `add_to_project ${action.contentId}`;
		case 'unarchive_project_item':
			return `unarchive_project_item ${action.itemId}`;
		case 'set_status':
			return `set_status ${action.itemId ?? action.contentId} -> ${action.status}`;
		case 'delete_project_item':
			return `delete_project_item ${action.itemId}`;
		case 'close_milestone':
			return `close_milestone ${action.milestoneTitle} (#${action.milestoneNumber})`;
	}
}

interface CliArgs {
	dryRun: boolean;
	releaseTag: string | null;
	eventName: string | null;
	eventPath: string | null;
	currentMilestone: string | null;
}

function parseCliArgs(argv: readonly string[]): CliArgs {
	const args: CliArgs = {
		dryRun: false,
		releaseTag: null,
		eventName: null,
		eventPath: null,
		currentMilestone: null
	};

	for (let i = 0; i < argv.length; i += 1) {
		const token = argv[i];
		if (token === '--dry-run') {
			args.dryRun = true;
		} else if (token === '--release-tag' && i + 1 < argv.length) {
			args.releaseTag = argv[++i];
		} else if (token === '--event-name' && i + 1 < argv.length) {
			args.eventName = argv[++i];
		} else if (token === '--event-path' && i + 1 < argv.length) {
			args.eventPath = argv[++i];
		} else if (token === '--current-milestone' && i + 1 < argv.length) {
			args.currentMilestone = argv[++i];
		} else {
			throw new Error(`Unknown or incomplete argument: ${token}`);
		}
	}

	return args;
}

function parseRepository(raw: string | undefined): { owner: string; repo: string } {
	const value = raw?.trim() || 'Dictionarry-Hub/profilarr';
	const parts = value.split('/');
	if (parts.length !== 2 || !parts[0] || !parts[1]) {
		throw new Error(`Invalid GITHUB_REPOSITORY value: ${value}`);
	}
	return { owner: parts[0], repo: parts[1] };
}

function logActions(actions: readonly PlannedAction[], dryRun: boolean): void {
	const prefix = dryRun ? '[dry-run] ' : '';
	if (actions.length === 0) {
		console.log(`${prefix}No roadmap updates needed.`);
		return;
	}
	for (const action of actions) {
		console.log(`${prefix}${formatAction(action)}`);
	}
}

async function runCli(): Promise<void> {
	const args = parseCliArgs(process.argv.slice(2));
	const token = process.env.GITHUB_TOKEN?.trim() ?? '';
	const eventName = args.eventName ?? process.env.GITHUB_EVENT_NAME ?? '';
	const eventPath = args.eventPath ?? process.env.GITHUB_EVENT_PATH ?? '';

	if (!args.dryRun && !token) {
		throw new Error('GITHUB_TOKEN is required unless --dry-run is enabled.');
	}

	if (args.releaseTag) {
		if (!token) {
			const actions = planReleaseSync(args.releaseTag, [], []);
			logActions(actions, true);
			return;
		}
		const { owner, repo } = parseRepository(process.env.GITHUB_REPOSITORY);
		const client = createGitHubClient({ token, owner, repo });
		const actions = await syncRelease(client, args.releaseTag, { dryRun: args.dryRun });
		logActions(actions, args.dryRun);
		return;
	}

	if (!eventName || !eventPath) {
		throw new Error(
			'Provide either --release-tag <tag> or event metadata via GITHUB_EVENT_NAME/GITHUB_EVENT_PATH (--event-name/--event-path).'
		);
	}

	const rawPayload = JSON.parse(await readFile(eventPath, 'utf8')) as unknown;
	const target = parseWebhookEvent(eventName, rawPayload);

	if (target.kind === 'skip') {
		console.log(`${args.dryRun ? '[dry-run] ' : ''}Skipped: ${target.reason}`);
		return;
	}

	if (!token) {
		if (target.kind === 'release') {
			const actions = planReleaseSync(target.tag, [], []);
			logActions(actions, true);
			return;
		}
		const snapshot = snapshotFromWebhookPayload(eventName, rawPayload);
		if (!snapshot) {
			console.log('[dry-run] Skipped: unable to build snapshot from webhook payload.');
			return;
		}
		const currentMilestone = args.currentMilestone
			? { number: 0, title: args.currentMilestone }
			: null;
		const actions = planItemSync(snapshot, currentMilestone, target.action);
		logActions(actions, true);
		return;
	}

	const { owner, repo } = parseRepository(process.env.GITHUB_REPOSITORY);
	const client = createGitHubClient({ token, owner, repo });

	const actions =
		target.kind === 'release'
			? await syncRelease(client, target.tag, { dryRun: args.dryRun })
			: await syncItem(client, target.contentId, target.action, { dryRun: args.dryRun });

	logActions(actions, args.dryRun);
}

if (import.meta.main) {
	try {
		await runCli();
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		console.error(`::error title=Roadmap sync::${message}`);
		process.exit(1);
	}
}
