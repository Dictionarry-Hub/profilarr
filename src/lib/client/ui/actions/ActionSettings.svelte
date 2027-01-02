<script lang="ts">
	import ActionButton from './ActionButton.svelte';
	import Dropdown from '#ui/dropdown/Dropdown.svelte';
	import SlidersHorizontal from '@lucide/svelte/icons/sliders-horizontal';

	export let position: 'left' | 'right' | 'middle' = 'right';
	export let minWidth: string = '14rem';
	export let maxHeight: string = 'min(24rem, 70vh)';
	export let ariaLabel: string = 'Settings';
</script>

<ActionButton icon={SlidersHorizontal} hasDropdown={true} dropdownPosition={position} {ariaLabel}>
	<Dropdown slot="dropdown" {position} {minWidth} {maxHeight}>
		<slot />
	</Dropdown>
</ActionButton>
