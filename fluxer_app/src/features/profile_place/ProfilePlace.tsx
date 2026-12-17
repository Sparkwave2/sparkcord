// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Sparkcord: the country and location people put on their profile. A small cache filled
// by batched lookups (like name fonts), <CountryFlag> (the flag, with the country's name
// when hovered) and <ProfilePlace> (flag, country and location, for profiles).

import {getEmojiURL} from '@app/features/expressions/utils/EmojiUtils';
import styles from '@app/features/profile_place/ProfilePlace.module.css';
import SparkcordPrefs from '@app/features/sparkcord_prefs/SparkcordPrefs';
import {Tooltip} from '@app/features/ui/tooltip/Tooltip';
import {countryFlagEmoji} from '@fluxer/constants/src/Countries';
import {useLingui} from '@lingui/react/macro';
import {observer} from 'mobx-react-lite';
import {useEffect, useSyncExternalStore} from 'react';

export interface Place {
	country: string | null;
	location: string | null;
}

const STALE_AFTER_MS = 120_000;
const BATCH_DELAY_MS = 40;
const MAX_BATCH = 100;
const NONE: Place = {country: null, location: null};

const cache = new Map<string, {place: Place; at: number}>();
const queued = new Set<string>();
const inflight = new Set<string>();
const listeners = new Set<() => void>();
let flushTimer: ReturnType<typeof setTimeout> | null = null;

function emit(): void {
	for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

async function flush(): Promise<void> {
	flushTimer = null;
	const ids = [...queued];
	queued.clear();
	const {http} = await import('@app/features/platform/transport/RestTransport');
	for (let i = 0; i < ids.length; i += MAX_BATCH) {
		const chunk = ids.slice(i, i + MAX_BATCH);
		try {
			const res = await http.post<{places: Record<string, Place>}>('/profile-places/lookup', {
				body: {user_ids: chunk},
			});
			const now = Date.now();
			for (const id of chunk) cache.set(id, {place: res.body.places[id] ?? NONE, at: now});
		} catch {
			// Try again a while later, not in a tight loop.
			const at = Date.now() - STALE_AFTER_MS / 2;
			for (const id of chunk) if (!cache.has(id)) cache.set(id, {place: NONE, at});
		} finally {
			for (const id of chunk) inflight.delete(id);
		}
	}
	emit();
}

function request(userId: string): void {
	const entry = cache.get(userId);
	if ((entry && Date.now() - entry.at < STALE_AFTER_MS) || inflight.has(userId)) return;
	inflight.add(userId);
	queued.add(userId);
	flushTimer ??= setTimeout(() => void flush(), BATCH_DELAY_MS);
}

/** After you change yours: shows the new one straight away. */
export function setCachedPlace(userId: string, place: Place): void {
	cache.set(userId, {place, at: Date.now()});
	emit();
}

export function usePlace(userId: string | null | undefined): Place {
	const place = useSyncExternalStore(subscribe, () => (userId ? (cache.get(userId)?.place ?? NONE) : NONE));
	useEffect(() => {
		if (userId) request(userId);
	}, [userId]);
	return place;
}

let names: Intl.DisplayNames | null = null;
let namesLocale = '';

/** The country's name in the reader's language. */
export function countryName(code: string, locale: string): string {
	if (!names || namesLocale !== locale) {
		try {
			names = new Intl.DisplayNames([locale, 'en'], {type: 'region'});
		} catch {
			names = new Intl.DisplayNames(['en'], {type: 'region'});
		}
		namesLocale = locale;
	}
	return names.of(code) ?? code;
}

/** Drawn as a picture, since Windows has no flag emojis. */
export function FlagImage({code, className}: {code: string; className?: string}) {
	const emoji = countryFlagEmoji(code);
	const url = getEmojiURL(emoji);
	return url ? (
		<img src={url} alt={emoji} className={className ?? styles.flag} draggable={false} />
	) : (
		<span className={className ?? styles.flag}>{emoji}</span>
	);
}

export function CountryFlag({code}: {code: string}) {
	const {i18n} = useLingui();
	const name = countryName(code, i18n.locale);
	return (
		<Tooltip text={name}>
			<span className={styles.flagWrap} role="img" aria-label={name}>
				<FlagImage code={code} />
			</span>
		</Tooltip>
	);
}

/** The flag after someone's name in chat and the member list, if the viewer turned that on. */
export const NameFlag = observer(function NameFlag({userId}: {userId: string | null | undefined}) {
	const enabled = SparkcordPrefs.get('showCountryFlags');
	const place = usePlace(enabled ? userId : null);
	if (!enabled || !place.country) return null;
	return (
		<span className={styles.nameFlag}>
			<CountryFlag code={place.country} />
		</span>
	);
});

/** Country and location, for profile cards and the full profile. */
export function ProfilePlace({userId, className}: {userId: string; className?: string}) {
	const {i18n, t} = useLingui();
	const {country, location} = usePlace(userId);
	if (!country && !location) return null;
	return (
		<div className={className ?? styles.place}>
			<span className={styles.srOnly}>{t`Location:`} </span>
			{country && (
				<span className={styles.country}>
					<CountryFlag code={country} />
					<span>{countryName(country, i18n.locale)}</span>
				</span>
			)}
			{location && <span className={styles.location}>{location}</span>}
		</div>
	);
}
