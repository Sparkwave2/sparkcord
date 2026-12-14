// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Sparkcord: a person's name the way it looks in a community: role colour, role name style
// and chosen font. For places outside messages and the member list (profiles, voice, lists),
// which draw these themselves. Outside a community only the font applies.

import GuildMembers from '@app/features/member/state/GuildMembers';
import {NameFont} from '@app/features/name_font/NameFont';
import {StyledName} from '@app/features/role_style/RoleNameStyle';
import {observer} from 'mobx-react-lite';

export const MemberName = observer(function MemberName({
	userId,
	guildId,
	children,
}: {
	userId: string | null | undefined;
	guildId: string | null | undefined;
	children: string;
}) {
	const member = userId && guildId ? GuildMembers.getMember(guildId, userId) : undefined;
	const color = member?.getColorString();
	const name = (
		<NameFont userId={userId} guildId={guildId ?? null}>
			<StyledName nameStyle={member?.getNameStyle()}>{children}</StyledName>
		</NameFont>
	);
	return color ? <span style={{color}}>{name}</span> : name;
});
