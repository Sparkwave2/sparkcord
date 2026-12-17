// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Sparkcord: the country and location fields in profile settings. Both optional. The
// country saves when picked, the location when you leave the field.

import {countryName, FlagImage, type Place, setCachedPlace} from '@app/features/profile_place/ProfilePlace';
import styles from '@app/features/profile_place/ProfilePlace.module.css';
import {http} from '@app/features/platform/transport/RestTransport';
import {Combobox, type ComboboxOption} from '@app/features/ui/components/form/FormCombobox';
import {Input} from '@app/features/ui/components/form/FormInput';
import {COUNTRY_CODES, PROFILE_LOCATION_MAX} from '@fluxer/constants/src/Countries';
import {useLingui} from '@lingui/react/macro';
import {useCallback, useEffect, useMemo, useRef, useState} from 'react';

export function ProfilePlaceSettings({userId, disabled}: {userId: string; disabled?: boolean}) {
	const {i18n, t} = useLingui();
	const [place, setPlace] = useState<Place | null>(null);
	const [location, setLocation] = useState('');
	const [error, setError] = useState(false);
	const saved = useRef<Place>({country: null, location: null});

	useEffect(() => {
		let cancelled = false;
		http
			.get<Place>('/users/@me/place')
			.then((res) => {
				if (cancelled) return;
				saved.current = res.body;
				setPlace(res.body);
				setLocation(res.body.location ?? '');
			})
			.catch(() => {});
		return () => {
			cancelled = true;
		};
	}, []);

	const save = useCallback(
		async (next: Place) => {
			setPlace(next);
			setError(false);
			try {
				const res = await http.put<Place>('/users/@me/place', {body: next});
				saved.current = res.body;
				setPlace(res.body);
				setCachedPlace(userId, res.body);
			} catch {
				setPlace(saved.current);
				setError(true);
			}
		},
		[userId],
	);

	const options = useMemo<Array<ComboboxOption<string>>>(
		() => [
			{value: '', label: t`None`},
			...COUNTRY_CODES.map((code) => ({value: code, label: countryName(code, i18n.locale)})).sort((a, b) =>
				a.label.localeCompare(b.label, i18n.locale),
			),
		],
		[i18n.locale, t],
	);

	const current = place ?? saved.current;
	const commitLocation = () => {
		const text = location.trim() || null;
		if (text !== (saved.current.location ?? null)) void save({country: current.country, location: text});
	};

	return (
		<div className={styles.settings}>
			<Combobox<string>
				label={t`Country`}
				placeholder={t`Search countries`}
				value={current.country ?? ''}
				options={options}
				disabled={disabled || place === null}
				onChange={(code) => void save({country: code || null, location: saved.current.location})}
				renderOption={(option) => (
					<span className={styles.option}>
						{option.value && <FlagImage code={option.value} />}
						{option.label}
					</span>
				)}
				renderValue={(option) =>
					option ? (
						<span className={styles.option}>
							{option.value && <FlagImage code={option.value} />}
							{option.label}
						</span>
					) : null
				}
			/>
			<Input
				label={t`Location`}
				placeholder={t`A city, a region, anything`}
				maxLength={PROFILE_LOCATION_MAX}
				value={location}
				disabled={disabled || place === null}
				onChange={(event) => setLocation(event.target.value)}
				onBlur={commitLocation}
				onKeyDown={(event) => {
					if (event.key === 'Enter') {
						event.preventDefault();
						commitLocation();
					}
				}}
			/>
			{error && <p className={styles.error}>{t`Couldn't save your country and location. Try again.`}</p>}
		</div>
	);
}
