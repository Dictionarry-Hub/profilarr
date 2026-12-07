/**
 * Renders Potty's user-facing docs review as one PR comment.
 *
 * Usage: render.ts <result-json> [website-dir]
 * Reads DOCS_REPO, WEBSITE_SHA, WEBSITE_LABEL and RUN_URL from the environment.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join, normalize } from 'node:path';
import process from 'node:process';

export interface Finding {
	file: string;
	line: number;
	title: string;
	problem: string;
}

export interface Result {
	status: string;
	findings: Finding[];
}

export interface Env {
	docsRepo: string;
	websiteSha: string;
	websiteLabel: string;
	runUrl: string;
	websiteDir?: string;
}

export const MARKER = '<!-- potty-docs-review -->';

const MAX_FINDINGS = 5;
const FOOTER = '<sub>Re-run with <code>@potty review</code></sub>';

function clean(text: string): string {
	return text
		.replace(/[\r\n]+/g, ' ')
		.replace(/[<>]/g, (c) => (c === '<' ? '&lt;' : '&gt;'))
		.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
		.replace(/`/g, "'")
		.replace(/@([a-zA-Z0-9])/g, '@\u200b$1')
		.trim();
}

function safeFilePath(raw: string): string | null {
	if (/[\r\n\0]/.test(raw)) return null;
	const cleaned = normalize(raw.replace(/^\/+/, '').replace(/^website\//, ''));
	if (!cleaned || cleaned === '.' || cleaned.startsWith('..') || cleaned.includes('://')) {
		return null;
	}
	return cleaned;
}

function encodePath(file: string): string {
	return file
		.split('/')
		.map((part) => encodeURIComponent(part).replace(/[()]/g, (c) => (c === '(' ? '%28' : '%29')))
		.join('/');
}

function formatLocation(finding: Finding, env: Env): string {
	const rel = safeFilePath(finding.file);
	if (!rel) return 'docs';
	const display = clean(rel);
	const exists = !env.websiteDir || existsSync(join(env.websiteDir, rel));
	if (exists && env.websiteSha && env.docsRepo) {
		const encoded = encodePath(rel);
		const url = `https://github.com/${env.docsRepo}/blob/${env.websiteSha}/${encoded}#L${finding.line}`;
		return `[${display}:${finding.line}](${url})`;
	}
	return `\`${display}:${finding.line}\``;
}

export function renderComment(result: Result | undefined, env: Env): string {
	const label = clean(env.websiteLabel || `${env.docsRepo} develop`);
	const lines: string[] = [MARKER, ''];

	if (!result || result.status === 'could_not_check') {
		lines.push(`**Docs Review:** Could not check \`${label}\`.`);
		if (env.runUrl) lines.push('', `[View workflow run](${env.runUrl})`);
		lines.push('', FOOTER);
		return lines.join('\n');
	}

	if (result.status === 'not_affected') {
		lines.push(`**Docs Review:** No user-facing docs affected (\`${label}\`).`, '', FOOTER);
		return lines.join('\n');
	}

	if (result.status === 'up_to_date') {
		lines.push(`**Docs Review:** User-facing docs are up to date (\`${label}\`).`, '', FOOTER);
		return lines.join('\n');
	}

	if (result.status !== 'needs_update') {
		lines.push(`**Docs Review:** Review returned an unexpected status for \`${label}\`.`);
		if (env.runUrl) lines.push('', `[View workflow run](${env.runUrl})`);
		lines.push('', FOOTER);
		return lines.join('\n');
	}

	lines.push(`**Docs Review:** User-facing docs need updates before merging (\`${label}\`).`, '');

	const findings = Array.isArray(result.findings) ? result.findings.slice(0, MAX_FINDINGS) : [];
	if (findings.length === 0) {
		const suffix = env.runUrl ? ` [View workflow run](${env.runUrl})` : '';
		lines.push(`- Docs mismatch reported without specific file findings.${suffix}`);
	} else {
		for (const f of findings) {
			lines.push(`- **${clean(f.title)}** (${formatLocation(f, env)}): ${clean(f.problem)}`);
		}
	}

	lines.push('', FOOTER);
	return lines.join('\n');
}

function readResult(path: string): Result | undefined {
	try {
		const raw = readFileSync(path, 'utf8').trim();
		if (!raw) return undefined;
		return JSON.parse(raw) as Result;
	} catch {
		return undefined;
	}
}

if (import.meta.main) {
	const [resultPath, websiteDir] = process.argv.slice(2);
	if (!resultPath) {
		console.error('Usage: render.ts <result-json> [website-dir]');
		process.exit(1);
	}
	const docsRepo = process.env.DOCS_REPO ?? '';
	console.log(
		renderComment(readResult(resultPath), {
			docsRepo,
			websiteSha: process.env.WEBSITE_SHA ?? '',
			websiteLabel: process.env.WEBSITE_LABEL ?? `${docsRepo} develop`,
			runUrl: process.env.RUN_URL ?? '',
			websiteDir
		})
	);
}
