import type { Actions, RequestEvent } from '@sveltejs/kit';
import { error, fail, redirect } from '@sveltejs/kit';
import { logger } from '#logger/logger.ts';
import { notificationServicesQueries } from '#db/queries/notificationServices.ts';
import { stripNotificationSecrets, storedNotificationSecrets } from '#notifications/secrets.ts';
import { requireSecretForDestinationChange } from '#utils/secretDestination.ts';
import { getAllNotificationTypeIds } from '#shared/notifications/types.ts';

export const load = ({ params }: { params: { id: string } }) => {
	const { id } = params;

	if (!id) {
		throw error(400, 'Service ID is required');
	}

	const service = notificationServicesQueries.getById(id);

	if (!service) {
		throw error(404, 'Notification service not found');
	}

	const config = JSON.parse(service.config);
	const enabledTypes = JSON.parse(service.enabled_types);

	return {
		service: {
			id: service.id,
			name: service.name,
			serviceType: service.service_type,
			enabled: service.enabled === 1,
			// Secrets never reach the browser; the form keeps the stored value when the field is left blank
			config: stripNotificationSecrets(config),
			// Which secrets exist, so the form can require them again when their destination changes
			storedSecrets: storedNotificationSecrets(config),
			enabledTypes
		}
	};
};

export const actions: Actions = {
	edit: async ({ request, params }: RequestEvent) => {
		const { id } = params;

		if (!id) {
			return fail(400, { error: 'Service ID is required' });
		}

		const service = notificationServicesQueries.getById(id);
		if (!service) {
			return fail(404, { error: 'Service not found' });
		}

		const formData = await request.formData();
		const name = formData.get('name') as string;

		if (!name) {
			return fail(400, { error: 'Service name is required' });
		}

		// Validate name uniqueness (excluding current service)
		const existingService = notificationServicesQueries
			.getAll()
			.find((s) => s.name === name && s.id !== id);
		if (existingService) {
			return fail(400, { error: 'A service with this name already exists' });
		}

		// Build config based on service type (service type cannot be changed)
		let config: Record<string, unknown> = {};
		let enabledTypes: string[] = [];

		const existingConfig = JSON.parse(service.config);

		if (service.service_type === 'discord') {
			const webhookUrl = formData.get('webhook_url') as string;
			const username = formData.get('username') as string;
			const avatarUrl = formData.get('avatar_url') as string;
			const enableMentions = formData.get('enable_mentions') === 'on';

			config = {
				// Keep existing webhook_url if new one not provided
				webhook_url: webhookUrl || existingConfig.webhook_url,
				...(username && { username }),
				...(avatarUrl && { avatar_url: avatarUrl }),
				enable_mentions: enableMentions
			};
		} else if (service.service_type === 'ntfy') {
			const serverUrl = formData.get('server_url') as string;
			const topic = formData.get('topic') as string;
			const accessToken = formData.get('access_token') as string;

			if (!serverUrl || !topic) {
				return fail(400, { error: 'Server URL and topic are required for Ntfy' });
			}

			// The stored token is sent to the server, so a new server needs the token re-entered
			const guardError = requireSecretForDestinationChange({
				destinationChanged: serverUrl.trim() !== String(existingConfig.server_url ?? '').trim(),
				storedSecret: existingConfig.access_token,
				submittedSecret: accessToken,
				secretLabel: 'access token',
				destinationLabel: 'server URL'
			});
			if (guardError) {
				return fail(400, { error: guardError });
			}

			config = {
				server_url: serverUrl,
				topic,
				// Keep existing access_token if new one not provided
				...(accessToken
					? { access_token: accessToken }
					: existingConfig.access_token
						? { access_token: existingConfig.access_token }
						: {})
			};
		} else if (service.service_type === 'webhook') {
			const webhookUrl = formData.get('webhook_url') as string;
			const authHeader = formData.get('auth_header') as string;

			// The stored header is sent to the URL, so a new URL needs the header re-entered.
			// A blank URL keeps the stored one, so only a different non-blank value is a change.
			const guardError = requireSecretForDestinationChange({
				destinationChanged:
					!!webhookUrl?.trim() &&
					webhookUrl.trim() !== String(existingConfig.webhook_url ?? '').trim(),
				storedSecret: existingConfig.auth_header,
				submittedSecret: authHeader,
				secretLabel: 'authorization header',
				destinationLabel: 'webhook URL'
			});
			if (guardError) {
				return fail(400, { error: guardError });
			}

			config = {
				// Keep existing webhook_url if new one not provided
				webhook_url: webhookUrl || existingConfig.webhook_url,
				// Keep existing auth_header if new one not provided
				...(authHeader
					? { auth_header: authHeader }
					: existingConfig.auth_header
						? { auth_header: existingConfig.auth_header }
						: {})
			};
		} else if (service.service_type === 'telegram') {
			const botToken = formData.get('bot_token') as string;
			const chatId = formData.get('chat_id') as string;
			const topicId = String(formData.get('message_thread_id') ?? '').trim();

			if (!chatId) {
				return fail(400, { error: 'Chat ID is required for Telegram' });
			}

			if (topicId && !/^[1-9]\d*$/.test(topicId)) {
				return fail(400, { error: 'Topic ID must be a positive whole number' });
			}

			config = {
				// Keep existing bot_token if new one not provided
				bot_token: botToken || existingConfig.bot_token,
				chat_id: chatId,
				// Not a secret, so the form sends it back and a blank field clears it
				...(topicId && { message_thread_id: Number(topicId) })
			};
		}

		// Get enabled notification types dynamically from all available types
		const allTypeIds = getAllNotificationTypeIds();
		enabledTypes = allTypeIds.filter((typeId) => formData.get(typeId) === 'on');

		// Update the service
		const success = notificationServicesQueries.update(id, {
			name,
			config,
			enabledTypes
		});

		if (!success) {
			return fail(500, { error: 'Failed to update notification service' });
		}

		await logger.info('Notification service updated', {
			source: 'settings/notifications/edit',
			meta: { serviceId: id, serviceType: service.service_type, name }
		});

		throw redirect(303, '/settings/notifications');
	}
};
