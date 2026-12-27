// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Sparkcord: screen share sound for systems where PulseAudio itself plays the sound.
// It offers the same three things as the PipeWire module (AudioBridge, DirectAudioCapture
// and a check), built on PulseAudio's own tools, so nothing has to be linked:
//
//   pactl  lists what is playing and tells when that changes
//   parec  records one app's stream (--monitor-stream) without rerouting it
//
// Each matching stream gets its own parec; read() mixes them into one 48 kHz stereo stream.

const {execFile, execFileSync, spawn} = require('node:child_process');
const {readdirSync, readFileSync, readlinkSync} = require('node:fs');
const {basename} = require('node:path');

const RATE = 48_000;
const CHANNELS = 2;
const FRAME_BYTES = CHANNELS * 4;
const CHUNK_FRAMES = RATE / 50;
// A stream joins the mix once it has a little in hand, and is cut back when it runs ahead
// (its clock is the sound card's, ours is the computer's).
const PREBUFFER_FRAMES = CHUNK_FRAMES * 2;
const MAX_BUFFER_FRAMES = CHUNK_FRAMES * 10;
// After a stall (the app was busy), skip ahead instead of catching up on old sound.
const MAX_LATE_FRAMES = CHUNK_FRAMES * 10;
const REFRESH_DELAY_MS = 100;
const RESTART_DELAY_MS = 1_000;
const TOOL_TIMEOUT_MS = 3_000;
const TOOL_ENV = {...process.env, LC_ALL: 'C'};
const PLAYBACK_STREAM = 'Stream/Output/Audio';
const TARGET_OBJECTS_KEY = 'fluxer.target.objects';
const DISPLAY_KEY_PREFIX = 'fluxer.display.';
const OWN_NAMES = new Set(['fluxer', 'fluxer canary', 'sparkcord', 'electron']);
const OWN_NAME_PREFIX = /^fluxer[ \-_.]/i;

function runPactl(args) {
	return execFileSync('pactl', args, {
		env: TOOL_ENV,
		encoding: 'utf8',
		timeout: TOOL_TIMEOUT_MS,
		maxBuffer: 16 * 1024 * 1024,
		stdio: ['ignore', 'pipe', 'ignore'],
	});
}

function runPactlAsync(args) {
	return new Promise((resolve, reject) => {
		execFile(
			'pactl',
			args,
			{env: TOOL_ENV, encoding: 'utf8', timeout: TOOL_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024},
			(error, stdout) => (error ? reject(error) : resolve(stdout)),
		);
	});
}

function parseServerInfo(text) {
	return {
		serverName: /^Server Name: (.*)$/m.exec(text)?.[1].trim() ?? '',
		defaultSink: /^Default Sink: (.*)$/m.exec(text)?.[1].trim() ?? '',
	};
}

// True when a real PulseAudio server plays the sound. PipeWire answers to the same tools
// but says so in its name. The PipeWire daemon can't be the test: some systems (such as
// Ubuntu 22.04) run it for screen video only, next to PulseAudio.
function pulseAudioPlaysSound() {
	try {
		const {serverName} = parseServerInfo(runPactl(['info']));
		if (serverName === '' || /pipewire/i.test(serverName)) return false;
		execFileSync('parec', ['--version'], {env: TOOL_ENV, timeout: TOOL_TIMEOUT_MS, stdio: 'ignore'});
		return true;
	} catch {
		return false;
	}
}

function parsePactlList(text, heading) {
	const items = [];
	let item = null;
	for (const line of text.split('\n')) {
		const start = /^(\S.*) #(\d+)$/.exec(line);
		if (start) {
			item = start[1] === heading ? {index: start[2], fields: {}, props: {}} : null;
			if (item) items.push(item);
			continue;
		}
		if (!item) continue;
		const prop = /^\t\t([\w.-]+) = "(.*)"$/.exec(line);
		if (prop) {
			item.props[prop[1]] = prop[2];
			continue;
		}
		const field = /^\t([A-Z][\w ]*): (.*)$/.exec(line);
		if (field) item.fields[field[1]] = field[2];
	}
	return items;
}

// The same property names PipeWire uses, so the picker and saved choices work with both.
function describePlayback({sinkText, inputText}) {
	const sinks = parsePactlList(sinkText, 'Sink').map(({index, fields, props}) => ({
		...props,
		'media.class': 'Audio/Sink',
		'node.name': fields.Name ?? '',
		'node.description': fields.Description ?? fields.Name ?? '',
		'object.serial': index,
		...(/\bHARDWARE\b/.test(fields.Flags ?? '') ? {'device.id': index} : {'node.virtual': 'true'}),
	}));
	const sinkNames = new Map(sinks.map((sink) => [sink['object.serial'], sink['node.name']]));
	const streams = parsePactlList(inputText, 'Sink Input')
		// PulseAudio's own plumbing (loopback, combined outputs) belongs to no app and would
		// play the same sound twice.
		.filter(({fields}) => fields.Client !== 'n/a')
		.map(({index, fields, props}) => {
			const stream = {
				...props,
				'media.class': PLAYBACK_STREAM,
				'object.serial': index,
				'target.object': sinkNames.get(fields.Sink) ?? '',
			};
			stream['node.name'] ||= props['application.name'] ?? props['media.name'] ?? `stream-${index}`;
			delete stream['device.id'];
			return stream;
		});
	return {sinks, streams};
}

function ownIdentity() {
	const parents = new Map();
	try {
		for (const name of readdirSync('/proc')) {
			if (!/^\d+$/.test(name)) continue;
			try {
				const stat = readFileSync(`/proc/${name}/stat`, 'utf8');
				parents.set(Number(name), Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]));
			} catch {}
		}
	} catch {}
	const pids = new Set([process.pid]);
	for (let grew = true; grew; ) {
		grew = false;
		for (const [pid, parent] of parents) {
			if (pids.has(parent) && !pids.has(pid)) {
				pids.add(pid);
				grew = true;
			}
		}
	}
	const names = new Set(OWN_NAMES);
	try {
		names.add(basename(readlinkSync('/proc/self/exe')).toLowerCase());
	} catch {}
	return {pids: new Set([...pids].map(String)), names};
}

function isOwnStream(stream, identity) {
	if (identity.pids.has(stream['application.process.id'])) return true;
	return ['application.process.binary', 'application.name', 'node.name'].some((key) => {
		const value = stream[key];
		return value !== undefined && (identity.names.has(value.toLowerCase()) || OWN_NAME_PREFIX.test(value));
	});
}

function matchesPattern(stream, pattern) {
	return Object.entries(pattern).every(([key, value]) => {
		if (key.startsWith(DISPLAY_KEY_PREFIX)) return true;
		if (key === TARGET_OBJECTS_KEY) {
			return stream['target.object'] !== '' && value.split('\n').includes(stream['target.object']);
		}
		return stream[key] === value;
	});
}

// Mirrors should_route_node in src/routing.rs.
function shouldCapture(stream, rule, defaultSink, identity) {
	const matchesAny = (patterns) => (patterns ?? []).some((pattern) => matchesPattern(stream, pattern));
	if (isOwnStream(stream, identity) || matchesAny(rule.exclude)) return false;
	if (rule.include?.length > 0) return matchesAny(rule.include);
	if (!rule.onlySpeakers) return false;
	return !rule.onlyDefaultSpeakers || defaultSink === '' || stream['target.object'] === defaultSink;
}

class StreamRecorder {
	constructor(index, onExit) {
		this.chunks = [];
		this.frames = 0;
		this.rest = Buffer.alloc(0);
		this.playing = false;
		this.process = spawn(
			'parec',
			[
				'--raw',
				'--format=float32le',
				`--rate=${RATE}`,
				`--channels=${CHANNELS}`,
				'--latency-msec=20',
				'--client-name=Sparkcord',
				`--monitor-stream=${index}`,
			],
			{env: TOOL_ENV, stdio: ['ignore', 'pipe', 'ignore']},
		);
		this.process.stdout.on('data', (data) => this.push(data));
		let exited = false;
		const exit = () => {
			if (exited) return;
			exited = true;
			onExit();
		};
		this.process.once('error', exit);
		this.process.once('exit', exit);
	}

	push(data) {
		const bytes = this.rest.length > 0 ? Buffer.concat([this.rest, data]) : data;
		const whole = bytes.length - (bytes.length % FRAME_BYTES);
		this.rest = Buffer.from(bytes.subarray(whole));
		if (whole === 0) return;
		// A copy, because a pipe's chunk needn't start at a multiple of four.
		const samples = new Float32Array(whole / 4);
		Buffer.from(samples.buffer).set(bytes.subarray(0, whole));
		this.chunks.push({samples, at: 0});
		this.frames += whole / FRAME_BYTES;
		if (this.frames > MAX_BUFFER_FRAMES) this.take(this.frames - PREBUFFER_FRAMES, null);
	}

	take(frames, out) {
		let done = 0;
		const wanted = frames * CHANNELS;
		while (done < wanted && this.chunks.length > 0) {
			const chunk = this.chunks[0];
			const count = Math.min(wanted - done, chunk.samples.length - chunk.at);
			if (out) {
				for (let i = 0; i < count; i++) out[done + i] += chunk.samples[chunk.at + i];
			}
			chunk.at += count;
			done += count;
			if (chunk.at === chunk.samples.length) this.chunks.shift();
		}
		this.frames -= done / CHANNELS;
	}

	mixInto(out, frames) {
		if (!this.playing && this.frames < PREBUFFER_FRAMES) return;
		this.playing = this.frames >= frames;
		this.take(frames, out);
	}

	stop() {
		this.process.stdout.destroy();
		this.process.kill();
	}
}

class PulseDirectCapture {
	constructor() {
		this.rule = null;
		this.recorders = new Map();
		this.watcher = null;
		this.timers = new Set();
		this.refreshPending = false;
		this.refreshing = false;
		this.startedAt = 0;
		this.framesRead = 0;
		this.onLifecycle = null;
	}

	setLifecycleCallback(callback) {
		this.onLifecycle = callback;
	}

	start(rule) {
		this.stopAll();
		this.rule = rule;
		this.startedAt = performance.now();
		this.framesRead = 0;
		this.watch();
		this.scheduleRefresh(0);
		return true;
	}

	setRule(rule) {
		if (!this.rule) return false;
		this.rule = rule;
		this.scheduleRefresh(0);
		return true;
	}

	stop() {
		this.stopAll();
	}

	stopAll() {
		this.rule = null;
		for (const timer of this.timers) clearTimeout(timer);
		this.timers.clear();
		this.refreshPending = false;
		const watcher = this.watcher;
		this.watcher = null;
		watcher?.kill();
		for (const recorder of this.recorders.values()) recorder.stop();
		this.recorders.clear();
	}

	later(ms, action) {
		const timer = setTimeout(() => {
			this.timers.delete(timer);
			action();
		}, ms);
		timer.unref();
		this.timers.add(timer);
	}

	watch() {
		const watcher = spawn('pactl', ['subscribe'], {env: TOOL_ENV, stdio: ['ignore', 'pipe', 'ignore']});
		this.watcher = watcher;
		watcher.stdout.setEncoding('utf8');
		watcher.stdout.on('data', (text) => {
			if (/ on (sink-input|sink|server)\b/.test(text)) this.scheduleRefresh(REFRESH_DELAY_MS);
		});
		const gone = () => {
			// The sound server restarted: try again until it is back.
			if (this.watcher !== watcher) return;
			this.watcher = null;
			this.later(RESTART_DELAY_MS, () => {
				this.watch();
				this.scheduleRefresh(0);
			});
		};
		watcher.once('error', gone);
		watcher.once('exit', gone);
	}

	scheduleRefresh(ms) {
		if (!this.rule || this.refreshPending) return;
		this.refreshPending = true;
		this.later(ms, () => {
			if (this.refreshing) {
				this.refreshPending = false;
				this.scheduleRefresh(REFRESH_DELAY_MS);
				return;
			}
			this.refreshPending = false;
			void this.refresh();
		});
	}

	async refresh() {
		this.refreshing = true;
		try {
			const [info, sinkText, inputText] = await Promise.all([
				runPactlAsync(['info']),
				runPactlAsync(['list', 'sinks']),
				runPactlAsync(['list', 'sink-inputs']),
			]);
			if (!this.rule) return;
			const {defaultSink} = parseServerInfo(info);
			const identity = ownIdentity();
			const wanted = new Set(
				describePlayback({sinkText, inputText})
					.streams.filter((stream) => shouldCapture(stream, this.rule, defaultSink, identity))
					.map((stream) => stream['object.serial']),
			);
			for (const [index, recorder] of this.recorders) {
				if (wanted.has(index)) continue;
				this.recorders.delete(index);
				recorder.stop();
			}
			for (const index of wanted) {
				if (!this.recorders.has(index)) this.record(index);
			}
		} catch {
			// The server is away; watch() asks again once it is back.
		} finally {
			this.refreshing = false;
		}
	}

	record(index) {
		const recorder = new StreamRecorder(index, () => {
			// PulseAudio ends the recording when its app stops or moves to other speakers.
			if (this.recorders.get(index) !== recorder) return;
			this.recorders.delete(index);
			this.scheduleRefresh(RESTART_DELAY_MS);
		});
		this.recorders.set(index, recorder);
	}

	read() {
		if (!this.rule) return null;
		const due = Math.floor(((performance.now() - this.startedAt) * RATE) / 1000);
		if (due - this.framesRead > MAX_LATE_FRAMES) this.framesRead = due - CHUNK_FRAMES;
		if (due - this.framesRead < CHUNK_FRAMES) return null;
		const samples = new Float32Array(CHUNK_FRAMES * CHANNELS);
		for (const recorder of this.recorders.values()) recorder.mixInto(samples, CHUNK_FRAMES);
		for (let i = 0; i < samples.length; i++) samples[i] = Math.max(-1, Math.min(1, samples[i]));
		const timestampUs = Math.round(this.startedAt * 1000 + (this.framesRead / RATE) * 1_000_000);
		this.framesRead += CHUNK_FRAMES;
		return {samples: samples.buffer, sampleRate: RATE, channels: CHANNELS, timestampUs};
	}
}

class PulseAudioBridge {
	inventory(fields) {
		const {sinks, streams} = describePlayback({
			sinkText: runPactl(['list', 'sinks']),
			inputText: runPactl(['list', 'sink-inputs']),
		});
		const nodes = [...streams, ...sinks];
		if (!fields || fields.length === 0) return nodes;
		return nodes.map((node) =>
			Object.fromEntries(fields.filter((field) => node[field] !== undefined).map((field) => [field, node[field]])),
		);
	}

	apply() {
		return false;
	}

	release() {}

	backend() {
		return 'pulseaudio';
	}
}

module.exports = {PulseAudioBridge, PulseDirectCapture, pulseAudioPlaysSound};
