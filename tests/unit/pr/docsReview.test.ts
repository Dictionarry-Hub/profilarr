import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { expect, test } from 'vitest';
import { runCommand } from '#utils/command.ts';
// eslint-disable-next-line profilarr/import-paths -- the review renderer lives in .github/, outside every alias
import {
	type Env,
	type Finding,
	MARKER,
	renderComment
} from '../../../.github/docs-review/render.ts';

const baseEnv: Env = {
	docsRepo: 'Dictionarry-Hub/profilarr.com',
	websiteSha: 'site123',
	websiteLabel: 'Dictionarry-Hub/profilarr.com develop',
	runUrl: 'https://run'
};

const finding = (overrides: Partial<Finding> = {}): Finding => ({
	file: 'src/routes/(docs)/installation/backups/+page.svx',
	line: 67,
	title: 'Upload limit outdated',
	problem: 'Still says 1 GB instead of 2 GB.',
	...overrides
});

test('clean statuses render one short status line with re-run footer', () => {
	const notAffected = renderComment({ status: 'not_affected', findings: [] }, baseEnv);
	expect(notAffected.split('\n')[0]).toStrictEqual(MARKER);
	expect(notAffected).toContain(
		'**Docs Review:** No user-facing docs affected (`Dictionarry-Hub/profilarr.com develop`).'
	);
	expect(notAffected.split('\n').at(-1)).toStrictEqual(
		'<sub>Re-run with <code>@potty review</code></sub>'
	);

	const upToDate = renderComment(
		{ status: 'up_to_date', findings: [] },
		{ ...baseEnv, websiteLabel: 'Dictionarry-Hub/profilarr.com PR #12' }
	);
	expect(upToDate).toContain(
		'**Docs Review:** User-facing docs are up to date (`Dictionarry-Hub/profilarr.com PR #12`).'
	);
});

test('missing, could_not_check, and unknown results link to the workflow run', () => {
	for (const result of [
		undefined,
		{ status: 'could_not_check', findings: [] },
		{ status: 'unexpected', findings: [] }
	]) {
		const comment = renderComment(result, baseEnv);
		expect(comment).toContain('[View workflow run](https://run)');
	}
});

test('needs_update encodes SvelteKit route parentheses and caps findings at five', () => {
	const findings = Array.from({ length: 7 }, (_, i) => finding({ title: `Mismatch ${i}` }));
	const comment = renderComment({ status: 'needs_update', findings }, baseEnv);

	expect(comment).toContain(
		'[src/routes/(docs)/installation/backups/+page.svx:67](https://github.com/Dictionarry-Hub/profilarr.com/blob/site123/src/routes/%28docs%29/installation/backups/%2Bpage.svx#L67)'
	);
	expect(comment.match(/^- \*\*Mismatch/gm)?.length).toStrictEqual(5);
});

test('model text cannot inject HTML, markdown links, newlines, or mentions', () => {
	const comment = renderComment(
		{
			status: 'needs_update',
			findings: [
				finding({
					problem: 'Ping @someone <b>now</b> [click](https://evil.example)\nsecond line'
				})
			]
		},
		baseEnv
	);

	expect(comment).toContain('Ping @\u200bsomeone &lt;b&gt;now&lt;/b&gt; click second line');
	expect(comment).not.toContain('https://evil.example');
});

test('malformed file paths cannot break out of backticks or inject mentions', async () => {
	const websiteDir = await mkdtemp(join(tmpdir(), 'potty-malformed-'));
	try {
		const comment = renderComment(
			{
				status: 'needs_update',
				findings: [
					finding({ file: 'src/`@someone`<b>bad</b>.svx', line: 3 }),
					finding({ file: 'src/a.svx\n@injected', line: 4 })
				]
			},
			{ ...baseEnv, websiteDir }
		);

		expect(comment).toContain("(`src/'@\u200bsomeone'&lt;b&gt;bad&lt;/b&gt;.svx:3`)");
		expect(comment).toContain('(docs):');
		expect(comment).not.toContain('@injected');
	} finally {
		await rm(websiteDir, { recursive: true, force: true });
	}
});

test('non-existent website files render as plain code instead of broken links', async () => {
	const websiteDir = await mkdtemp(join(tmpdir(), 'potty-website-'));
	try {
		await mkdir(join(websiteDir, 'src/routes/(docs)/deploy'), { recursive: true });
		await writeFile(join(websiteDir, 'src/routes/(docs)/deploy/+page.svx'), '# Deploy\n');

		const comment = renderComment(
			{
				status: 'needs_update',
				findings: [
					finding({ file: 'website/src/routes/(docs)/deploy/+page.svx', line: 1 }),
					finding({ file: 'src/routes/(docs)/missing/+page.svx', line: 5 })
				]
			},
			{ ...baseEnv, websiteDir }
		);

		expect(comment).toContain(
			'https://github.com/Dictionarry-Hub/profilarr.com/blob/site123/src/routes/%28docs%29/deploy/%2Bpage.svx#L1'
		);
		expect(comment).toContain('(`src/routes/(docs)/missing/+page.svx:5`)');
		expect(comment).not.toContain('missing/%2Bpage.svx');
	} finally {
		await rm(websiteDir, { recursive: true, force: true });
	}
});

test('CLI runs under Node permission sandbox and handles missing or unreadable files', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'potty-docs-review-'));
	const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
	try {
		const resultPath = join(directory, 'result.json');
		const websiteDir = join(directory, 'website');
		await mkdir(join(websiteDir, 'src'), { recursive: true });
		await writeFile(join(websiteDir, 'src/a.svx'), '# Guide\n');
		await writeFile(
			resultPath,
			JSON.stringify({
				status: 'needs_update',
				findings: [finding({ file: 'src/a.svx', line: 1 })]
			})
		);

		const run = (args: string[], allowedRead = [resultPath, websiteDir]) =>
			runCommand(
				process.execPath,
				[
					'--permission',
					...allowedRead.map((p) => `--allow-fs-read=${p}`),
					'.github/docs-review/render.ts',
					...args
				],
				{
					env: {
						DOCS_REPO: baseEnv.docsRepo,
						WEBSITE_SHA: baseEnv.websiteSha,
						WEBSITE_LABEL: baseEnv.websiteLabel,
						RUN_URL: baseEnv.runUrl
					}
				}
			);

		const output = await run([resultPath, websiteDir]);
		expect(output.code, decode(output.stderr)).toStrictEqual(0);
		const comment = decode(output.stdout);
		expect(comment).toContain(
			'https://github.com/Dictionarry-Hub/profilarr.com/blob/site123/src/a.svx#L1'
		);

		const usage = await run([]);
		expect(usage.code).toStrictEqual(1);
		expect(decode(usage.stderr)).toContain('Usage: render.ts <result-json> [website-dir]');

		const deniedResult = await run([resultPath, websiteDir], [join(directory, 'missing')]);
		const denied = decode(deniedResult.stdout);
		expect(denied).toContain('Could not check');
		expect(denied).toContain('[View workflow run](https://run)');
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});
