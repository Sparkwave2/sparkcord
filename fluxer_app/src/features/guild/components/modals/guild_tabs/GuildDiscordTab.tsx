// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Sparkcord: Community settings > Discord. Connects a Discord bot and picks which channels
// of the servers it is in are mirrored into this community.

import Channels from '@app/features/channel/state/Channels';
import DiscordBridge, {type BridgeState} from '@app/features/discord_bridge/DiscordBridge';
import styles from '@app/features/guild/components/modals/guild_tabs/GuildDiscordTab.module.css';
import {Button} from '@app/features/ui/button/Button';
import * as ToastCommands from '@app/features/ui/commands/ToastCommands';
import {Spinner} from '@app/features/ui/components/Spinner';
import {ChannelTypes} from '@fluxer/constants/src/ChannelConstants';
import {Trans, useLingui} from '@lingui/react/macro';
import {observer} from 'mobx-react-lite';
import {useCallback, useEffect, useState} from 'react';

const PORTAL_URL = 'https://discord.com/developers/applications';
const NEW_CHANNEL = 'new';

type Server = BridgeState['servers'][number];
type Link = BridgeState['links'][number];

function useBridgeErrors() {
	const {t} = useLingui();
	return useCallback(
		(error: unknown): string => {
			const body = (error as {body?: {code?: string; message?: string}})?.body;
			switch (body?.code) {
				case 'DISCORD_TOKEN_REFUSED':
					return t`Discord doesn't accept this token. Copy it again from the bot's page.`;
				case 'DISCORD_NEEDS_CONTENT_INTENT':
					return t`Turn on "Message Content Intent" on the bot's page first. Without it, Discord hides what people write.`;
				case 'DISCORD_NOT_ALLOWED':
					return t`The bot needs the "Manage Webhooks" permission in that Discord channel.`;
				case 'ALREADY_LINKED':
					return t`That channel is already linked.`;
				default:
					return body?.message ?? t`Something went wrong. Try again.`;
			}
		},
		[t],
	);
}

const ChannelRow = observer(function ChannelRow({
	guildId,
	server,
	channel,
	link,
	onChange,
}: {
	guildId: string;
	server: Server;
	channel: Server['channels'][number];
	link: Link | undefined;
	onChange: (state: BridgeState) => void;
}) {
	const {t} = useLingui();
	const explain = useBridgeErrors();
	const [target, setTarget] = useState(NEW_CHANNEL);
	const [busy, setBusy] = useState(false);
	const textChannels = Channels.getGuildChannels(guildId).filter((own) => own.type === ChannelTypes.GUILD_TEXT);
	const linkedName = link ? (Channels.getChannel(link.channel_id)?.name ?? null) : null;

	const run = async (action: () => Promise<BridgeState>) => {
		setBusy(true);
		try {
			onChange(await action());
		} catch (error) {
			ToastCommands.error(explain(error));
		} finally {
			setBusy(false);
		}
	};
	const problem =
		link?.error === 'webhook_deleted'
			? t`The webhook for this channel was deleted. Unlink it and link it again.`
			: link?.error === 'copy_failed'
				? t`The last message couldn't be copied.`
				: link?.error;

	return (
		<li className={styles.channel}>
			<div className={styles.channelNames}>
				<span className={styles.channelName}>#{channel.name}</span>
				{link && (
					<span className={styles.linked}>
						{linkedName ? t`Linked to #${linkedName} here` : t`Linked to a channel you can't see`}
					</span>
				)}
				{problem && <span className={styles.problem}>{problem}</span>}
			</div>
			{link ? (
				<Button
					variant="secondary"
					small
					submitting={busy}
					onClick={() => void run(() => DiscordBridge.unlink(guildId, link.channel_id))}
				>
					{t`Unlink`}
				</Button>
			) : (
				<>
					<select
						className={styles.select}
						value={target}
						onChange={(event) => setTarget(event.target.value)}
						aria-label={t`Where #${channel.name} goes`}
					>
						<option value={NEW_CHANNEL}>{t`New channel`}</option>
						{textChannels.map((own) => (
							<option key={own.id} value={own.id}>
								#{own.name}
							</option>
						))}
					</select>
					<Button
						small
						submitting={busy}
						onClick={() =>
							void run(() =>
								DiscordBridge.link(guildId, {
									discordGuildId: server.id,
									discordChannelId: channel.id,
									channelId: target === NEW_CHANNEL ? null : target,
								}),
							)
						}
					>
						{t`Link`}
					</Button>
				</>
			)}
		</li>
	);
});

const ServerSection = ({
	guildId,
	server,
	links,
	onChange,
}: {
	guildId: string;
	server: Server;
	links: Array<Link>;
	onChange: (state: BridgeState) => void;
}) => {
	const {t} = useLingui();
	const categories = [...new Set(server.channels.map((channel) => channel.category))];
	return (
		<section className={styles.server}>
			<header className={styles.serverHeader}>
				{server.icon_url ? (
					<img src={server.icon_url} alt="" width={32} height={32} />
				) : (
					<span className={styles.serverInitial}>{server.name.slice(0, 1)}</span>
				)}
				<h3 className={styles.serverName}>{server.name}</h3>
			</header>
			{server.channels.length === 0 && <p className={styles.hint}>{t`The bot can't see any text channels here.`}</p>}
			{categories.map((category) => (
				<div key={category ?? ''}>
					{category && <h4 className={styles.category}>{category}</h4>}
					<ul className={styles.channels}>
						{server.channels
							.filter((channel) => channel.category === category)
							.map((channel) => (
								<ChannelRow
									key={channel.id}
									guildId={guildId}
									server={server}
									channel={channel}
									link={links.find((link) => link.discord_channel_id === channel.id)}
									onChange={onChange}
								/>
							))}
					</ul>
				</div>
			))}
		</section>
	);
};

const BotSetup = ({guildId, onChange}: {guildId: string; onChange: (state: BridgeState) => void}) => {
	const {t} = useLingui();
	const explain = useBridgeErrors();
	const [token, setToken] = useState('');
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const connect = async () => {
		setBusy(true);
		setError(null);
		try {
			onChange(await DiscordBridge.setBot(guildId, token.trim()));
		} catch (failure) {
			setError(explain(failure));
		} finally {
			setBusy(false);
		}
	};
	return (
		<section className={styles.section}>
			<h3 className={styles.subheading}>
				<Trans>Connect a Discord bot</Trans>
			</h3>
			<ol className={styles.steps}>
				<li>
					<Trans>
						Open the{' '}
						<a href={PORTAL_URL} target="_blank" rel="noopener noreferrer">
							Discord Developer Portal
						</a>{' '}
						and make a new application.
					</Trans>
				</li>
				<li>
					<Trans>
						On its Bot page, turn on all three Privileged Gateway Intents: Presence, Server Members and Message
						Content.
					</Trans>
				</li>
				<li>
					<Trans>Press Reset Token there, copy the token, and paste it here.</Trans>
				</li>
			</ol>
			<form
				className={styles.tokenForm}
				onSubmit={(event) => {
					event.preventDefault();
					void connect();
				}}
			>
				<input
					className={styles.input}
					type="password"
					autoComplete="off"
					value={token}
					onChange={(event) => setToken(event.target.value)}
					placeholder={t`Bot token`}
					aria-label={t`Bot token`}
				/>
				<Button type="submit" submitting={busy} disabled={!token.trim()}>
					{t`Connect`}
				</Button>
			</form>
			{error && <p className={styles.problem}>{error}</p>}
			<p className={styles.hint}>
				<Trans>The token is stored encrypted on this server and is never shown again.</Trans>
			</p>
		</section>
	);
};

const GuildDiscordTab = observer(function GuildDiscordTab({guildId}: {guildId: string}) {
	const {t} = useLingui();
	const explain = useBridgeErrors();
	const [state, setState] = useState<BridgeState | null>(null);
	const [changingBot, setChangingBot] = useState(false);
	const [confirmRemove, setConfirmRemove] = useState(false);
	const refresh = useCallback(async () => {
		try {
			setState(await DiscordBridge.getState(guildId));
		} catch (error) {
			ToastCommands.error(explain(error));
		}
	}, [guildId, explain]);
	useEffect(() => void refresh(), [refresh]);
	// Servers show up by themselves once the bot is invited, or has connected.
	const waiting = state?.bot !== null && state?.status !== 'error';
	const hurry = state?.status === 'connecting' || state?.servers.length === 0;
	useEffect(() => {
		if (!waiting) return;
		const timer = window.setInterval(() => void refresh(), hurry ? 4000 : 20_000);
		return () => window.clearInterval(timer);
	}, [waiting, hurry, refresh]);

	const reconnect = async () => {
		try {
			await DiscordBridge.reconnect(guildId);
			await refresh();
		} catch (error) {
			ToastCommands.error(explain(error));
		}
	};
	const remove = async () => {
		if (!confirmRemove) {
			setConfirmRemove(true);
			window.setTimeout(() => setConfirmRemove(false), 4000);
			return;
		}
		try {
			await DiscordBridge.removeBot(guildId);
			setConfirmRemove(false);
			await refresh();
		} catch (error) {
			ToastCommands.error(explain(error));
		}
	};

	return (
		<div className={styles.container}>
			<section className={styles.section}>
				<h2 className={styles.heading}>
					<Trans>Discord bridge</Trans>
				</h2>
				<p className={styles.hint}>
					<Trans>
						Mirrors channels of a Discord server into this community. What people write on either side shows up on the
						other with their own name and picture. Edits, deleted messages, replies and files follow along.
					</Trans>
				</p>
			</section>
			{state === null ? (
				<Spinner />
			) : !state.bot || changingBot ? (
				<>
					<BotSetup
						guildId={guildId}
						onChange={(next) => {
							setState(next);
							setChangingBot(false);
						}}
					/>
					{changingBot && (
						<Button variant="secondary" onClick={() => setChangingBot(false)}>
							{t`Keep the current bot`}
						</Button>
					)}
				</>
			) : (
				<>
					<section className={styles.section}>
						<div className={styles.bot}>
							<div className={styles.botText}>
								<strong>{state.bot.name}</strong>
								<span className={state.status === 'error' ? styles.problem : styles.hint}>
									{state.status === 'connected'
										? t`Connected to Discord`
										: state.status === 'error'
											? state.error
											: t`Connecting to Discord…`}
								</span>
							</div>
							{state.status === 'error' && <Button small onClick={() => void reconnect()}>{t`Try again`}</Button>}
							<Button small variant="secondary" onClick={() => setChangingBot(true)}>
								{t`Change bot`}
							</Button>
							<Button small variant="danger" onClick={() => void remove()}>
								{confirmRemove ? t`Unlink everything?` : t`Remove`}
							</Button>
						</div>
						{(state.missing_intents.includes('members') || state.missing_intents.includes('presences')) && (
							<div className={styles.notice}>
								<p>
									<Trans>
										To show who is on Discord, turn on Presence Intent and Server Members Intent on the bot's page in the{' '}
										<a href={PORTAL_URL} target="_blank" rel="noopener noreferrer">
											Developer Portal
										</a>
										.
									</Trans>
								</p>
								<Button small variant="secondary" onClick={() => void reconnect()}>{t`Check again`}</Button>
							</div>
						)}
					</section>
					<section className={styles.section}>
						<div className={styles.bot}>
							<h3 className={styles.subheading}>
								<Trans>Servers</Trans>
							</h3>
							{state.invite_url && (
								<a className={styles.invite} href={state.invite_url} target="_blank" rel="noopener noreferrer">
									{t`Add the bot to a server`}
								</a>
							)}
						</div>
						{state.status === 'connected' && state.servers.length === 0 && (
							<p className={styles.hint}>
								<Trans>
									The bot isn't in any Discord server yet. Adding it needs Manage Server there. The server appears here by
									itself.
								</Trans>
							</p>
						)}
						{state.servers.map((server) => (
							<ServerSection
								key={server.id}
								guildId={guildId}
								server={server}
								links={state.links}
								onChange={setState}
							/>
						))}
					</section>
				</>
			)}
		</div>
	);
});

export default GuildDiscordTab;
