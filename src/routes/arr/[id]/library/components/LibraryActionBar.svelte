<script lang="ts">
	import { onMount, onDestroy } from 'svelte';
	import RefreshCw from '@lucide/svelte/icons/refresh-cw';
	import ExternalLink from '@lucide/svelte/icons/external-link';
	import Info from '@lucide/svelte/icons/info';
	import ArrowUp from '@lucide/svelte/icons/arrow-up';
	import ArrowDown from '@lucide/svelte/icons/arrow-down';
	import ChevronsUpDown from '@lucide/svelte/icons/chevrons-up-down';
	import LayoutGrid from '@lucide/svelte/icons/layout-grid';
	import TableIcon from '@lucide/svelte/icons/table';
	import { getLibrarySortOptions } from '#shared/utils/libraryPrefs.ts';
	import ActionsBar from '#ui/actions/ActionsBar.svelte';
	import ActionButton from '#ui/actions/ActionButton.svelte';
	import ActionSettings from '#ui/actions/ActionSettings.svelte';
	import DropdownHeader from '#ui/dropdown/DropdownHeader.svelte';
	import DropdownItem from '#ui/dropdown/DropdownItem.svelte';
	import SmartFilterBar from '#ui/filter/SmartFilterBar.svelte';
	import type { FilterFieldDef, FilterTag } from '#ui/filter/types.ts';
	import type { SearchStore } from '#stores/search.ts';
	import type { ViewMode } from '#stores/dataPage.ts';

	export let fields: FilterFieldDef[] = [];
	export let items: any[] = [];
	export let tags: FilterTag[] = [];
	export let filterStorageKey: string = '';
	export let searchStore: SearchStore;
	export let visibleColumns: Set<string>;
	export let toggleableColumns: readonly string[];
	export let columnLabels: Record<string, string>;
	export let visibleCardFields: Set<string> = new Set();
	export let toggleableCardFields: readonly string[] = [];
	export let cardFieldLabels: Record<string, string> = {};
	export let onToggleCardField: (key: string) => void = () => {};
	export let refreshStatusText: string | null = null;
	export let refreshing: boolean = false;

	export let onToggleColumn: (key: string) => void;
	export let onFilterInfo: () => void;
	export let onRefresh: () => void;
	export let onOpen: () => void;
	export let instanceType: string = 'radarr';
	export let movieDownloadStatuses: Set<'downloaded' | 'missing'> = new Set([
		'downloaded',
		'missing'
	]);
	export let onMovieDownloadStatusToggle: (status: 'downloaded' | 'missing') => void = () => {};
	export let viewMode: ViewMode = 'cards';
	export let expandAll: boolean = false;
	export let onToggleExpandAll: () => void = () => {};
	export let sortKey: string = 'title';
	export let sortDirection: 'asc' | 'desc' = 'asc';
	export let onSort: (key: string, direction: 'asc' | 'desc') => void = () => {};

	function handleSortClick(key: string) {
		if (sortKey === key) {
			const newDir = sortDirection === 'asc' ? 'desc' : 'asc';
			onSort(key, newDir);
		} else {
			onSort(key, 'desc');
		}
	}

	$: isRadarr = instanceType === 'radarr';
	$: sortOptions = getLibrarySortOptions(instanceType);
	$: filterPlaceholder = isRadarr ? 'Filter movies...' : 'Filter series...';
	$: openLabel = isRadarr ? 'Open in Radarr' : 'Open in Sonarr';
	$: refreshTooltip = refreshStatusText ? `Refresh · ${refreshStatusText}` : 'Refresh';

	let isMobile = false;
	let mediaQuery: MediaQueryList | null = null;

	onMount(() => {
		if (typeof window !== 'undefined') {
			mediaQuery = window.matchMedia('(max-width: 767px)');
			isMobile = mediaQuery.matches;
			mediaQuery.addEventListener('change', handleMediaChange);
		}
	});

	onDestroy(() => {
		if (mediaQuery) {
			mediaQuery.removeEventListener('change', handleMediaChange);
		}
	});

	function handleMediaChange(e: MediaQueryListEvent) {
		isMobile = e.matches;
	}
</script>

<ActionsBar>
	<SmartFilterBar
		{fields}
		{items}
		bind:tags
		storageKey={filterStorageKey}
		{searchStore}
		placeholder={filterPlaceholder}
	/>
	{#if !isMobile}
		<ActionButton icon={Info} tooltip="Filter help" tooltipAlign="right" on:click={onFilterInfo} />
	{/if}
	<ActionButton
		icon={RefreshCw}
		tooltip={refreshTooltip}
		tooltipAlign="right"
		iconClass={refreshing ? 'animate-spin' : ''}
		on:click={onRefresh}
	/>
	<ActionButton icon={ExternalLink} tooltip={openLabel} tooltipAlign="right" on:click={onOpen} />
	<ActionSettings>
		<DropdownHeader label="View mode" />
		<DropdownItem
			icon={LayoutGrid}
			label="Cards"
			selected={viewMode === 'cards'}
			on:click={() => (viewMode = 'cards')}
		/>
		<DropdownItem
			icon={TableIcon}
			label="Table"
			selected={viewMode === 'table'}
			on:click={() => (viewMode = 'table')}
		/>

		{#if viewMode === 'cards'}
			<DropdownHeader label="Sort by" />
			{#each sortOptions as option}
				<DropdownItem
					label={option.label}
					selected={sortKey === option.key}
					checkIcon={sortDirection === 'asc' ? ArrowUp : ArrowDown}
					on:click={() => handleSortClick(option.key)}
				/>
			{/each}
		{:else}
			<DropdownHeader label="Rows" />
			<DropdownItem
				icon={ChevronsUpDown}
				label="Expand all rows"
				selected={expandAll}
				on:click={onToggleExpandAll}
			/>
		{/if}

		{#if isRadarr}
			<DropdownHeader label="Download status" />
			<DropdownItem
				label="Downloaded"
				selected={movieDownloadStatuses.has('downloaded')}
				on:click={() => onMovieDownloadStatusToggle('downloaded')}
			/>
			<DropdownItem
				label="Missing"
				selected={movieDownloadStatuses.has('missing')}
				on:click={() => onMovieDownloadStatusToggle('missing')}
			/>
		{/if}

		{#if viewMode === 'cards'}
			<DropdownHeader label="Toggle fields" />
			{#each toggleableCardFields as fieldKey}
				<DropdownItem
					label={cardFieldLabels[fieldKey]}
					selected={visibleCardFields.has(fieldKey)}
					on:click={() => onToggleCardField(fieldKey)}
				/>
			{/each}
		{:else}
			<DropdownHeader label="Toggle columns" />
			{#each toggleableColumns as colKey}
				<DropdownItem
					label={columnLabels[colKey]}
					selected={visibleColumns.has(colKey)}
					on:click={() => onToggleColumn(colKey)}
				/>
			{/each}
		{/if}
	</ActionSettings>
</ActionsBar>
