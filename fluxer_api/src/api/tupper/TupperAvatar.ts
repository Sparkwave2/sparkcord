// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Sparkcord tuppers: copies of tupper pictures in the instance's own avatar storage. A
// tupper's picture is a link to anywhere, but a message's author can only have an avatar
// stored here. With the copy, any Fluxer client shows the tupper's picture on its messages.

import {createHash} from 'node:crypto';
import {isGuardedAttachmentUrl} from '@app/api/attachment/AttachmentPublicUrl';
import {stripOwnAttachmentSignature} from '@app/api/attachment/AttachmentUrls';
import {Logger} from '@app/api/Logger';
import {getKVClient, getMediaService} from '@app/api/middleware/ServiceRegistry';

const MISSING = '-';
const RETRY_MISSING_SECONDS = 10 * 60;

const inFlight = new Map<string, Promise<string | null>>();

function keyFor(tupperId: string, url: string): string {
	return `sparkcord:tupper:avatar:${tupperId}:${createHash('sha1').update(url).digest('hex').slice(0, 16)}`;
}

async function copy(tupperId: string, sourceUrl: string, key: string): Promise<string | null> {
	const kv = getKVClient();
	try {
		const url = isGuardedAttachmentUrl(sourceUrl) ? null : stripOwnAttachmentSignature(sourceUrl);
		const metadata = url
			? await getMediaService().getMetadata({type: 'external', url, with_base64: true, nsfw: 'allow'})
			: null;
		// Loaded here: the service singletons import most of the API.
		const {getAvatarService} = await import('@app/api/middleware/ServiceSingletons');
		const hash = metadata?.base64
			? await getAvatarService().uploadAvatar({
					prefix: 'avatars',
					entityId: BigInt(tupperId),
					errorPath: 'avatar_url',
					base64Image: metadata.base64,
				})
			: null;
		if (hash) await kv.set(key, hash);
		else await kv.setex(key, RETRY_MISSING_SECONDS, MISSING);
		return hash;
	} catch (error) {
		Logger.warn({error, tupperId}, '[tuppers] could not store a tupper picture');
		await kv.setex(key, RETRY_MISSING_SECONDS, MISSING).catch(() => undefined);
		return null;
	}
}

/** Stores a tupper's picture if it isn't yet, and returns its avatar hash (null: none). */
export async function storeTupperAvatar(tupperId: string, url: string | null): Promise<string | null> {
	if (!url) return null;
	const key = keyFor(tupperId, url);
	const known = await getKVClient().get(key);
	if (known) return known === MISSING ? null : known;
	let running = inFlight.get(key);
	if (!running) {
		running = copy(tupperId, url, key).finally(() => inFlight.delete(key));
		inFlight.set(key, running);
	}
	return running;
}

/**
 * Avatar hashes of the pictures that are already stored, by `tupperId url`. Missing ones are
 * copied in the background, so they're there the next time.
 */
export async function storedTupperAvatars(
	wanted: ReadonlyArray<{tupperId: string; url: string | null}>,
): Promise<Map<string, string>> {
	const byKey = new Map<string, {tupperId: string; url: string}>();
	for (const {tupperId, url} of wanted) if (url) byKey.set(keyFor(tupperId, url), {tupperId, url});
	const found = new Map<string, string>();
	if (byKey.size === 0) return found;
	const entries = [...byKey];
	const values = await getKVClient().mget(...entries.map(([key]) => key));
	entries.forEach(([, {tupperId, url}], index) => {
		const value = values[index];
		if (!value) void storeTupperAvatar(tupperId, url).catch(() => undefined);
		else if (value !== MISSING) found.set(`${tupperId} ${url}`, value);
	});
	return found;
}
