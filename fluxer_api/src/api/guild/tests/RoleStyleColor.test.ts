// SPDX-License-Identifier: AGPL-3.0-or-later

import {effectiveRoleColor, roleStyleStandInColor} from '@fluxer/constants/src/RoleStyleColor';
import {describe, expect, it} from 'vitest';

describe('role style stand-in colour', () => {
	it("keeps the role's own colour", () => {
		expect(effectiveRoleColor(0x123456, {type: 'rainbow'}, '1')).toBe(0x123456);
	});
	it('stays colourless without a multi-colour style', () => {
		expect(effectiveRoleColor(0, null, '1')).toBe(0);
		expect(effectiveRoleColor(0, {type: 'solid', colors: []}, '1')).toBe(0);
	});
	it('prefers the colour the managers picked', () => {
		expect(effectiveRoleColor(0, {type: 'gradient', colors: [1, 2], simple_color: 0xabcdef}, '1')).toBe(0xabcdef);
	});
	it('mixes neighbouring colours', () => {
		expect(roleStyleStandInColor({type: 'gradient', colors: [0xff0000, 0xff8000]}, '1')).toBe(0xff4000);
	});
	it('picks a vivid colour when the mix would be grey', () => {
		expect(roleStyleStandInColor({type: 'alternating', colors: [0xff0000, 0x00ffff]}, '1')).toBe(0xff0000);
	});
	it('gives each rainbow role a steady colour of its own', () => {
		const color = roleStyleStandInColor({type: 'rainbow'}, '42');
		expect(color).toBe(roleStyleStandInColor({type: 'rainbow'}, '42'));
		expect(color).not.toBe(roleStyleStandInColor({type: 'rainbow'}, '43'));
	});
});
