<script lang="ts">
	import { onDestroy } from 'svelte';
	import { fade } from 'svelte/transition';
	import type { Component } from 'svelte';
	import Tooltip from '#ui/tooltip/Tooltip.svelte';

	export let icon: Component | undefined = undefined;
	export let iconClass: string = '';
	export let square: boolean = true; // Fixed size square button
	export let hasDropdown: boolean = false;
	export let dropdownPosition: 'left' | 'right' | 'middle' = 'left';
	export let disabled: boolean = false;
	export let tooltip: string = '';
	// Accessible name when no tooltip shows it, e.g. a button whose dropdown header explains it
	export let ariaLabel: string = '';
	export let tooltipPosition: 'top' | 'bottom' = 'bottom';
	export let tooltipAlign: 'left' | 'middle' | 'right' = 'middle';
	export let type: 'button' | 'submit' = 'button';
	export let variant: 'neutral' | 'danger' = 'neutral';
	export let onboarding: string | undefined = undefined;

	let containerEl: HTMLElement;
	let isHovered = false;
	let isPinned = false;
	let leaveTimer: ReturnType<typeof setTimeout> | null = null;
	let listenersAttached = false;

	$: isOpen = isHovered || isPinned;

	function supportsHover(): boolean {
		return typeof window !== 'undefined' && window.matchMedia('(hover: hover)').matches;
	}

	function clearLeaveTimer() {
		if (leaveTimer) {
			clearTimeout(leaveTimer);
			leaveTimer = null;
		}
	}

	function closeDropdown() {
		clearLeaveTimer();
		isPinned = false;
		isHovered = false;
	}

	function handleMouseEnter() {
		if (!hasDropdown || disabled || !supportsHover()) return;
		clearLeaveTimer();
		isHovered = true;
	}

	function handleMouseLeave() {
		if (!hasDropdown || !supportsHover()) return;
		// Small delay before closing to allow mouse to move to dropdown
		leaveTimer = setTimeout(() => {
			isHovered = false;
			leaveTimer = null;
		}, 100);
	}

	function handleClick() {
		if (!hasDropdown || disabled) return;
		if (isPinned) {
			closeDropdown();
		} else {
			clearLeaveTimer();
			isPinned = true;
		}
	}

	function handlePointerDown(event: PointerEvent) {
		if (containerEl && !containerEl.contains(event.target as Node)) {
			closeDropdown();
		}
	}

	function handleKeydown(event: KeyboardEvent) {
		if (event.key === 'Escape') {
			closeDropdown();
		}
	}

	function attachListeners() {
		if (listenersAttached || typeof document === 'undefined') return;
		document.addEventListener('pointerdown', handlePointerDown);
		document.addEventListener('keydown', handleKeydown);
		listenersAttached = true;
	}

	function detachListeners() {
		if (!listenersAttached || typeof document === 'undefined') return;
		document.removeEventListener('pointerdown', handlePointerDown);
		document.removeEventListener('keydown', handleKeydown);
		listenersAttached = false;
	}

	$: if (hasDropdown && isOpen) {
		attachListeners();
	} else {
		detachListeners();
	}

	onDestroy(() => {
		clearLeaveTimer();
		detachListeners();
	});

	const variantClasses = {
		neutral: 'hover:bg-neutral-50 dark:hover:bg-neutral-800',
		danger: 'hover:bg-neutral-50 dark:hover:bg-neutral-800'
	};

	const iconVariantClasses = {
		neutral: '',
		danger: 'group-hover:text-red-600 dark:group-hover:text-red-400'
	};
</script>

<div
	bind:this={containerEl}
	class="group relative flex"
	on:mouseenter={handleMouseEnter}
	on:mouseleave={handleMouseLeave}
	role="group"
	data-onboarding={onboarding}
>
	<Tooltip text={tooltip} position={tooltipPosition} align={tooltipAlign}>
		<button
			{type}
			class="flex items-center justify-center border border-neutral-300 bg-white transition-colors dark:border-neutral-700/60 dark:bg-neutral-800/50 {square
				? 'h-10 w-10'
				: 'h-10 px-4'} {disabled ? 'cursor-not-allowed opacity-50' : variantClasses[variant]}"
			{disabled}
			aria-label={ariaLabel || (square && tooltip ? tooltip : undefined)}
			aria-expanded={hasDropdown ? isOpen : undefined}
			aria-haspopup={hasDropdown ? 'menu' : undefined}
			on:click={handleClick}
			on:click
		>
			{#if icon}
				<svelte:component
					this={icon}
					size={20}
					class="text-neutral-700 dark:text-neutral-200 {variant === 'danger'
						? iconVariantClasses.danger
						: ''} {iconClass}"
				/>
			{/if}
			<slot />
		</button>
	</Tooltip>

	{#if hasDropdown && isOpen}
		<div class="z-50" transition:fade={{ duration: 150 }}>
			<slot name="dropdown" {dropdownPosition} open={isOpen} />
		</div>
	{/if}
</div>
