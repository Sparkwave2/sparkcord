// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Back to the home screen, for Sparkcord's own pages on a phone: the community list that
// leads to them on a computer isn't on screen there.

import {Routes} from '@app/app/Routes';
import styles from '@app/features/app/components/layout/MobileBackButton.module.css';
import * as RouterUtils from '@app/features/navigation/utils/RouterUtils';
import {ArrowLeftIcon} from '@app/features/ui/icons/DirectionalIcons';
import MobileLayout from '@app/features/ui/state/MobileLayout';
import {useLingui} from '@lingui/react/macro';
import {observer} from 'mobx-react-lite';

export const MobileBackButton = observer(function MobileBackButton() {
	const {t} = useLingui();
	if (!MobileLayout.enabled) return null;
	return (
		<button
			type="button"
			className={styles.button}
			aria-label={t`Back`}
			onClick={() => RouterUtils.transitionTo(Routes.ME)}
		>
			<ArrowLeftIcon weight="bold" />
		</button>
	);
});
