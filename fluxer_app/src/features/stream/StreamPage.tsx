// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Sparkcord's Stream of Consciousness, the chat page: like any channel, minus history and
// member list. Names are in each person's group chat colour and name font.

import {MobileBackButton} from '@app/features/app/components/layout/MobileBackButton';
import {PreloadableUserPopout} from '@app/features/channel/components/PreloadableUserPopout';
import {ExpressionPickerPopout} from '@app/features/expressions/components/popouts/ExpressionPickerPopout';
import {useGroupNameColor} from '@app/features/group_name_color/GroupNameColor';
import {SafeMarkdown} from '@app/features/messaging/components/markdown';
import {MarkdownContext} from '@app/features/messaging/components/markdown/renderers/RendererTypes';
import {NameFont} from '@app/features/name_font/NameFont';
import {STREAM_DESCRIPTOR} from '@app/features/stream/StreamButton';
import Stream, {type StreamMessage} from '@app/features/stream/Stream';
import styles from '@app/features/stream/StreamPage.module.css';
import {Avatar} from '@app/features/ui/components/Avatar';
import {Popout} from '@app/features/ui/popover/PopoverPopout';
import {User} from '@app/features/user/models/User';
import Users from '@app/features/user/state/Users';
import {getFormattedTime} from '@app/features/user/utils/DateFormatting';
import * as NicknameUtils from '@app/features/user/utils/NicknameUtils';
import type {FlatEmoji} from '@app/features/emoji/types/EmojiTypes';
import {useLingui} from '@lingui/react/macro';
import {ArrowDownIcon, SmileyIcon, TrashIcon, WavesIcon} from '@phosphor-icons/react';
import {clsx} from 'clsx';
import {observer} from 'mobx-react-lite';
import type React from 'react';
import {useCallback, useEffect, useLayoutEffect, useRef, useState} from 'react';

const MAX_LENGTH = 2000;
/** Messages by one person within this time share a name and picture. */
const GROUP_WITHIN_MS = 5 * 60_000;
const NEAR_BOTTOM_PX = 80;

const Row = observer(function Row({message, grouped}: {message: StreamMessage; grouped: boolean}) {
	const {t} = useLingui();
	const user = Users.getUser(message.author.id) ?? new User(message.author);
	const color = useGroupNameColor(user.id);
	const own = user.id === Users.currentUserId;
	const time = getFormattedTime(message.timestamp);
	return (
		<div
			className={clsx(
				styles.row,
				!grouped && styles.rowFirst,
				message.state === 'sending' && styles.rowSending,
				message.state === 'failed' && styles.rowFailed,
			)}
			role="article"
		>
			{grouped ? (
				<time className={styles.groupedTime}>{time}</time>
			) : (
				<PreloadableUserPopout user={user} isWebhook={false}>
					<span className={styles.avatar}>
						<Avatar user={user} size={40} isClickable={true} />
					</span>
				</PreloadableUserPopout>
			)}
			<div className={styles.body}>
				{!grouped && (
					<div className={styles.header}>
						<PreloadableUserPopout user={user} isWebhook={false}>
							<span className={styles.name} style={{color}} role="button" tabIndex={0}>
								<NameFont userId={user.id}>{NicknameUtils.getNickname(user, null)}</NameFont>
							</span>
						</PreloadableUserPopout>
						<time className={styles.time}>{time}</time>
					</div>
				)}
				<div className={styles.content}>
					<SafeMarkdown content={message.content} options={{context: MarkdownContext.STANDARD_WITH_JUMBO}} />
				</div>
				{message.state === 'failed' && (
					<div className={styles.failed}>
						{t`Couldn't send this.`}{' '}
						<button type="button" className={styles.linkButton} onClick={() => void Stream.retry(message)}>
							{t`Try again`}
						</button>
					</div>
				)}
			</div>
			{own && message.state !== 'sending' && (
				<button
					type="button"
					className={styles.remove}
					onClick={() => void Stream.remove(message)}
					aria-label={t`Take this back`}
					title={t`Take this back`}
				>
					<TrashIcon size={16} />
				</button>
			)}
		</div>
	);
});

const Composer = observer(function Composer({placeholder}: {placeholder: string}) {
	const {t} = useLingui();
	const [value, setValue] = useState('');
	const inputRef = useRef<HTMLTextAreaElement>(null);
	useEffect(() => inputRef.current?.focus(), []);
	useLayoutEffect(() => {
		const input = inputRef.current;
		if (!input) return;
		input.style.height = 'auto';
		input.style.height = `${Math.min(input.scrollHeight, 240)}px`;
	}, [value]);

	const send = () => {
		if (!value.trim() || value.length > MAX_LENGTH) return;
		void Stream.send(value);
		setValue('');
	};
	const insertEmoji = (emoji: FlatEmoji) => {
		const text = emoji.id ? `<${emoji.animated ? 'a' : ''}:${emoji.name}:${emoji.id}>` : (emoji.surrogates ?? '');
		setValue((current) => `${current}${current && !current.endsWith(' ') ? ' ' : ''}${text} `);
		inputRef.current?.focus();
	};
	const left = MAX_LENGTH - value.length;
	return (
		<div className={styles.composer}>
			<textarea
				ref={inputRef}
				className={styles.input}
				rows={1}
				value={value}
				placeholder={placeholder}
				aria-label={placeholder}
				onChange={(event) => setValue(event.target.value)}
				onKeyDown={(event: React.KeyboardEvent) => {
					if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
					event.preventDefault();
					send();
				}}
			/>
			{left < 200 && <span className={clsx(styles.left, left < 0 && styles.leftOver)}>{left}</span>}
			<Popout
				position="top-end"
				render={({onClose}) => (
					<ExpressionPickerPopout onEmojiSelect={insertEmoji} onClose={onClose} visibleTabs={['emojis']} />
				)}
			>
				<button type="button" className={styles.emojiButton} aria-label={t`Emojis`}>
					<SmileyIcon size={22} weight="fill" />
				</button>
			</Popout>
		</div>
	);
});

const StreamPage = observer(function StreamPage() {
	const {i18n, t} = useLingui();
	const name = i18n._(STREAM_DESCRIPTOR);
	const scrollRef = useRef<HTMLDivElement>(null);
	const [atBottom, setAtBottom] = useState(true);
	const count = Stream.messages.length;
	const newest = Stream.messages[count - 1];

	useEffect(() => {
		const update = () => Stream.setVisible(document.visibilityState === 'visible');
		update();
		document.addEventListener('visibilitychange', update);
		return () => {
			document.removeEventListener('visibilitychange', update);
			Stream.setVisible(false);
		};
	}, []);

	const toBottom = useCallback(() => {
		const element = scrollRef.current;
		if (element) element.scrollTop = element.scrollHeight;
	}, []);
	// Keep following the chat, unless you scrolled up to read. Your own messages always show.
	const ownNewest = newest?.state === 'sending';
	useLayoutEffect(() => {
		if (atBottom || ownNewest) toBottom();
	}, [newest?.id, atBottom, ownNewest, toBottom]);

	return (
		<main className={styles.page} aria-label={name}>
			<header className={styles.pageHeader}>
				<MobileBackButton />
				<WavesIcon size={22} weight="bold" className={styles.headerIcon} />
				<h1 className={styles.title}>{name}</h1>
				<span className={styles.topic}>{t`Everyone on this instance, right now. Nothing here is saved.`}</span>
			</header>
			<div
				ref={scrollRef}
				className={styles.messages}
				role="log"
				onScroll={(event) => {
					const element = event.currentTarget;
					setAtBottom(element.scrollHeight - element.scrollTop - element.clientHeight < NEAR_BOTTOM_PX);
				}}
			>
				<div className={styles.welcome}>
					<WavesIcon size={40} weight="bold" />
					<h2>{t`You just tuned in`}</h2>
					<p>
						{t`You'll see what people say from now on, until you go offline. There's no history to scroll back to, for anyone.`}
					</p>
				</div>
				{Stream.messages.map((message, index) => {
					const previous = Stream.messages[index - 1];
					const grouped =
						previous !== undefined &&
						previous.author.id === message.author.id &&
						Date.parse(message.timestamp) - Date.parse(previous.timestamp) < GROUP_WITHIN_MS;
					return <Row key={message.nonce ?? message.id} message={message} grouped={grouped} />;
				})}
			</div>
			{!atBottom && (
				<button type="button" className={styles.jump} onClick={toBottom}>
					<ArrowDownIcon size={14} weight="bold" /> {t`Jump to now`}
				</button>
			)}
			<Composer placeholder={t`Think out loud`} />
		</main>
	);
});

export default StreamPage;
