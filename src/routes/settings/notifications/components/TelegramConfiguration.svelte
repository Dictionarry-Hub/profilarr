<script lang="ts">
	import FormInput from '#ui/form/FormInput.svelte';
	export let config: Record<string, unknown> = {};
	export let mode: 'create' | 'edit' = 'create';

	let botToken = (config.bot_token as string) || '';
	let chatId = (config.chat_id as string) || '';
	let topicId = String(config.message_thread_id ?? '');
</script>

<div class="space-y-4">
	<h3 class="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
		Telegram Configuration
	</h3>

	<!-- Bot Token -->
	<FormInput
		label="Bot Token"
		name="bot_token"
		value={botToken}
		placeholder={mode === 'edit' ? '••••••••••••••••' : '123456789:ABCdefGHI...'}
		description={mode === 'edit'
			? 'Leave blank to keep existing token'
			: 'Create a bot via @BotFather on Telegram to get a token'}
		private_
		on:input={(e) => (botToken = e.detail)}
	/>

	<!-- Chat ID -->
	<FormInput
		label="Chat ID"
		name="chat_id"
		value={chatId}
		placeholder="e.g., 123456789"
		description="Your user or group chat ID. Message @userinfobot on Telegram to find yours"
		required
		on:input={(e) => (chatId = e.detail)}
	/>

	<!-- Topic ID -->
	<FormInput
		label="Topic ID"
		name="message_thread_id"
		value={topicId}
		placeholder="e.g., 42"
		description="Optional, for groups with topics. In a message link copied from the topic (t.me/c/<chat>/<topic>/<message>), it is the middle number. Leave blank for General"
		on:input={(e) => (topicId = e.detail)}
	/>
</div>
