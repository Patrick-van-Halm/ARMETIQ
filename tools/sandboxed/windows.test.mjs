import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
	copyFileSync,
	linkSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { createConnection, createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const runner = fileURLToPath(
	new URL("./target/debug/armetiq-sandboxed.exe", import.meta.url),
);
const skip = process.platform !== "win32";
const timeout = 15_000;

function attempt(t) {
	const temp = mkdtempSync(path.join(os.tmpdir(), "armetiq-sandboxed-"));
	t.after(async () => {
		const end = Date.now() + 5000;
		for (;;) {
			try {
				rmSync(temp, { recursive: true, force: true });
				return;
			} catch (error) {
				if (Date.now() >= end || !["EPERM", "EBUSY", "ENOTEMPTY"].includes(error.code)) throw error;
				await sleep(50);
			}
		}
	});
	const root = path.join(temp, "attempt with spaces");
	mkdirSync(root);
	const node = path.join(root, "node.exe");
	copyFileSync(process.execPath, node);
	const sibling = path.join(temp, "private.txt");
	writeFileSync(sibling, "private");
	const env = {
		SystemRoot: process.env.SystemRoot,
		USERPROFILE: root,
		LOCALAPPDATA: root,
		APPDATA: root,
		TEMP: root,
		TMP: root,
		PATH: root,
		SANDBOX_TEST_VALUE: "child environment",
	};
	return { root, node, sibling, options: { cwd: root, env, windowsHide: true } };
}

test("capability-free worker and its child use the private attempt, not its sibling", { skip, timeout }, async (t) => {
	const { root, node, sibling, options } = attempt(t);
	const listener = createServer((socket) => socket.destroy());
	t.after(() => listener.close());
	listener.listen(0, "127.0.0.1");
	await once(listener, "listening");
	const port = listener.address().port;
	const baseline = createConnection(port, "127.0.0.1");
	await once(baseline, "connect");
	baseline.destroy();
	const worker = `
		const assert = require('node:assert/strict');
		const fs = require('node:fs');
		const [sibling] = process.argv.slice(1);
		fs.writeFileSync('nested.txt', 'nested');
		const denied = ({ code }) => code === 'EPERM' || code === 'EACCES';
		assert.throws(() => fs.readFileSync(sibling), denied);
		assert.throws(() => fs.writeFileSync(sibling, 'changed'), denied);
	`;
	const probe = `
		const assert = require('node:assert/strict');
		const fs = require('node:fs');
		const { spawnSync } = require('node:child_process');
		const [node, sibling, worker, port, ...literal] = process.argv.slice(1);
		const denied = ({ code }) => code === 'EPERM' || code === 'EACCES';
		fs.writeFileSync('staged.txt', 'updated');
		assert.throws(() => fs.readFileSync(sibling), denied);
		assert.throws(() => fs.writeFileSync(sibling, 'changed'), denied);
		const nested = spawnSync(node, ['-e', worker, sibling], { stdio: 'inherit', timeout: 5000 });
		assert.equal(nested.status, 0, String(nested.error));
		assert.equal(process.env.SANDBOX_TEST_VALUE, 'child environment');
		const socket = require('node:net').connect(Number(port), '127.0.0.1');
		socket.setTimeout(3000, () => { throw Error('loopback denial was not decisive'); });
		socket.on('connect', () => { throw Error('sandbox was able to reach host loopback'); });
		socket.on('error', (error) => {
			assert.ok(denied(error) || error.code === 'ETIMEDOUT', String(error));
			process.stdout.write(JSON.stringify(literal) + '\\n');
			process.stdout.write(fs.readFileSync(0));
			process.stderr.write('child diagnostic');
			process.exitCode = 37;
		});
	`;
	const literal = ["", 'two words "quoted"', "ends in a slash\\", "héllo"];
	const staged = path.join(root, "staged.txt");
	writeFileSync(staged, "before");
	const input = Buffer.from([0, 0x80, 0xff, 13, 10]);
	const launched = spawnSync(runner, [root, node, "-e", probe, node, sibling, worker, String(port), ...literal], {
		...options,
		input,
		timeout,
	});
	assert.equal(launched.status, 37, `${launched.error ?? ""}\n${launched.stderr}`);
	assert.deepEqual(launched.stdout, Buffer.concat([Buffer.from(`${JSON.stringify(literal)}\n`), input]));
	assert.equal(launched.stderr.toString(), "child diagnostic");
	assert.equal(readFileSync(staged, "utf8"), "updated");
	assert.equal(readFileSync(path.join(root, "nested.txt"), "utf8"), "nested");
	assert.equal(readFileSync(sibling, "utf8"), "private");
});

test("a reparse root or multiply linked staged file is rejected before execution", { skip, timeout }, (t) => {
	const { root, node, sibling, options } = attempt(t);
	const junction = path.join(path.dirname(root), "junction");
	symlinkSync(root, junction, "junction");
	const run = (requestedRoot) => spawnSync(runner, [requestedRoot, node, "-e", "throw Error('must not start')"], {
		...options,
		encoding: "utf8",
		timeout,
	});
	let result = run(junction);
	assert.equal(result.status, 125, String(result.error ?? result.stderr));
	assert.match(result.stderr, /reparse points are not allowed/);
	linkSync(sibling, path.join(root, "linked.txt"));
	result = run(root);
	assert.equal(result.status, 125, String(result.error ?? result.stderr));
	assert.match(result.stderr, /multiply linked file/);
});

test("stopping the launcher's parent ends its detached descendant", { skip, timeout }, async (t) => {
	const { root, node, options } = attempt(t);
	const probe = `
		const child = require('node:child_process').spawn(process.execPath,
			['-e', 'setInterval(() => {}, 1e4)'], { detached: true, stdio: 'ignore' });
		child.on('spawn', () => console.log(process.pid + ' ' + child.pid));
		setInterval(() => {}, 1e4);
	`;
	const intermediary = `
		const [runner, ...args] = process.argv.slice(1);
		const child = require('node:child_process').spawn(runner, args, { windowsHide: true });
		require('node:readline').createInterface({ input: child.stdout }).on('line',
			line => console.log(child.pid + ' ' + line));
		child.stderr.pipe(process.stderr);
	`;
	const parent = spawn(process.execPath, ["-e", intermediary, runner, root, node, "-e", probe], options);
	t.after(() => parent.kill());
	let errors = "";
	parent.stderr.on("data", (chunk) => { errors += chunk; });
	const lines = createInterface({ input: parent.stdout });
	const ready = await Promise.race([
		once(lines, "line", { signal: t.signal }).then(([line]) => line),
		once(parent, "close", { signal: t.signal }).then(([code]) => { throw Error(`parent closed (${code}): ${errors}`); }),
	]);
	assert.match(ready, /^\d+ \d+ \d+$/);
	const pids = ready.split(" ").map(Number);
	for (const pid of pids) process.kill(pid, 0);
	lines.close();
	const closed = once(parent, "close");
	assert.ok(parent.kill());
	await closed;
	for (const pid of pids) {
		for (;;) {
			try {
				process.kill(pid, 0);
			} catch (error) {
				assert.equal(error.code, "ESRCH");
				break;
			}
			await sleep(25, undefined, { signal: t.signal });
		}
	}
});
