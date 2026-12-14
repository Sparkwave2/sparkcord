// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Sparkcord's Stream of Consciousness: one public chat for the whole instance that keeps no
// history. A message is handed to everyone who is connected right now and then forgotten;
// it is never written to the database. Clients say they're connected once a minute (the
// same way as platform reports) and get messages over the gateway connection they already
// have. Nobody can ask who is there.

import {DefaultUserOnly, LoginRequired} from '@app/api/middleware/AuthMiddleware';
import {RateLimitMiddleware} from '@app/api/middleware/RateLimitMiddleware';
import {OpenAPI} from '@app/api/middleware/ResponseTypeMiddleware';
import {getGatewayService, getKVClient, getSnowflakeService} from '@app/api/middleware/ServiceRegistry';
import {createUserID} from '@app/api/BrandedTypes';
import {Logger} from '@app/api/Logger';
import {RateLimitConfigs} from '@app/api/RateLimitConfig';
import type {HonoApp} from '@app/api/types/HonoEnv';
import {assertAccountNotLimited} from '@app/api/user/AccountLimit';
import {mapUserToPartialResponse} from '@app/api/user/UserMappers';
import {Validator} from '@app/api/Validator';
import {UserPartialResponse} from '@fluxer/schema/src/domains/user/UserResponseSchemas';
import {z} from 'zod';

const CONNECTED_KEY = 'sparkcord:stream:connected';
/** Clients report every 60 seconds; allow for one missed report. */
const CONNECTED_FOR_MS = 150_000;
const MAX_LENGTH = 2000;
/** Who sent the last messages, so they can take them back. In memory only. */
const MAX_REMEMBERED = 1000;
const senders = new Map<string, string>();

const SendRequest = z.object({
	content: z.string().trim().min(1).max(MAX_LENGTH),
	nonce: z.string().max(32).optional(),
});
const StreamMessage = z.object({
	id: z.string(),
	content: z.string(),
	author: UserPartialResponse,
	timestamp: z.iso.datetime(),
	nonce: z.string().optional(),
});
const MessageParam = z.object({message_id: z.string().regex(/^\d{1,20}$/)});

const security: Array<'bearerToken' | 'sessionToken'> = ['bearerToken', 'sessionToken'];
const tags = ['Sparkcord'];

async function connectedUsers(): Promise<Array<string>> {
	const kv = getKVClient();
	return kv.zrangebyscore(CONNECTED_KEY, Date.now(), '+inf');
}

async function broadcast(event: 'SPARKCORD_STREAM_MESSAGE' | 'SPARKCORD_STREAM_DELETE', data: unknown): Promise<void> {
	const gateway = getGatewayService();
	const users = await connectedUsers();
	const results = await Promise.allSettled(
		users.map((id) => gateway.dispatchPresence({userId: createUserID(BigInt(id)), event, data})),
	);
	const failed = results.filter((result) => result.status === 'rejected').length;
	if (failed > 0) Logger.warn({failed, total: users.length}, '[stream] some clients could not be reached');
}

export function StreamController(app: HonoApp) {
	app.put(
		'/sparkcord/stream/connection',
		RateLimitMiddleware(RateLimitConfigs.SPARKCORD_PLATFORM_WRITE),
		LoginRequired,
		DefaultUserOnly,
		OpenAPI({
			operationId: 'connect_stream',
			summary: 'Receive Stream of Consciousness messages',
			responseSchema: null,
			statusCode: 204,
			security,
			tags,
			description:
				'Sends the instance-wide chat to this account over the gateway for the next two and a half minutes. Clients repeat it once a minute. Who is connected is not shown to anyone.',
		}),
		async (ctx) => {
			const kv = getKVClient();
			const now = Date.now();
			const gone = await kv.zrangebyscore(CONNECTED_KEY, '-inf', now, 'LIMIT', 0, 100);
			if (gone.length > 0) await kv.zrem(CONNECTED_KEY, ...gone);
			await kv.zadd(CONNECTED_KEY, now + CONNECTED_FOR_MS, ctx.get('user').id.toString());
			return ctx.body(null, 204);
		},
	);

	app.post(
		'/sparkcord/stream/messages',
		RateLimitMiddleware(RateLimitConfigs.SPARKCORD_STREAM_SEND),
		LoginRequired,
		DefaultUserOnly,
		Validator('json', SendRequest),
		OpenAPI({
			operationId: 'send_stream_message',
			summary: 'Say something in Stream of Consciousness',
			responseSchema: StreamMessage,
			statusCode: 200,
			security,
			tags,
			description: 'Sends a message to everyone who is connected right now. It is not stored anywhere.',
		}),
		async (ctx) => {
			const user = ctx.get('user');
			assertAccountNotLimited(user);
			const {content, nonce} = ctx.req.valid('json');
			const message = {
				id: (await getSnowflakeService().generate()).toString(),
				content,
				author: mapUserToPartialResponse(user),
				timestamp: new Date().toISOString(),
				nonce,
			};
			senders.set(message.id, user.id.toString());
			if (senders.size > MAX_REMEMBERED) senders.delete(senders.keys().next().value!);
			await broadcast('SPARKCORD_STREAM_MESSAGE', message);
			return ctx.json(message);
		},
	);

	app.delete(
		'/sparkcord/stream/messages/:message_id',
		RateLimitMiddleware(RateLimitConfigs.SPARKCORD_STREAM_SEND),
		LoginRequired,
		DefaultUserOnly,
		Validator('param', MessageParam),
		OpenAPI({
			operationId: 'delete_stream_message',
			summary: 'Take back a Stream of Consciousness message',
			responseSchema: null,
			statusCode: 204,
			security,
			tags,
			description: 'Removes one of your own recent messages from the screens it is still on.',
		}),
		async (ctx) => {
			const {message_id} = ctx.req.valid('param');
			if (senders.get(message_id) !== ctx.get('user').id.toString()) {
				return ctx.json({code: 'UNKNOWN_MESSAGE', message: 'That message is gone, or not yours.'}, 404);
			}
			senders.delete(message_id);
			await broadcast('SPARKCORD_STREAM_DELETE', {id: message_id});
			return ctx.body(null, 204);
		},
	);
}
