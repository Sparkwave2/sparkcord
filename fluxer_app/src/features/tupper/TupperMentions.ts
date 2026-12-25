// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Sparkcord: the tuppers this client has come across, by id, so <@tupper id> in a message can
// show a name. Filled from messages (who sent them and whom they mention). Leaf module: keep
// it free of app imports (see TupperShared).

import type {MessageProxyResponse} from '@fluxer/schema/src/domains/message/MessageResponseSchemas';
import {observable, runInAction} from 'mobx';

export interface MentionedTupper {
	id: string;
	/** The account it belongs to, which gets the ping. */
	user_id: string;
	name: string;
	avatar_url?: string | null;
	color?: number | null;
	font?: string | null;
}

const known = observable.map<string, MentionedTupper>(undefined, {deep: false});

function same(a: MentionedTupper, b: MentionedTupper): boolean {
	return (
		a.user_id === b.user_id &&
		a.name === b.name &&
		(a.avatar_url ?? null) === (b.avatar_url ?? null) &&
		(a.color ?? null) === (b.color ?? null) &&
		(a.font ?? null) === (b.font ?? null)
	);
}

export function getKnownTupper(id: string): MentionedTupper | undefined {
	return known.get(id);
}

export function rememberTupper(tupper: MentionedTupper): void {
	const current = known.get(tupper.id);
	if (current && same(current, tupper)) return;
	runInAction(() => known.set(tupper.id, tupper));
}

/** Remembers the tuppers in a message, once its sender is back as the author. */
export function rememberMessageTuppers(message: {
	author: {id: string};
	webhook_id?: string | null;
	proxy?: MessageProxyResponse | null;
	mention_tuppers?: ReadonlyArray<MentionedTupper> | null;
}): void {
	for (const tupper of message.mention_tuppers ?? []) rememberTupper(tupper);
	const {proxy} = message;
	// What a mention says is newer than what an old message was sent as.
	if (!proxy || message.webhook_id || known.has(proxy.tupper_id)) return;
	rememberTupper({
		id: proxy.tupper_id,
		user_id: message.author.id,
		name: proxy.name,
		avatar_url: proxy.avatar_url,
		color: proxy.color,
		font: proxy.font,
	});
}
