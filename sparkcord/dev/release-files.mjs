// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Writes the two small files that go next to the desktop app's downloads on the download
// page (see desktop.sh --package and sparkcord/DOWNLOAD_PAGE.md):
//
//   latest.json  what installed apps read to learn about a newer version
//   index.html   the download page itself (sparkcord/download-page/index.html)
//
// Usage: node sparkcord/dev/release-files.mjs <release dir> <version>
// Lists whichever of this version's downloads are in the folder (Windows zip, Linux
// AppImage, Linux tar.gz), so builds made on two computers can be put together.
// SPARKCORD_RELEASE_NOTES sets the short text shown in the app's update notice.

import {createHash} from 'node:crypto';
import {copyFileSync, existsSync, readFileSync, statSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const [releaseDir, version] = process.argv.slice(2);
if (!releaseDir || !version) {
	console.error('Usage: node release-files.mjs <release dir> <version>');
	process.exit(1);
}

function download(file) {
	const path = join(releaseDir, file);
	if (!existsSync(path)) return undefined;
	return {
		file,
		size: statSync(path).size,
		sha256: createHash('sha256').update(readFileSync(path)).digest('hex'),
	};
}

const windows = download(`Sparkcord-${version}-win-x64.zip`);
const linuxAppImage = download(`Sparkcord-${version}-linux-x64.AppImage`);
const linux = download(`Sparkcord-${version}-linux-x64.tar.gz`);
if (!windows && !linuxAppImage && !linux) {
	console.error(`No Sparkcord ${version} download found in ${releaseDir}`);
	process.exit(1);
}

const latest = {
	version,
	notes: process.env.SPARKCORD_RELEASE_NOTES || '',
	...(windows ? {windows} : {}),
	...(linuxAppImage ? {linuxAppImage} : {}),
	...(linux ? {linux} : {}),
	date: new Date().toISOString().slice(0, 10),
};
writeFileSync(join(releaseDir, 'latest.json'), `${JSON.stringify(latest, null, '\t')}\n`);

const page = join(dirname(fileURLToPath(import.meta.url)), '..', 'download-page', 'index.html');
copyFileSync(page, join(releaseDir, 'index.html'));
console.log(`Wrote latest.json (version ${version}) and index.html to ${releaseDir}`);
