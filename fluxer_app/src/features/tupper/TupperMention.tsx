// SPDX-License-Identifier: AGPL-3.0-or-later

import {MentionLabel} from '@app/features/messaging/components/markdown/renderers/MentionLabel';
import {isKeyboardActivationKey} from '@app/features/input/utils/KeyboardUtils';
import markupStyles from '@app/features/theme/styles/Markup.module.css';
import type {MentionedTupper} from '@app/features/tupper/TupperMentions';
import {type TupperCardSource, TupperPopout} from '@app/features/tupper/TupperPopout';
import {User} from '@app/features/user/models/User';
import Users from '@app/features/user/state/Users';
import {clsx} from 'clsx';
import {observer} from 'mobx-react-lite';

interface TupperMentionProps {
	tupper: MentionedTupper;
	channelId: string | undefined;
	interactive: boolean;
}

/** A mention of a tupper in a message; opens the tupper's card. */
export const TupperMention = observer(function TupperMention({tupper, channelId, interactive}: TupperMentionProps) {
	const owner = Users.getUser(tupper.user_id);
	const label = <MentionLabel data-flx="tupper.mention.label">{`@${tupper.name}`}</MentionLabel>;
	if (!interactive || !owner || !channelId) {
		return (
			<span className={markupStyles.mention} data-flx="tupper.mention">
				{label}
			</span>
		);
	}
	const source: TupperCardSource = {
		channelId,
		proxyOwner: owner,
		author: new User({...owner.toJSON(), username: tupper.name, global_name: tupper.name, avatar: null}),
		proxy: {
			tupper_id: tupper.id,
			name: tupper.name,
			avatar_url: tupper.avatar_url,
			color: tupper.color,
			font: tupper.font,
		},
	};
	return (
		<TupperPopout message={source}>
			<span
				role="button"
				tabIndex={0}
				className={clsx(markupStyles.mention, markupStyles.interactive)}
				onClick={(event) => event.stopPropagation()}
				onKeyDown={(event) => {
					if (!isKeyboardActivationKey(event.key)) return;
					event.preventDefault();
					event.stopPropagation();
					event.currentTarget.click();
				}}
				data-flx="tupper.mention.button"
			>
				{label}
			</span>
		</TupperPopout>
	);
});
