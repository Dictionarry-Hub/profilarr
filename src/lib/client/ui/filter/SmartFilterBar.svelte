<script lang="ts">
	import { onMount } from 'svelte';
	import { get } from 'svelte/store';
	import { browser } from '$app/env';
	import Filter from '@lucide/svelte/icons/funnel';
	import FilterTagComponent from './FilterTag.svelte';
	import SearchAction from '#ui/actions/SearchAction.svelte';
	import Label from '#ui/label/Label.svelte';
	import Dropdown from '#ui/dropdown/Dropdown.svelte';
	import DropdownHeader from '#ui/dropdown/DropdownHeader.svelte';
	import DropdownItem from '#ui/dropdown/DropdownItem.svelte';
	import DropdownFooter from '#ui/dropdown/DropdownFooter.svelte';
	import { createSearchStore, type SearchStore } from '#stores/search.ts';
	import type { FilterFieldDef, FilterTag, SerializedFilterTag } from './types.ts';
	import { uuid } from '#shared/utils/uuid.ts';

	interface SmartFilterDraft {
		inputValue: string;
		activeFieldKey: string | null;
		valueInputValue: string;
	}

	export let fields: FilterFieldDef[] = [];
	export let items: any[] = [];
	export let tags: FilterTag[] = [];
	export let storageKey: string = '';
	export let placeholder: string = 'Filter...';
	export let searchStore: SearchStore | undefined = undefined;
	export let onchange: ((tags: FilterTag[]) => void) | undefined = undefined;

	const fallbackSearchStore = createSearchStore({ debounceMs: 150 });
	$: activeSearchStore = searchStore ?? fallbackSearchStore;
	$: inputValue = $activeSearchStore.query;
	$: activeFilterCount = tags.length + (inputValue.trim() ? 1 : 0);
	$: mobileActiveLabel =
		tags.length > 0
			? `${activeFilterCount} ${activeFilterCount === 1 ? 'filter' : 'filters'} active`
			: '';

	let valueInputValue = '';
	let inputEl: HTMLInputElement;
	let valueInputEl: HTMLInputElement;
	let containerEl: HTMLElement;
	let highlightedIndex = -1;
	let dropdownOpen = false;
	let activeFieldDef: FilterFieldDef | null = null;
	let storageHydrated = false;
	let isMobile = false;
	let mediaQuery: MediaQueryList | null = null;

	// ======================================================================
	// Persistence
	// ======================================================================

	$: draftStorageKey = storageKey ? `${storageKey}:draft` : '';

	function loadTags(): FilterTag[] {
		if (!browser || !storageKey) return [];
		try {
			const stored = localStorage.getItem(storageKey);
			if (stored) {
				const parsed: SerializedFilterTag[] = JSON.parse(stored);
				return parsed.map((t) => ({
					id: uuid(),
					field: t.field,
					value: t.value,
					negated: t.negated
				}));
			}
		} catch {}
		return [];
	}

	function saveTags(t: FilterTag[]) {
		if (!browser || !storageKey) return;
		const serialized: SerializedFilterTag[] = t.map(({ id, ...rest }) => rest);
		localStorage.setItem(storageKey, JSON.stringify(serialized));
	}

	function loadDraft(): SmartFilterDraft | null {
		if (!browser || !draftStorageKey) return null;
		try {
			const stored = localStorage.getItem(draftStorageKey);
			if (!stored) return null;

			const parsed = JSON.parse(stored) as Record<string, unknown>;
			return {
				inputValue: typeof parsed.inputValue === 'string' ? parsed.inputValue : '',
				activeFieldKey: typeof parsed.activeFieldKey === 'string' ? parsed.activeFieldKey : null,
				valueInputValue: typeof parsed.valueInputValue === 'string' ? parsed.valueInputValue : ''
			};
		} catch {}
		return null;
	}

	function saveDraft(draft: SmartFilterDraft) {
		if (!browser || !draftStorageKey) return;
		const hasDraft = draft.inputValue || draft.activeFieldKey || draft.valueInputValue;
		if (!hasDraft) {
			localStorage.removeItem(draftStorageKey);
			return;
		}
		localStorage.setItem(draftStorageKey, JSON.stringify(draft));
	}

	function restoreDraft() {
		const draft = loadDraft();
		if (!draft) return;

		const hasSavedQuery = Boolean(get(activeSearchStore).query);
		const activeField = draft.activeFieldKey
			? fields.find((field) => field.key === draft.activeFieldKey)
			: null;

		if (activeField && !hasSavedQuery) {
			activeFieldDef = activeField;
			valueInputValue = draft.valueInputValue;
		} else {
			activeFieldDef = null;
			valueInputValue = '';
			if (draft.inputValue && !hasSavedQuery) {
				activeSearchStore.setQuery(draft.inputValue);
			}
		}

		dropdownOpen = false;
		highlightedIndex = -1;
	}

	onMount(() => {
		const loaded = loadTags();
		if (loaded.length > 0) {
			tags = loaded;
			onchange?.(tags);
		}
		restoreDraft();
		storageHydrated = true;
	});

	$: if (storageHydrated) saveTags(tags);
	$: if (storageHydrated) {
		saveDraft({
			inputValue,
			activeFieldKey: activeFieldDef?.key ?? null,
			valueInputValue: activeFieldDef ? valueInputValue : ''
		});
	}

	// ======================================================================
	// Field lookup helpers
	// ======================================================================

	$: fieldMap = new Map(fields.map((f) => [f.key, f]));
	$: defaultField = fields.find((f) => f.isDefault) ?? fields[0];

	// ======================================================================
	// Autocomplete phase detection
	// ======================================================================

	type Phase = 'idle' | 'field' | 'value';

	let isFocused = false;

	$: phase = ((): Phase => {
		if (activeFieldDef) return 'value';
		if (inputValue.trim() || isFocused) return 'field';
		return 'idle';
	})();

	// ======================================================================
	// Suggestions
	// ======================================================================

	$: fieldSuggestions = (() => {
		if (phase !== 'field') return [];
		const q = inputValue.trim().toLowerCase();
		if (!q)
			return fields.map((f) => ({
				key: f.key,
				label: f.label,
				description: f.description ?? '',
				type: f.type
			}));
		return fields
			.filter((f) => f.label.toLowerCase().includes(q) || f.key.toLowerCase().includes(q))
			.map((f) => ({
				key: f.key,
				label: f.label,
				description: f.description ?? '',
				type: f.type
			}));
	})();

	let remainingValueCount = 0;

	function rankSuggestions(all: string[], q: string): string[] {
		if (!q) return all;
		const ql = q.toLowerCase();
		const exact: string[] = [];
		const prefix: string[] = [];
		const sub: string[] = [];
		for (const s of all) {
			const sl = s.toLowerCase();
			if (sl === ql) exact.push(s);
			else if (sl.startsWith(ql)) prefix.push(s);
			else if (sl.includes(ql)) sub.push(s);
		}
		return [...exact, ...prefix, ...sub];
	}

	$: valueSuggestions = (() => {
		if (phase !== 'value' || !activeFieldDef) {
			remainingValueCount = 0;
			return [];
		}
		if (activeFieldDef.type === 'number') {
			remainingValueCount = 0;
			return [];
		}
		const allSuggestions = activeFieldDef.suggestions?.(items) ?? [];
		const matched = rankSuggestions(allSuggestions, valueInputValue);
		remainingValueCount = Math.max(0, matched.length - 5);
		return matched.slice(0, 5);
	})();

	$: suggestions =
		phase === 'field'
			? fieldSuggestions.map((f) => ({
					label: f.label,
					description: f.description,
					hint: f.type,
					value: f.key
				}))
			: phase === 'value'
				? valueSuggestions.map((s) => ({ label: s, description: '', hint: '', value: s }))
				: [];

	$: showNumberHint = phase === 'value' && activeFieldDef?.type === 'number';

	// Reset highlight when suggestions change
	$: (suggestions, (highlightedIndex = -1));

	// ======================================================================
	// Tag management
	// ======================================================================

	function updateTags(newTags: FilterTag[]) {
		tags = newTags;
		onchange?.(newTags);
	}

	function addTag(field: string, value: string) {
		const trimmed = value.trim();
		if (!trimmed) return;
		updateTags([...tags, { id: uuid(), field, value: trimmed, negated: false }]);
		activeSearchStore.clear();
		valueInputValue = '';
		activeFieldDef = null;
		dropdownOpen = true;
		// Re-focus the main input
		requestAnimationFrame(() => inputEl?.focus());
	}

	function selectField(field: FilterFieldDef) {
		activeFieldDef = field;
		activeSearchStore.clear();
		valueInputValue = '';
		highlightedIndex = -1;
		dropdownOpen = true;
		requestAnimationFrame(() => valueInputEl?.focus());
	}

	function clearActiveField() {
		activeFieldDef = null;
		valueInputValue = '';
		highlightedIndex = -1;
		requestAnimationFrame(() => inputEl?.focus());
	}

	function removeTag(index: number) {
		updateTags(tags.filter((_, i) => i !== index));
	}

	function toggleNegated(index: number) {
		tags = tags.map((t, i) => (i === index ? { ...t, negated: !t.negated } : t));
		onchange?.(tags);
	}

	// ======================================================================
	// Input handling
	// ======================================================================

	function handleKeydown(event: KeyboardEvent) {
		if (event.key === 'ArrowDown') {
			event.preventDefault();
			if (suggestions.length > 0) {
				highlightedIndex = (highlightedIndex + 1) % suggestions.length;
				dropdownOpen = true;
			}
		} else if (event.key === 'ArrowUp') {
			event.preventDefault();
			if (suggestions.length > 0) {
				highlightedIndex = highlightedIndex <= 0 ? suggestions.length - 1 : highlightedIndex - 1;
				dropdownOpen = true;
			}
		} else if (event.key === 'Escape') {
			dropdownOpen = false;
			highlightedIndex = -1;
		} else if (event.key === 'Enter') {
			event.preventDefault();
			handleEnter();
		} else if (event.key === 'Backspace' && inputValue === '' && tags.length > 0) {
			removeTag(tags.length - 1);
		}
	}

	function handleEnter() {
		if (phase === 'field') {
			if (highlightedIndex >= 0 && highlightedIndex < suggestions.length) {
				const selected = suggestions[highlightedIndex];
				const field = fieldMap.get(selected.value);
				if (field) selectField(field);
			} else {
				// No field match: create tag with default field
				const trimmed = inputValue.trim();
				if (trimmed && defaultField) {
					addTag(defaultField.key, trimmed);
				}
			}
		} else if (phase === 'value' && activeFieldDef) {
			if (highlightedIndex >= 0 && highlightedIndex < suggestions.length) {
				addTag(activeFieldDef.key, suggestions[highlightedIndex].value);
			} else if (valueInputValue.trim()) {
				addTag(activeFieldDef.key, valueInputValue);
			}
		}
	}

	function handleSuggestionClick(index: number) {
		if (phase === 'field') {
			const selected = suggestions[index];
			const field = fieldMap.get(selected.value);
			if (field) selectField(field);
		} else if (phase === 'value' && activeFieldDef) {
			addTag(activeFieldDef.key, suggestions[index].value);
		}
	}

	function handleInput(event: Event) {
		const target = event.target as HTMLInputElement;
		activeSearchStore.setQuery(target.value);
		dropdownOpen = true;
		highlightedIndex = -1;
	}

	function handleValueKeydown(event: KeyboardEvent) {
		if (event.key === 'ArrowDown') {
			event.preventDefault();
			if (suggestions.length > 0) {
				highlightedIndex = (highlightedIndex + 1) % suggestions.length;
				dropdownOpen = true;
			}
		} else if (event.key === 'ArrowUp') {
			event.preventDefault();
			if (suggestions.length > 0) {
				highlightedIndex = highlightedIndex <= 0 ? suggestions.length - 1 : highlightedIndex - 1;
				dropdownOpen = true;
			}
		} else if (event.key === 'Escape') {
			clearActiveField();
		} else if (event.key === 'Enter') {
			event.preventDefault();
			handleEnter();
		} else if (event.key === 'Backspace' && valueInputValue === '') {
			clearActiveField();
		}
	}

	function handleValueInput() {
		dropdownOpen = true;
		highlightedIndex = -1;
	}

	function handleFocus() {
		isFocused = true;
		dropdownOpen = true;
	}

	// Click outside to close dropdown
	function handleClickOutside(event: MouseEvent) {
		if (containerEl && !containerEl.contains(event.target as Node)) {
			dropdownOpen = false;
			isFocused = false;
		}
	}

	function handleMediaChange(event: MediaQueryListEvent) {
		isMobile = event.matches;
		if (isMobile) {
			dropdownOpen = false;
			isFocused = false;
		}
	}

	$: if (isMobile && inputValue) {
		activeFieldDef = null;
		valueInputValue = '';
	}

	onMount(() => {
		if (typeof window !== 'undefined') {
			mediaQuery = window.matchMedia('(max-width: 767px)');
			isMobile = mediaQuery.matches;
			mediaQuery.addEventListener('change', handleMediaChange);
		}
		// Use mousedown instead of click so containment is checked before blur re-renders the dropdown
		document.addEventListener('mousedown', handleClickOutside);
		return () => {
			document.removeEventListener('mousedown', handleClickOutside);
			mediaQuery?.removeEventListener('change', handleMediaChange);
		};
	});
</script>

{#if isMobile}
	<SearchAction
		searchStore={activeSearchStore}
		{placeholder}
		responsive
		activeLabel={mobileActiveLabel}
		on:backspaceEmpty={() => {
			if (tags.length > 0) removeTag(tags.length - 1);
		}}
	>
		<svelte:fragment slot="tags">
			{#each tags as tag, index (tag.id)}
				<FilterTagComponent
					{tag}
					fieldLabel={fieldMap.get(tag.field)?.label ?? tag.field}
					onremove={() => removeTag(index)}
					ontogglenegated={() => toggleNegated(index)}
				/>
			{/each}
		</svelte:fragment>
	</SearchAction>
{:else}
	<div class="smart-filter-bar relative flex min-w-0 flex-1" bind:this={containerEl}>
		<div
			class="relative flex h-10 w-full items-center gap-1.5 overflow-x-auto rounded-xl border border-neutral-300 bg-white px-3 transition-colors dark:border-neutral-700/60 dark:bg-neutral-800/50"
		>
			<div class="pointer-events-none flex-shrink-0">
				<Filter size={16} class="text-neutral-500 dark:text-neutral-400" />
			</div>
			{#each tags as tag, index (tag.id)}
				<FilterTagComponent
					{tag}
					fieldLabel={fieldMap.get(tag.field)?.label ?? tag.field}
					onremove={() => removeTag(index)}
					ontogglenegated={() => toggleNegated(index)}
				/>
			{/each}

			{#if activeFieldDef}
				<Label variant="info" size="md" rounded="md">{activeFieldDef.label}</Label>
				<input
					bind:this={valueInputEl}
					type="text"
					bind:value={valueInputValue}
					on:keydown={handleValueKeydown}
					on:input={handleValueInput}
					on:focus={handleFocus}
					placeholder="Type a value..."
					class="h-full min-w-[80px] flex-1 bg-transparent text-base text-neutral-900 placeholder-neutral-500 outline-none sm:text-sm dark:text-neutral-100 dark:placeholder-neutral-400"
				/>
			{:else}
				<input
					bind:this={inputEl}
					type="text"
					value={inputValue}
					on:keydown={handleKeydown}
					on:input={handleInput}
					on:focus={handleFocus}
					{placeholder}
					class="h-full min-w-[120px] flex-1 bg-transparent text-base text-neutral-900 placeholder-neutral-500 outline-none sm:text-sm dark:text-neutral-100 dark:placeholder-neutral-400"
				/>
			{/if}
		</div>

		<!-- Autocomplete dropdown -->
		{#if dropdownOpen && (suggestions.length > 0 || showNumberHint)}
			<Dropdown position="left" minWidth="14rem">
				{#if phase === 'field'}
					<DropdownHeader label="Filter by" />
				{:else if showNumberHint}
					<DropdownHeader label="e.g. >1000, <500, 100-500" />
				{:else}
					<DropdownHeader label="Values" />
				{/if}
				{#each suggestions as suggestion, i}
					<DropdownItem
						label={suggestion.label}
						description={suggestion.description}
						highlighted={i === highlightedIndex}
						on:click={() => handleSuggestionClick(i)}
					/>
				{/each}
				{#if phase === 'value' && remainingValueCount > 0}
					<DropdownFooter label="and {remainingValueCount} more" />
				{/if}
			</Dropdown>
		{/if}
	</div>
{/if}

<style>
	/* Re-apply rounding stripped by ActionsBar's global border-radius reset.
	   The Dropdown component's own overflow-hidden + rounded-xl handles
	   internal clipping, so we only need to restore the container radius. */
	.smart-filter-bar > :global(:nth-child(n + 2)) {
		border-radius: 0.75rem !important;
	}
</style>
