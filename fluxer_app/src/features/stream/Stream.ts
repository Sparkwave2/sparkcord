// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Sparkcord's Stream of Consciousness on the client: the messages that came in since you
// came online, in memory only. They're gone when a new gateway session starts (you were
// offline; a short drop only resumes the old one), when you go invisible, and on sign-out
// or reload. The server keeps none, so there is nothing to load back.

import {Endpoints} from '@app/features/app/constants/Endpoints';
import Authentication from '@app/features/auth/state/Authentication';
import {http} from '@app/features/platform/transport/RestTransport';
import LocalPresence from '@app/features/presence/state/LocalPresence';
import Relationships from '@app/features/relationship/state/Relationships';
import Users from '@app/features/user/state/Users';
import {StatusTypes} from '@fluxer/constants/src/StatusConstants';
import type {UserPartial} from '@fluxer/schema/src/domains/user/UserResponseSchemas';
import {makeAutoObservable, reaction, runInAction} from 'mobx';

const REPORT_EVERY_MS = 60_000;
/** Older messages fall off, as in any IRC window. */
const MAX_MESSAGES = 500;

export interface StreamMessage {
	id: string;
	content: string;
	author: UserPartial;
	timestamp: string;
	nonce?: string;
	/** Sent from here and not confirmed yet, or refused. */
	state?: 'sending' | 'failed';
}

class Stream {
	messages: Array<StreamMessage> = [];
	/** Messages that came in while the chat wasn't on screen. */
	unread = 0;
	visible = false;
	private started = false;
	private nextNonce = 1;

	constructor() {
		makeAutoObservable<this, 'started' | 'nextNonce'>(this, {started: false, nextNonce: false}, {autoBind: true});
	}

	/** Called on every new gateway session: you just came online. */
	handleNewSession(): void {
		this.clear();
		void this.report();
		if (this.started) return;
		this.started = true;
		window.setInterval(() => void this.report(), REPORT_EVERY_MS);
		reaction(
			() => LocalPresence.getStatus(),
			(status) => {
				if (status === StatusTypes.INVISIBLE || status === StatusTypes.OFFLINE) this.clear();
			},
		);
		reaction(
			() => Authentication.currentUserId,
			() => this.clear(),
		);
	}

	clear(): void {
		this.messages = [];
		this.unread = 0;
	}

	setVisible(visible: boolean): void {
		this.visible = visible;
		if (visible) this.unread = 0;
	}

	private async report(): Promise<void> {
		if (!Authentication.currentUserId) return;
		try {
			await http.put(Endpoints.SPARKCORD_STREAM_CONNECTION);
		} catch {
			// The next round tries again.
		}
	}

	private append(message: StreamMessage): void {
		this.messages.push(message);
		if (this.messages.length > MAX_MESSAGES) this.messages.splice(0, this.messages.length - MAX_MESSAGES);
	}

	handleMessage(message: StreamMessage): void {
		if (Relationships.isBlocked(message.author.id)) return;
		Users.cacheUsers([message.author]);
		const own = message.author.id === Authentication.currentUserId;
		const at = this.messages.findIndex(
			(known) => known.id === message.id || (own && message.nonce !== undefined && known.nonce === message.nonce),
		);
		if (at >= 0) {
			this.messages[at] = message;
			return;
		}
		this.append(message);
		if (!own && !this.visible) this.unread += 1;
	}

	handleDelete({id}: {id: string}): void {
		this.messages = this.messages.filter((message) => message.id !== id);
	}

	async send(content: string): Promise<void> {
		const user = Users.currentUser;
		const trimmed = content.trim();
		if (!user || !trimmed) return;
		const nonce = `${Date.now().toString(36)}-${this.nextNonce++}`;
		this.append({
			id: nonce,
			nonce,
			content: trimmed,
			author: user.toJSON() as UserPartial,
			timestamp: new Date().toISOString(),
			state: 'sending',
		});
		await this.deliver(nonce, trimmed);
	}

	async retry(message: StreamMessage): Promise<void> {
		if (!message.nonce) return;
		const known = this.messages.find((candidate) => candidate.nonce === message.nonce);
		if (known) known.state = 'sending';
		await this.deliver(message.nonce, message.content);
	}

	private async deliver(nonce: string, content: string): Promise<void> {
		try {
			const response = await http.post<StreamMessage>(Endpoints.SPARKCORD_STREAM_MESSAGES, {body: {content, nonce}});
			if (response.body) runInAction(() => this.handleMessage(response.body));
		} catch {
			runInAction(() => {
				const known = this.messages.find((message) => message.nonce === nonce);
				if (known) known.state = 'failed';
			});
		}
	}

	async remove(message: StreamMessage): Promise<void> {
		this.handleDelete(message);
		if (message.state) return;
		try {
			await http.delete(Endpoints.SPARKCORD_STREAM_MESSAGE(message.id));
		} catch {
			// Too old for the server to know; it's gone from here at least.
		}
	}
}

export default new Stream();
