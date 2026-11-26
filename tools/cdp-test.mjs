/**
 * cdp-test.mjs — end-to-end check of the Bionic Reader app using the Chrome
 * DevTools Protocol. Run with:  node tools/cdp-test.mjs <url>
 */
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

const URL_UNDER_TEST = process.argv[2] || 'http://localhost:8099/index.html';
const PORT = 9333;

const chrome = spawn('google-chrome', [
	'--headless=new',
	'--disable-gpu',
	'--no-sandbox',
	'--user-data-dir=/tmp/chrome-cdp-profile',
	`--remote-debugging-port=${PORT}`,
	'about:blank',
], { stdio: 'ignore' });

const cleanup = () => { try { chrome.kill('SIGKILL'); } catch {} };
process.on('exit', cleanup);

async function waitForDevTools() {
	for (let i = 0; i < 60; i++) {
		try {
			const res = await fetch(`http://127.0.0.1:${PORT}/json/version`);
			if (res.ok) return;
		} catch {}
		await sleep(250);
	}
	throw new Error('Chrome DevTools did not start');
}

class CDP {
	constructor(ws) {
		this.ws = ws;
		this.id = 0;
		this.pending = new Map();
		ws.addEventListener('message', (event) => {
			const msg = JSON.parse(event.data);
			if (msg.id && this.pending.has(msg.id)) {
				const { resolve, reject } = this.pending.get(msg.id);
				this.pending.delete(msg.id);
				msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
			}
		});
	}

	send(method, params = {}) {
		const id = ++this.id;
		return new Promise((resolve, reject) => {
			this.pending.set(id, { resolve, reject });
			this.ws.send(JSON.stringify({ id, method, params }));
			setTimeout(() => {
				if (this.pending.has(id)) {
					this.pending.delete(id);
					reject(new Error(`timeout: ${method}`));
				}
			}, 30000);
		});
	}

	async evaluate(expression) {
		const res = await this.send('Runtime.evaluate', {
			expression,
			returnByValue: true,
			awaitPromise: true,
		});
		if (res.exceptionDetails) {
			throw new Error('page error: ' + JSON.stringify(res.exceptionDetails.exception?.description || res.exceptionDetails));
		}
		return res.result.value;
	}
}

async function main() {
	await waitForDevTools();

	const targets = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
	const page = targets.find((t) => t.type === 'page');
	const ws = new WebSocket(page.webSocketDebuggerUrl);
	await new Promise((resolve, reject) => {
		ws.addEventListener('open', resolve, { once: true });
		ws.addEventListener('error', reject, { once: true });
	});

	const cdp = new CDP(ws);
	await cdp.send('Page.enable');
	await cdp.send('Runtime.enable');
	await cdp.send('Log.enable');

	const consoleErrors = [];
	ws.addEventListener('message', (event) => {
		const msg = JSON.parse(event.data);
		if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') {
			consoleErrors.push(msg.params.entry.text);
		}
		if (msg.method === 'Runtime.exceptionThrown') {
			consoleErrors.push(msg.params.exceptionDetails.exception?.description || 'exception');
		}
	});

	await cdp.send('Page.navigate', { url: URL_UNDER_TEST });
	await sleep(2500);

	const results = {};

	// 1. The app booted and rendered.
	results.boot = await cdp.evaluate(`(() => {
		const ed = document.getElementById('editor');
		return { title: document.title, hasEditor: !!ed, hasPreview: !!document.getElementById('preview') };
	})()`);

	// 2. Type some Markdown and confirm bionic highlighting appears.
	results.bionic = await cdp.evaluate(`(() => {
		const ed = document.getElementById('editor');
		const tick = String.fromCharCode(96);
		ed.value = '# Hello world\\n\\nThis is a **bold** test of reading with code: ' + tick + 'x = 1' + tick + '.';
		ed.dispatchEvent(new Event('input'));
		return new Promise(resolve => setTimeout(() => {
			const b = document.querySelectorAll('#preview strong.bionic');
			const code = document.querySelector('#preview code');
			resolve({
				count: b.length,
				samples: [...b].slice(0, 6).map(n => n.textContent),
				codeUntouched: code ? code.querySelector('strong.bionic') === null : null,
				nested: /<strong[^>]*>\\s*<strong/.test(document.getElementById('preview').innerHTML),
				words: document.getElementById('statWords').textContent
			});
		}, 400));
	})()`);

	// 3. Settings survive a reload (localStorage).
	results.persistence = await cdp.evaluate(`(() => {
		const r = document.getElementById('bionicRange');
		r.value = 70;
		r.dispatchEvent(new Event('input'));
		return new Promise(resolve => setTimeout(() => resolve({
			stored: JSON.parse(localStorage.getItem('bionic-reader:v1')).settings.bionicPercent,
			badge: document.getElementById('bionicBadge').textContent
		}), 800));
	})()`);

	// 4. Service worker registration + offline cache.
	results.serviceWorker = await cdp.evaluate(`(async () => {
		if (!('serviceWorker' in navigator)) return { supported: false };
		const regs = await navigator.serviceWorker.getRegistrations();
		const keys = await caches.keys();
		let cached = 0;
		if (keys.length) {
			const cache = await caches.open(keys[0]);
			cached = (await cache.keys()).length;
		}
		return { supported: true, registrations: regs.length, caches: keys, cachedEntries: cached };
	})()`);

	// 5. Manifest is reachable and valid.
	results.manifest = await cdp.evaluate(`(async () => {
		const res = await fetch('manifest.json');
		const json = await res.json();
		return { ok: res.ok, name: json.name, icons: json.icons.length, display: json.display };
	})()`);

	// 6. Text-to-speech API is wired up.
	results.tts = await cdp.evaluate(`(() => ({
		supported: 'speechSynthesis' in window,
		voiceOptions: document.getElementById('voiceSelect').options.length,
		hasPlay: !!document.getElementById('ttsPlay')
	}))()`);

	// 7. Offline: go offline and reload — the app must still boot.
	await cdp.send('Network.enable');
	await cdp.send('Network.emulateNetworkConditions', {
		offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0,
	});
	await cdp.send('Page.reload');
	await sleep(2500);
	results.offline = await cdp.evaluate(`(() => {
		const p = document.getElementById('preview');
		return {
			booted: !!document.querySelector('.site-header'),
			previewPresent: !!p,
			boldCount: document.querySelectorAll('#preview strong.bionic').length,
			docRestored: document.getElementById('editor').value.slice(0, 12)
		};
	})()`);

	results.consoleErrors = consoleErrors;

	console.log(JSON.stringify(results, null, 2));
	ws.close();
	cleanup();
	process.exit(0);
}

main().catch((err) => {
	console.error('FAILED:', err.message);
	cleanup();
	process.exit(1);
});
