<script lang="ts">
	import { createEventDispatcher, onMount } from 'svelte';

	const dispatch = createEventDispatcher<{ placementchange: 'bottom' | 'top' }>();

	export let position: 'left' | 'right' | 'middle' = 'left';
	export let mobilePosition: 'left' | 'right' | 'middle' | null = null;
	export let minWidth: string = '12rem';
	export let width: string | undefined = undefined;
	export let maxHeight: string | undefined = undefined;
	export let compact: boolean = false;
	export let placement: 'auto' | 'bottom' | 'top' = 'auto';
	// Fixed positioning to escape overflow containers
	export let fixed: boolean = false;
	export let triggerEl: HTMLElement | null = null;
	export let onboarding: string | undefined = undefined;

	let dropdownEl: HTMLElement;
	let fixedStyle = '';
	let resolvedPlacement: 'bottom' | 'top' = 'bottom';
	let lastDispatchedPlacement: 'bottom' | 'top' | null = null;

	const positionClasses = {
		left: 'left-0',
		right: 'right-0',
		middle: 'left-1/2 -translate-x-1/2'
	};

	const responsivePositionClasses: Record<string, string> = {
		'middle-to-right': 'left-1/2 -translate-x-1/2 md:left-auto md:right-0 md:translate-x-0',
		'middle-to-left': 'left-1/2 -translate-x-1/2 md:left-0 md:translate-x-0',
		'left-to-right': 'left-0 md:left-auto md:right-0',
		'right-to-left': 'right-0 md:right-auto md:left-0'
	};

	$: positionClass = fixed
		? ''
		: mobilePosition && mobilePosition !== position
			? responsivePositionClasses[`${mobilePosition}-to-${position}`] || positionClasses[position]
			: positionClasses[position];

	$: marginClass = compact ? 'mt-1' : 'mt-3';
	$: topMarginClass = compact ? 'mb-1' : 'mb-3';
	$: gap = compact ? 4 : 12; // pixels gap below trigger
	$: roundedClass = compact ? 'rounded-lg' : 'rounded-xl';
	$: verticalClass =
		resolvedPlacement === 'top' ? `bottom-full ${topMarginClass}` : `top-full ${marginClass}`;

	function resolvePlacement(rect: DOMRect): 'bottom' | 'top' {
		if (placement !== 'auto') return placement;
		return rect.top + rect.height / 2 > window.innerHeight / 2 ? 'top' : 'bottom';
	}

	function updateFixedPosition() {
		if (!triggerEl) return;

		const rect = triggerEl.getBoundingClientRect();
		resolvedPlacement = resolvePlacement(rect);
		if (resolvedPlacement !== lastDispatchedPlacement) {
			lastDispatchedPlacement = resolvedPlacement;
			dispatch('placementchange', resolvedPlacement);
		}
		if (!fixed) return;

		let left = rect.left;

		if (position === 'right') {
			left = rect.right;
			// Adjust to align right edge
			if (dropdownEl) {
				left = rect.right - dropdownEl.offsetWidth;
			}
		} else if (position === 'middle') {
			left = rect.left + rect.width / 2;
			if (dropdownEl) {
				left -= dropdownEl.offsetWidth / 2;
			}
		}

		const verticalStyle =
			resolvedPlacement === 'top'
				? `bottom: ${window.innerHeight - rect.top + gap}px;`
				: `top: ${rect.bottom + gap}px;`;

		fixedStyle = `${verticalStyle} left: ${left}px;`;
	}

	onMount(() => {
		if (triggerEl) {
			updateFixedPosition();
		}
		if (fixed && triggerEl) {
			window.addEventListener('scroll', updateFixedPosition, true);
			window.addEventListener('resize', updateFixedPosition);
			return () => {
				window.removeEventListener('scroll', updateFixedPosition, true);
				window.removeEventListener('resize', updateFixedPosition);
			};
		}
		return;
	});

	$: if (triggerEl && dropdownEl) {
		updateFixedPosition();
	}
</script>

<!-- Invisible hover bridge to keep dropdown open when moving mouse down -->
{#if !fixed}
	<div
		class="absolute z-40 h-3 w-full {resolvedPlacement === 'top' ? 'bottom-full' : 'top-full'}"
	></div>
{/if}

<div
	bind:this={dropdownEl}
	data-onboarding={onboarding}
	class="z-50 overflow-hidden border border-neutral-300 bg-neutral-100 shadow-xl dark:border-neutral-700/60 dark:bg-neutral-900 dark:shadow-black/25 {roundedClass} {fixed
		? 'fixed'
		: 'absolute ' + verticalClass} {positionClass}"
	style="min-width: {minWidth}; {width ? `width: ${width};` : ''} {fixed ? fixedStyle : ''}"
>
	<div
		class="bg-white/80 dark:bg-neutral-800/50 {maxHeight ? 'overflow-y-auto' : ''}"
		style={maxHeight ? `max-height: ${maxHeight};` : undefined}
	>
		<slot />
	</div>
</div>
