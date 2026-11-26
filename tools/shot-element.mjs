/**
 * shot-element.mjs — screenshots a single element of a page via the Chrome
 * DevTools Protocol.
 *   node tools/shot-element.mjs <url> <selector> <out.png> [width] [height]
 */
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import fs from 'node:fs';

const [url, selector, out, width = '1280', height = '900'] = process.argv.slice(2);
const PORT = 9334;

const chrome = spawn('google-chrome', [
	'--headless=new', '--disable-gpu', '--no-sandbox', '--hide-scrollbars',
	'--user-data-dir=/tmp/chrome-shot-profile',
	`--remote-debugging-port=${PORT}`, 'about:blank',
], { stdio: 'ignore' });

const cleanup = () => { try { chrome.kill('SIGKILL'); } catch {} };
process.on('exit', cleanup);

for (let i = 0; i < 60; i++) {
	try { if ((await fetch(`http://127.0.0.1:${PORT}/json/version`)).ok) break; } catch {}
	await sleep(250);
}

const targets = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const page = targets.find((t) => t.type === 'page');
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r, { once: true }));

let id = 0;
const pending = new Map();
ws.addEventListener('message', (e) => {
	const m = JSON.parse(e.data);
	if (m.id && pending.has(m.id)) {
		const { resolve, reject } = pending.get(m.id);
		pending.delete(m.id);
		m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result);
	}
});
const send = (method, params = {}) => new Promise((resolve, reject) => {
	const n = ++id;
	pending.set(n, { resolve, reject });
	ws.send(JSON.stringify({ id: n, method, params }));
});

await send('Page.enable');
await send('Emulation.setDeviceMetricsOverride', {
	width: Number(width), height: Number(height), deviceScaleFactor: 2, mobile: false,
});
await send('Page.navigate', { url });
await sleep(3000);

const box = await send('Runtime.evaluate', {
	expression: `(() => {
		const el = document.querySelector(${JSON.stringify(selector)});
		if (!el) return null;
		el.scrollIntoView({ block: 'center' });
		const r = el.getBoundingClientRect();
		return { x: r.x + scrollX, y: r.y + scrollY, width: r.width, height: r.height };
	})()`,
	returnByValue: true,
});

if (!box.result.value) {
	console.error('element not found:', selector);
	process.exit(1);
}

const shot = await send('Page.captureScreenshot', {
	format: 'png',
	clip: { ...box.result.value, scale: 2 },
	captureBeyondViewport: true,
});

fs.writeFileSync(out, Buffer.from(shot.data, 'base64'));
console.log('saved', out);
cleanup();
process.exit(0);
