// SPDX-License-Identifier: AGPL-3.0-or-later

import type {ValueOf} from '@fluxer/constants/src/ValueOf';

import {ParserFlags as BaseParserFlags} from '@fluxer/markdown_parser/ts/ParserFlags';

export {TimestampStyle} from '@fluxer/date_utils/src/DateTimestampStyle';

// Sparkcord: ALLOW_EXTENDED (tables of contents, footnotes, maths...) is only understood by
// this app's parser build, so it is added here and not in the shared flags the server uses.
export const ParserFlags = {...BaseParserFlags, ALLOW_EXTENDED: 1 << 17} as const;

export type ParserFlags = ValueOf<typeof ParserFlags>;

export const NodeType = {
	Text: 'Text',
	Blockquote: 'Blockquote',
	Strong: 'Strong',
	Emphasis: 'Emphasis',
	Underline: 'Underline',
	Strikethrough: 'Strikethrough',
	Spoiler: 'Spoiler',
	Heading: 'Heading',
	Subtext: 'Subtext',
	List: 'List',
	CodeBlock: 'CodeBlock',
	InlineCode: 'InlineCode',
	Sequence: 'Sequence',
	Link: 'Link',
	Mention: 'Mention',
	Timestamp: 'Timestamp',
	Emoji: 'Emoji',
	Table: 'Table',
	TableRow: 'TableRow',
	TableCell: 'TableCell',
	Alert: 'Alert',
	Rule: 'Rule',
	Highlight: 'Highlight',
	Superscript: 'Superscript',
	Subscript: 'Subscript',
	Math: 'Math',
	Image: 'Image',
	TaskMarker: 'TaskMarker',
	FootnoteRef: 'FootnoteRef',
	FootnoteDefinition: 'FootnoteDefinition',
	Footnotes: 'Footnotes',
} as const;

export type NodeType = ValueOf<typeof NodeType>;

export const AlertType = {
	Note: 'Note',
	Tip: 'Tip',
	Important: 'Important',
	Warning: 'Warning',
	Caution: 'Caution',
} as const;

export type AlertType = ValueOf<typeof AlertType>;

export const TableAlignment = {
	Left: 'Left',
	Center: 'Center',
	Right: 'Right',
	None: 'None',
} as const;

export type TableAlignment = ValueOf<typeof TableAlignment>;

export const GuildNavKind = {
	Roles: 'Roles',
} as const;

export type GuildNavKind = ValueOf<typeof GuildNavKind>;

export const MentionKind = {
	User: 'User',
	Channel: 'Channel',
	Role: 'Role',
	Command: 'Command',
	GuildNavigation: 'GuildNavigation',
	Everyone: 'Everyone',
	Here: 'Here',
} as const;

export type MentionKind = ValueOf<typeof MentionKind>;

export const EmojiKind = {
	Standard: 'Standard',
	Custom: 'Custom',
} as const;

export type EmojiKind = ValueOf<typeof EmojiKind>;
