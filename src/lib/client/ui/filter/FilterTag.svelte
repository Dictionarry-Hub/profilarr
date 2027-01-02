<script lang="ts">
	import X from '@lucide/svelte/icons/x';
	import type { FilterTag } from './types.ts';

	export let tag: FilterTag;
	export let fieldLabel: string;
	export let onremove: () => void;
	export let ontogglenegated: () => void;

	$: pillClasses = tag.negated
		? 'bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-200'
		: 'bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-200';

	$: hoverClasses = tag.negated
		? 'hover:bg-red-200/70 dark:hover:bg-red-800/80'
		: 'hover:bg-blue-200/70 dark:hover:bg-blue-800/80';

	$: dividerClasses = tag.negated
		? 'border-red-200/80 dark:border-red-800/80'
		: 'border-blue-200/80 dark:border-blue-800/80';
</script>

<span
	class="inline-flex max-w-full flex-shrink-0 items-stretch overflow-hidden rounded-lg leading-none font-medium md:max-w-none {pillClasses}"
>
	<button
		type="button"
		on:click={ontogglenegated}
		class="inline-flex min-w-0 cursor-pointer items-center gap-1 py-2 pr-2 pl-3 text-xs transition-colors md:py-1 md:pr-1.5 md:pl-2.5 {hoverClasses}"
	>
		<span class="flex-shrink-0 opacity-60">{fieldLabel}:</span>
		<span
			class="truncate md:overflow-visible md:whitespace-nowrap {tag.negated ? 'line-through' : ''}"
		>
			{tag.value}
		</span>
	</button>
	<button
		type="button"
		on:click={onremove}
		class="inline-flex flex-shrink-0 cursor-pointer items-center justify-center border-l px-2.5 py-2 transition-colors md:px-1.5 md:py-1 {dividerClasses} {hoverClasses}"
		aria-label="Remove filter"
	>
		<X size={14} class="md:h-3 md:w-3" />
	</button>
</span>
