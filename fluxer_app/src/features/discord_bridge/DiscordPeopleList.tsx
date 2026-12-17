// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Sparkcord: the member list of a channel that is linked to Discord. Shows who is in the
// Discord channel, grouped like on Discord, with a switch to the community's own members.

import {MemberListContainer} from '@app/features/channel/components/MemberListContainer';
import {UserTag} from '@app/features/channel/components/ChannelUserTag';
import DiscordBridge, {type DiscordPerson} from '@app/features/discord_bridge/DiscordBridge';
import styles from '@app/features/discord_bridge/DiscordPeopleList.module.css';
import {Popout} from '@app/features/ui/popover/PopoverPopout';
import {OFFLINE_DESCRIPTOR, ONLINE_DESCRIPTOR} from '@app/features/i18n/utils/CommonMessageDescriptors';
import {useLingui} from '@lingui/react/macro';
import {DiscordLogoIcon} from '@phosphor-icons/react';
import {clsx} from 'clsx';
import {observer} from 'mobx-react-lite';
import type React from 'react';
import {useEffect, useState} from 'react';

const REFRESH_MS = 45_000;

const hex = (color: number) => `#${color.toString(16).padStart(6, '0')}`;

/** A profile preview, for someone who is on Discord and not here. */
const PersonCard = ({person, server}: {person: DiscordPerson; server: string}) => {
	const {t} = useLingui();
	const labels: Record<string, string> = {online: t`Online`, idle: t`Idle`, dnd: t`Do not disturb`, offline: t`Offline`};
	const status = labels[person.status] ?? null;
	return (
		<div className={styles.card} role="dialog" aria-label={person.name}>
			<div className={styles.cardTop}>
				<span className={styles.cardAvatar}>
					<img src={person.avatar_url} alt="" width={72} height={72} />
					{status && person.status !== 'offline' && <span className={styles.status} data-status={person.status} />}
				</span>
			</div>
			<div className={styles.cardBody}>
				<div className={styles.nameRow}>
					<strong className={styles.cardName}>{person.name}</strong>
					{person.bot && <UserTag variant="app" className={styles.botTag} />}
				</div>
				<div className={styles.cardUsername}>{person.username}</div>
				{status && <div className={styles.cardLine}>{status}</div>}
				{person.activity && <div className={styles.cardLine}>{person.activity}</div>}
				{person.roles.length > 0 && (
					<ul className={styles.cardRoles} aria-label={t`Roles`}>
						{person.roles.map((role) => (
							<li key={role.name} className={styles.cardRole}>
								<span className={styles.cardRoleDot} style={{background: role.color ? hex(role.color) : undefined}} />
								{role.name}
							</li>
						))}
					</ul>
				)}
				<div className={styles.cardSource}>
					<DiscordLogoIcon size={14} weight="fill" /> {t`On Discord, in ${server}`}
				</div>
			</div>
		</div>
	);
};

const Person = ({person, server}: {person: DiscordPerson; server: string}) => (
	<li>
		<Popout position="left-start" offsetMainAxis={12} render={() => <PersonCard person={person} server={server} />}>
			<button
				type="button"
				className={clsx(styles.person, person.status === 'offline' && styles.personOffline)}
				title={person.username === person.name ? undefined : person.username}
			>
				<span className={styles.avatar}>
					<img src={person.avatar_url} alt="" width={32} height={32} loading="lazy" />
					{person.status !== 'offline' && person.status !== 'unknown' && (
						<span className={styles.status} data-status={person.status} />
					)}
				</span>
				<span className={styles.text}>
					<span className={styles.nameRow}>
						<span className={styles.name} style={person.color ? {color: hex(person.color)} : undefined}>
							{person.name}
						</span>
						{person.bot && <UserTag variant="app" className={styles.botTag} />}
					</span>
					{person.activity && <span className={styles.activity}>{person.activity}</span>}
				</span>
			</button>
		</Popout>
	</li>
);

/** Picks between the Discord list and `children`, the normal member list. */
export const DiscordPeopleSwitch = observer(function DiscordPeopleSwitch({
	guildId,
	channelId,
	children,
}: {
	guildId: string;
	channelId: string;
	children: React.ReactNode;
}) {
	const {t, i18n} = useLingui();
	const [showOwn, setShowOwn] = useState(false);
	const link = DiscordBridge.linkedChannel(guildId, channelId);
	const linked = link !== null;
	useEffect(() => void DiscordBridge.loadLinks(guildId), [guildId, channelId]);
	useEffect(() => {
		if (!linked || showOwn) return;
		const load = () => {
			if (document.visibilityState === 'visible') void DiscordBridge.loadPeople(guildId, channelId);
		};
		load();
		const timer = window.setInterval(load, REFRESH_MS);
		return () => window.clearInterval(timer);
	}, [guildId, channelId, linked, showOwn]);

	if (!link) return children;
	const people = DiscordBridge.people.get(channelId);
	const groupName = (group: {id: string; name: string}) => {
		if (group.id === 'offline') return i18n._(OFFLINE_DESCRIPTOR);
		if (group.id === 'online') return group.name === 'members' ? t`Members` : i18n._(ONLINE_DESCRIPTOR);
		return group.name;
	};
	return (
		<div className={styles.wrapper}>
			<div className={styles.switch} role="tablist" aria-label={t`Whose members to show`}>
				<button type="button" role="tab" aria-selected={!showOwn} onClick={() => setShowOwn(false)}>
					<DiscordLogoIcon size={14} weight="fill" /> Discord
				</button>
				<button type="button" role="tab" aria-selected={showOwn} onClick={() => setShowOwn(true)}>
					{t`Here`}
				</button>
			</div>
			{showOwn ? (
				<div className={styles.own}>{children}</div>
			) : (
				<MemberListContainer channelId={channelId} identityKey={`discord-${channelId}`}>
					<p className={styles.source}>
						{link.channel ? t`Linked to #${link.channel} on ${link.server}` : t`Linked to ${link.server}`}
					</p>
					{people?.groups.map((group) => (
						<section key={group.id} className={styles.group}>
							<h3 className={styles.groupName}>
								{groupName(group)} — {group.count}
							</h3>
							<ul className={styles.list}>
								{group.people.map((person) => (
									<Person key={person.id} person={person} server={people.server} />
								))}
							</ul>
						</section>
					))}
				</MemberListContainer>
			)}
		</div>
	);
});
