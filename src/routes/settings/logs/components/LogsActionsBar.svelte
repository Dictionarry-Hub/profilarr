<script lang="ts">
	import Download from '@lucide/svelte/icons/download';
	import RefreshCw from '@lucide/svelte/icons/refresh-cw';
	import BrushCleaning from '@lucide/svelte/icons/brush-cleaning';
	import ActionsBar from '#ui/actions/ActionsBar.svelte';
	import SearchAction from '#ui/actions/SearchAction.svelte';
	import ActionButton from '#ui/actions/ActionButton.svelte';
	import ActionSettings from '#ui/actions/ActionSettings.svelte';
	import DropdownItem from '#ui/dropdown/DropdownItem.svelte';
	import DropdownHeader from '#ui/dropdown/DropdownHeader.svelte';
	import { type SearchStore } from '#stores/search.ts';

	interface LogFile {
		filename: string;
		size: number;
		modified: Date;
	}

	export let searchStore: SearchStore;
	export let logFiles: LogFile[];
	export let selectedFile: string;
	export let logLevels: string[];
	export let selectedLevels: string[];
	export let selectedSources: Set<string>;
	export let uniqueSources: string[];

	export let isRefreshing: boolean = false;

	export let onChangeFile: (filename: string) => void;
	export let onToggleLevel: (level: string) => void;
	export let onToggleSource: (source: string) => void;
	export let onRefresh: () => void;
	export let onDownload: () => void;
	export let onCleanup: (() => void) | undefined = undefined;

	const levelColors: Record<string, string> = {
		DEBUG: 'text-cyan-600 dark:text-cyan-400',
		INFO: 'text-green-600 dark:text-green-400',
		WARN: 'text-yellow-600 dark:text-yellow-400',
		ERROR: 'text-red-600 dark:text-red-400'
	};

	function formatFileSize(bytes: number): string {
		if (bytes < 1024) return `${bytes} B`;
		if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
		return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
	}
</script>

<ActionsBar className="justify-end">
	<SearchAction {searchStore} placeholder="Search logs..." responsive />

	<!-- Download -->
	<ActionButton icon={Download} tooltip="Download" tooltipAlign="middle" on:click={onDownload} />

	<!-- Refresh -->
	<ActionButton tooltip="Refresh" tooltipAlign="right" on:click={onRefresh}>
		<RefreshCw
			size={20}
			class="text-neutral-700 dark:text-neutral-300 {isRefreshing ? 'animate-spin' : ''}"
		/>
	</ActionButton>

	<!-- Cleanup -->
	{#if onCleanup}
		<ActionButton
			icon={BrushCleaning}
			tooltip="Cleanup"
			tooltipAlign="right"
			on:click={onCleanup}
		/>
	{/if}

	<!-- Settings (Log Files, Level, Source) -->
	<ActionSettings minWidth="16rem">
		<DropdownHeader label="Log Files" />
		{#each logFiles as file}
			<DropdownItem
				label={file.filename}
				secondaryText={formatFileSize(file.size)}
				selected={selectedFile === file.filename}
				on:click={() => onChangeFile(file.filename)}
			/>
		{/each}

		<DropdownHeader label="Level" />
		{#each logLevels as level}
			<DropdownItem
				label={level}
				selected={selectedLevels.includes(level)}
				labelClass="font-mono {levelColors[level] ?? ''}"
				on:click={() => onToggleLevel(level)}
			/>
		{/each}

		<DropdownHeader label="Source" />
		{#each uniqueSources as source}
			<DropdownItem
				label={source}
				labelClass="font-mono"
				selected={selectedSources.has(source)}
				on:click={() => onToggleSource(source)}
			/>
		{/each}
	</ActionSettings>
</ActionsBar>
