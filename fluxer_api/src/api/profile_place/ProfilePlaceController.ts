// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Sparkcord: the country and location people can put on their profile, both optional.
// Kept in the KV store as one small value per user. Clients look them up in batches for
// the profiles and names they show, like name fonts.

import type {UserID} from '@app/api/BrandedTypes';
import {DefaultUserOnly, LoginRequired} from '@app/api/middleware/AuthMiddleware';
import {RateLimitMiddleware} from '@app/api/middleware/RateLimitMiddleware';
import {OpenAPI} from '@app/api/middleware/ResponseTypeMiddleware';
import {getKVClient} from '@app/api/middleware/ServiceRegistry';
import {RateLimitConfigs} from '@app/api/RateLimitConfig';
import type {HonoApp} from '@app/api/types/HonoEnv';
import {Validator} from '@app/api/Validator';
import {isCountryCode, PROFILE_LOCATION_MAX} from '@fluxer/constants/src/Countries';
import {SnowflakeType} from '@fluxer/schema/src/primitives/SchemaPrimitives';
import {z} from 'zod';

const MAX_LOOKUP = 100;
const placeKey = (userId: string) => `sparkcord:place:${userId}`;

const Place = z.object({
	country: z.string().nullable().describe('ISO 3166 two-letter country code, or null'),
	location: z.string().nullable().describe('Free text, such as a city, or null'),
});
type Place = z.infer<typeof Place>;

const EMPTY: Place = {country: null, location: null};

function parsePlace(raw: string | null | undefined): Place {
	if (!raw) return EMPTY;
	try {
		const value = JSON.parse(raw) as Partial<Place>;
		return {
			country: typeof value.country === 'string' && isCountryCode(value.country) ? value.country : null,
			location: typeof value.location === 'string' && value.location ? value.location : null,
		};
	} catch {
		return EMPTY;
	}
}

async function placeOf(userId: UserID): Promise<Place> {
	return parsePlace(await getKVClient().get(placeKey(userId.toString())));
}

const LookupRequest = z.object({user_ids: z.array(SnowflakeType).min(1).max(MAX_LOOKUP)});
const LookupResponse = z.object({places: z.record(z.string(), Place).describe('Country and location per user id')});
const SetRequest = z.object({
	country: z
		.string()
		.length(2)
		.toUpperCase()
		.refine(isCountryCode, 'Unknown country.')
		.nullable()
		.describe('Country code, or null to show none'),
	location: z.string().trim().max(PROFILE_LOCATION_MAX).nullable().describe('Location, or null to show none'),
});

const security: Array<'bearerToken' | 'sessionToken'> = ['bearerToken', 'sessionToken'];
const tags = ['Profile places'];

export function ProfilePlaceController(app: HonoApp) {
	app.post(
		'/profile-places/lookup',
		RateLimitMiddleware(RateLimitConfigs.NAME_FONT_READ),
		LoginRequired,
		Validator('json', LookupRequest),
		OpenAPI({
			operationId: 'lookup_profile_places',
			summary: 'Look up countries and locations',
			responseSchema: LookupResponse,
			statusCode: 200,
			security,
			tags,
			description: 'Returns the country and location each user shows on their profile.',
		}),
		async (ctx) => {
			const unique = [...new Set(ctx.req.valid('json').user_ids.map(String))];
			const values = await getKVClient().mget(...unique.map(placeKey));
			return ctx.json({places: Object.fromEntries(unique.map((id, index) => [id, parsePlace(values[index])]))});
		},
	);

	app.get(
		'/users/@me/place',
		RateLimitMiddleware(RateLimitConfigs.NAME_FONT_READ),
		LoginRequired,
		DefaultUserOnly,
		OpenAPI({
			operationId: 'get_my_profile_place',
			summary: 'Get my country and location',
			responseSchema: Place,
			statusCode: 200,
			security,
			tags,
			description: 'The country and location on your profile.',
		}),
		async (ctx) => ctx.json(await placeOf(ctx.get('user').id)),
	);

	app.put(
		'/users/@me/place',
		RateLimitMiddleware(RateLimitConfigs.NAME_FONT_WRITE),
		LoginRequired,
		DefaultUserOnly,
		Validator('json', SetRequest),
		OpenAPI({
			operationId: 'set_my_profile_place',
			summary: 'Set my country and location',
			responseSchema: Place,
			statusCode: 200,
			security,
			tags,
			description: 'Sets the country and location on your profile. Null leaves them out.',
		}),
		async (ctx) => {
			const {country, location} = ctx.req.valid('json');
			const place: Place = {country, location: location || null};
			const key = placeKey(ctx.get('user').id.toString());
			if (!place.country && !place.location) await getKVClient().del(key);
			else await getKVClient().set(key, JSON.stringify(place));
			return ctx.json(place);
		},
	);
}
