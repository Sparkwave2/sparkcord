// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Sparkcord: the Stream of Consciousness button in the server list sidebar, with a dot when
// something was said since you last looked.

import {Routes} from '@app/app/Routes';
import {GuildListActionButton} from '@app/features/app/components/layout/sidebar_nav/GuildListActionButton';
import buttonStyles from '@app/features/app/components/layout/sidebar_nav/GuildListActionButton.module.css';
import * as RouterUtils from '@app/features/navigation/utils/RouterUtils';
import Stream from '@app/features/stream/Stream';
import styles from '@app/features/stream/StreamPage.module.css';
import {msg} from '@lingui/core/macro';
import {useLingui} from '@lingui/react/macro';
import {WavesIcon} from '@phosphor-icons/react';
import {observer} from 'mobx-react-lite';

export const STREAM_DESCRIPTOR = msg({
	message: 'Stream of Consciousness',
	comment: 'Name of the instance-wide public chat that keeps no history.',
});

export const StreamButton = observer(function StreamButton() {
	const {i18n, t} = useLingui();
	const name = i18n._(STREAM_DESCRIPTOR);
	const label = Stream.unread > 0 ? t`${name}, new messages` : name;
	return (
		<GuildListActionButton
			label={label}
			tooltip={() => name}
			icon={
				<span className={styles.buttonIcon}>
					<WavesIcon weight="bold" className={buttonStyles.iconText} />
					{Stream.unread > 0 && <span className={styles.unreadDot} />}
				</span>
			}
			onClick={() => RouterUtils.transitionTo(Routes.STREAM)}
			onContextMenu={(event) => event.preventDefault()}
			buttonDataFlx="stream.sidebar-button"
			data-flx="stream.sidebar"
		/>
	);
});
