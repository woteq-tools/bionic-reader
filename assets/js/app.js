/* ==========================================================================
   Bionic Reader — Woteq Tools
   Paste Markdown, render it, and bold the start of every word so the eye can
   hop from word to word. Pure client-side: no uploads, no server, no build.
   ========================================================================== */

(function () {
	'use strict';

	var STORAGE_KEY = 'bionic-reader:v1';
	var SAMPLE = [
		'# Bionic Reading',
		'',
		'> **Bionic reading** is a technique that emphasises the beginning of each word, so your eyes move across a page in smooth, rhythmic sweeps instead of jumping word to word.',
		'',
		'Paste your own Markdown on the left and watch the preview on the right. The first ~40% of every word is bolded — move the **Bionic** slider to change how much is highlighted, or turn it off completely.',
		'',
		'## Why it helps',
		'',
		'- Your eye fixates on the **bold** part and *glances* over the rest.',
		'- Nothing is removed — every letter is still there.',
		'- It works on any text: articles, notes, documentation, long emails.',
		'',
		'1. Paste or type Markdown.',
		'2. Tune the highlight strength and text size.',
		'3. Hit **Read aloud** to listen while you follow along.',
		'',
		'## Text stays readable',
		'',
		'| Feature | Behaviour |',
		'| --- | --- |',
		'| Code blocks | Left alone |',
		'| Short words | Fully bolded |',
		'| Links | Highlighted normally |',
		'',
		'```js',
		'// code is never re-styled',
		'const bionic = (word) => word.slice(0, Math.ceil(word.length / 2.5));',
		'```',
		'',
		'---',
		'',
		'That is all. Have a good read.'
	].join('\n');

	var DEFAULTS = {
		bionic: true,
		bionicPercent: 40,
		fontSize: 19,
		lineHeight: 1.8,
		theme: 'auto',
		rate: 1
	};

	/* Words are matched with their core letters only; trailing punctuation is
	   left out so that "Hello," highlights "Hell" and not the comma. */
	var WORD_RE = /(?:\p{L}[\p{L}\p{N}'’]*(?:[.\-][\p{L}\p{N}'’]+)*|\p{N}+(?:[.,]\p{N}+)*)/gu;

	var SKIP_TAGS = {
		CODE: true, PRE: true, KBD: true, SAMP: true, TEXTAREA: true,
		SCRIPT: true, STYLE: true, SVG: true, MATH: true,
		// Already-bold text needs no extra highlighting, and skipping it keeps
		// the DOM free of nested <strong> elements.
		STRONG: true, B: true
	};

	var el = {
		editor: document.getElementById('editor'),
		preview: document.getElementById('preview'),
		workspace: document.getElementById('workspace'),
		bionicToggle: document.getElementById('bionicToggle'),
		bionicRange: document.getElementById('bionicRange'),
		bionicValue: document.getElementById('bionicValue'),
		bionicBadge: document.getElementById('bionicBadge'),
		sizeRange: document.getElementById('sizeRange'),
		sizeValue: document.getElementById('sizeValue'),
		heightRange: document.getElementById('heightRange'),
		heightValue: document.getElementById('heightValue'),
		themeSelect: document.getElementById('themeSelect'),
		voiceSelect: document.getElementById('voiceSelect'),
		rateRange: document.getElementById('rateRange'),
		rateValue: document.getElementById('rateValue'),
		ttsPlay: document.getElementById('ttsPlay'),
		ttsPause: document.getElementById('ttsPause'),
		ttsStop: document.getElementById('ttsStop'),
		sampleBtn: document.getElementById('sampleBtn'),
		clearBtn: document.getElementById('clearBtn'),
		copyBtn: document.getElementById('copyBtn'),
		downloadBtn: document.getElementById('downloadBtn'),
		openBtn: document.getElementById('openBtn'),
		fileInput: document.getElementById('fileInput'),
		statWords: document.getElementById('statWords'),
		statChars: document.getElementById('statChars'),
		statTime: document.getElementById('statTime'),
		installBtn: document.getElementById('installBtn'),
		toast: document.getElementById('toast'),
		tabWrite: document.getElementById('tabWrite'),
		tabRead: document.getElementById('tabRead')
	};

	var state = {
		settings: Object.assign({}, DEFAULTS),
		doc: '',
		voices: [],
		installPrompt: null
	};

	var renderTimer = null;
	var saveTimer = null;
	var toastTimer = null;

	/* ---------------------------------------------------------------------
	   Bionic highlighting
	   --------------------------------------------------------------------- */

	/**
	 * Wraps the leading part of every word in <strong class="bionic">.
	 *
	 * @param {Node} root   container to process
	 * @param {number} ratio 0..1 — share of each word that is bolded
	 */
	function bionicify(root, ratio) {
		if (ratio <= 0) return;

		var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
			acceptNode: function (node) {
				if (!node.nodeValue || !/\S/.test(node.nodeValue)) {
					return NodeFilter.FILTER_REJECT;
				}
				var parent = node.parentNode;
				while (parent && parent !== root) {
					if (parent.nodeType === Node.ELEMENT_NODE) {
						if (SKIP_TAGS[parent.nodeName]) return NodeFilter.FILTER_REJECT;
						if (parent.hasAttribute('data-no-bionic')) return NodeFilter.FILTER_REJECT;
					}
					parent = parent.parentNode;
				}
				return NodeFilter.FILTER_ACCEPT;
			}
		});

		var nodes = [];
		while (walker.nextNode()) nodes.push(walker.currentNode);

		nodes.forEach(function (node) {
			var text = node.nodeValue;
			var fragment = document.createDocumentFragment();
			var cursor = 0;
			var match;

			WORD_RE.lastIndex = 0;
			while ((match = WORD_RE.exec(text)) !== null) {
				var word = match[0];
				var length = word.length;
				var boldCount;

				if (length <= 2) {
					// Very short words are bolded completely.
					boldCount = length;
				} else {
					boldCount = Math.round(length * ratio);
					boldCount = Math.min(length, Math.max(1, boldCount));
					// Never end the bold part on a trailing apostrophe or a
					// separator, so "e.g." highlights "e" and not "e.".
					while (boldCount > 1 && /['’.·-]/.test(word.charAt(boldCount - 1))) boldCount--;
				}

				if (match.index > cursor) {
					fragment.appendChild(document.createTextNode(text.slice(cursor, match.index)));
				}

				var strong = document.createElement('strong');
				strong.className = 'bionic';
				strong.textContent = word.slice(0, boldCount);
				fragment.appendChild(strong);

				if (boldCount < length) {
					fragment.appendChild(document.createTextNode(word.slice(boldCount)));
				}

				cursor = match.index + length;
			}

			if (cursor < text.length) {
				fragment.appendChild(document.createTextNode(text.slice(cursor)));
			}

			node.parentNode.replaceChild(fragment, node);
		});
	}

	/* ---------------------------------------------------------------------
	   Rendering
	   --------------------------------------------------------------------- */

	function renderMarkdown() {
		var source = el.editor.value;

		if (!source.trim()) {
			el.preview.innerHTML = '<p class="empty-state">Nothing to read yet — paste some Markdown on the left.</p>';
			updateStats('');
			return;
		}

		var html = window.marked.parse(source, { gfm: true, breaks: true });
		var clean = window.DOMPurify.sanitize(html);

		el.preview.innerHTML = clean;

		// Open external links in a new tab, safely.
		el.preview.querySelectorAll('a[href]').forEach(function (link) {
			if (/^https?:/i.test(link.getAttribute('href'))) {
				link.setAttribute('target', '_blank');
				link.setAttribute('rel', 'noopener noreferrer');
			}
		});

		if (state.settings.bionic) {
			bionicify(el.preview, state.settings.bionicPercent / 100);
		}

		updateStats(el.preview.textContent || '');
	}

	function updateStats(text) {
		var words = text.trim() ? text.trim().split(/\s+/).length : 0;
		el.statWords.textContent = words.toLocaleString();
		el.statChars.textContent = (el.editor.value || '').length.toLocaleString();
		// Bionic reading is typically faster than normal prose reading.
		var minutes = words / 300;
		el.statTime.textContent = minutes < 1 ? '<1' : Math.round(minutes);
	}

	function scheduleRender() {
		clearTimeout(renderTimer);
		renderTimer = setTimeout(renderMarkdown, 120);
	}

	/* ---------------------------------------------------------------------
	   Persistence
	   --------------------------------------------------------------------- */

	function loadState() {
		try {
			var raw = localStorage.getItem(STORAGE_KEY);
			if (!raw) return;
			var saved = JSON.parse(raw);
			if (saved && typeof saved === 'object') {
				if (saved.settings) {
					Object.keys(DEFAULTS).forEach(function (key) {
						if (typeof saved.settings[key] === typeof DEFAULTS[key]) {
							state.settings[key] = saved.settings[key];
						}
					});
				}
				if (typeof saved.doc === 'string') state.doc = saved.doc;
			}
		} catch (err) {
			/* storage unavailable (private mode) — carry on without it */
		}
	}

	function saveState() {
		try {
			localStorage.setItem(STORAGE_KEY, JSON.stringify({
				settings: state.settings,
				doc: state.doc
			}));
		} catch (err) {
			/* ignore quota errors */
		}
	}

	function scheduleSave() {
		clearTimeout(saveTimer);
		saveTimer = setTimeout(saveState, 400);
	}

	/* ---------------------------------------------------------------------
	   Settings <-> UI
	   --------------------------------------------------------------------- */

	function applySettings() {
		var s = state.settings;

		el.bionicToggle.checked = s.bionic;
		el.bionicRange.value = s.bionicPercent;
		el.bionicRange.disabled = !s.bionic;
		el.bionicValue.textContent = s.bionicPercent + '%';
		el.bionicBadge.textContent = s.bionic ? 'Bionic ' + s.bionicPercent + '%' : 'Bionic off';

		el.sizeRange.value = s.fontSize;
		el.sizeValue.textContent = s.fontSize + 'px';

		el.heightRange.value = s.lineHeight;
		el.heightValue.textContent = Number(s.lineHeight).toFixed(1);

		el.themeSelect.value = s.theme;
		document.documentElement.setAttribute('data-theme', s.theme);

		el.rateRange.value = s.rate;
		el.rateValue.textContent = Number(s.rate).toFixed(1) + '×';

		document.documentElement.style.setProperty('--reader-size', s.fontSize + 'px');
		document.documentElement.style.setProperty('--reader-leading', String(s.lineHeight));
	}

	function updateBionicSetting() {
		state.settings.bionic = el.bionicToggle.checked;
		state.settings.bionicPercent = Number(el.bionicRange.value);
		applySettings();
		renderMarkdown();
		scheduleSave();
	}

	/* ---------------------------------------------------------------------
	   Text to speech
	   --------------------------------------------------------------------- */

	function populateVoices() {
		state.voices = window.speechSynthesis ? window.speechSynthesis.getVoices() : [];
		var current = el.voiceSelect.value;

		el.voiceSelect.innerHTML = '<option value="">System default</option>';
		state.voices.forEach(function (voice) {
			var option = document.createElement('option');
			option.value = voice.voiceURI;
			option.textContent = voice.name + ' (' + voice.lang + ')' + (voice.default ? ' — default' : '');
			el.voiceSelect.appendChild(option);
		});

		if (current && state.voices.some(function (v) { return v.voiceURI === current; })) {
			el.voiceSelect.value = current;
		}
	}

	/** Splits text into speakable chunks, preferring sentence boundaries. */
	function chunkText(text, maxLength) {
		var chunks = [];
		var sentences = text.match(/[^.!?\n]+[.!?]*\n?/g) || [];
		var current = '';

		sentences.forEach(function (sentence) {
			if (sentence.length > maxLength) {
				if (current) { chunks.push(current); current = ''; }
				var words = sentence.split(/\s+/);
				var buffer = '';
				words.forEach(function (word) {
					if (buffer && (buffer + ' ' + word).length > maxLength) {
						chunks.push(buffer);
						buffer = word;
					} else {
						buffer = buffer ? buffer + ' ' + word : word;
					}
				});
				current = buffer;
				return;
			}
			if ((current + sentence).length > maxLength && current) {
				chunks.push(current);
				current = sentence;
			} else {
				current += sentence;
			}
		});

		if (current.trim()) chunks.push(current);
		return chunks;
	}

	function speakNext() {
		if (tts.index >= tts.chunks.length) {
			tts.playing = false;
			setTtsState();
			return;
		}

		var generation = tts.generation;
		var utterance = new SpeechSynthesisUtterance(tts.chunks[tts.index++]);
		utterance.rate = Number(state.settings.rate);

		var chosen = state.voices.filter(function (v) { return v.voiceURI === el.voiceSelect.value; })[0];
		if (chosen) {
			utterance.voice = chosen;
			utterance.lang = chosen.lang;
		}

		utterance.onend = function () {
			// Ignore callbacks from a previous playback run.
			if (tts.playing && generation === tts.generation) speakNext();
		};
		utterance.onerror = function () {
			if (generation !== tts.generation) return;
			tts.playing = false;
			setTtsState();
		};

		window.speechSynthesis.speak(utterance);
	}

	var tts = { chunks: [], index: 0, playing: false, generation: 0 };

	function setTtsState() {
		el.ttsPlay.classList.toggle('is-active', tts.playing);
		el.ttsPause.classList.toggle('is-active', window.speechSynthesis && window.speechSynthesis.paused);
	}

	function playSpeech() {
		if (!window.speechSynthesis) {
			toast('Text-to-speech is not supported in this browser.');
			return;
		}
		if (tts.playing && window.speechSynthesis.paused) {
			window.speechSynthesis.resume();
			setTtsState();
			return;
		}
		if (tts.playing) return;

		var text = (el.preview.textContent || '').replace(/\s+/g, ' ').trim();
		if (!text) {
			toast('Paste some text first.');
			return;
		}

		// Bump the generation so any callback from a cancelled utterance is
		// ignored instead of starting the queue twice.
		tts.generation++;
		window.speechSynthesis.cancel();

		tts.chunks = chunkText(text, 220);
		tts.index = 0;
		tts.playing = true;
		speakNext();
		setTtsState();
	}

	function pauseSpeech() {
		if (!window.speechSynthesis) return;
		if (window.speechSynthesis.speaking && !window.speechSynthesis.paused) {
			window.speechSynthesis.pause();
		}
		setTtsState();
	}

	function stopSpeech() {
		tts.playing = false;
		tts.generation++;
		tts.chunks = [];
		tts.index = 0;
		if (window.speechSynthesis) {
			window.speechSynthesis.cancel();
			window.speechSynthesis.resume();
		}
		setTtsState();
	}

	/* ---------------------------------------------------------------------
	   Actions
	   --------------------------------------------------------------------- */

	function toast(message) {
		el.toast.textContent = message;
		el.toast.hidden = false;
		clearTimeout(toastTimer);
		// Force a reflow so the transition always runs.
		void el.toast.offsetWidth;
		el.toast.classList.add('is-visible');
		toastTimer = setTimeout(function () {
			el.toast.classList.remove('is-visible');
			setTimeout(function () { el.toast.hidden = true; }, 250);
		}, 2200);
	}

	function copyText(text, message) {
		if (navigator.clipboard && navigator.clipboard.writeText) {
			navigator.clipboard.writeText(text).then(function () {
				toast(message);
			}).catch(function () {
				fallbackCopy(text, message);
			});
			return;
		}
		fallbackCopy(text, message);
	}

	function fallbackCopy(text, message) {
		var area = document.createElement('textarea');
		area.value = text;
		area.setAttribute('readonly', '');
		area.style.position = 'fixed';
		area.style.opacity = '0';
		document.body.appendChild(area);
		area.select();
		try {
			document.execCommand('copy');
			toast(message);
		} catch (err) {
			toast('Could not copy to the clipboard.');
		}
		document.body.removeChild(area);
	}

	function downloadMarkdown() {
		var text = el.editor.value;
		if (!text.trim()) {
			toast('There is nothing to download.');
			return;
		}
		var blob = new Blob([text], { type: 'text/markdown;charset=utf-8' });
		var url = URL.createObjectURL(blob);
		var link = document.createElement('a');
		link.href = url;
		link.download = 'bionic-reader-' + new Date().toISOString().slice(0, 10) + '.md';
		document.body.appendChild(link);
		link.click();
		document.body.removeChild(link);
		setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
		toast('Markdown downloaded.');
	}

	function openFile(file) {
		if (!file) return;
		var reader = new FileReader();
		reader.onload = function () {
			el.editor.value = String(reader.result || '');
			state.doc = el.editor.value;
			renderMarkdown();
			scheduleSave();
			toast('Loaded ' + file.name);
		};
		reader.onerror = function () { toast('Could not read that file.'); };
		reader.readAsText(file);
	}

	function setView(view) {
		el.workspace.setAttribute('data-view', view);
		el.tabWrite.setAttribute('aria-selected', view === 'write' ? 'true' : 'false');
		el.tabRead.setAttribute('aria-selected', view === 'read' ? 'true' : 'false');
	}

	/* ---------------------------------------------------------------------
	   Wiring
	   --------------------------------------------------------------------- */

	function bindEvents() {
		el.editor.addEventListener('input', function () {
			state.doc = el.editor.value;
			scheduleRender();
			scheduleSave();
		});

		el.editor.addEventListener('keydown', function (event) {
			if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
				event.preventDefault();
				setView('read');
				if (window.innerWidth > 860) el.preview.scrollIntoView({ behavior: 'smooth', block: 'start' });
			}
		});

		el.bionicToggle.addEventListener('change', updateBionicSetting);
		el.bionicRange.addEventListener('input', updateBionicSetting);

		el.sizeRange.addEventListener('input', function () {
			state.settings.fontSize = Number(el.sizeRange.value);
			applySettings();
			scheduleSave();
		});

		el.heightRange.addEventListener('input', function () {
			state.settings.lineHeight = Number(el.heightRange.value);
			applySettings();
			scheduleSave();
		});

		el.themeSelect.addEventListener('change', function () {
			state.settings.theme = el.themeSelect.value;
			applySettings();
			scheduleSave();
		});

		el.rateRange.addEventListener('input', function () {
			state.settings.rate = Number(el.rateRange.value);
			applySettings();
			scheduleSave();
		});

		el.voiceSelect.addEventListener('change', function () {
			if (tts.playing) {
				stopSpeech();
				playSpeech();
			}
		});

		el.ttsPlay.addEventListener('click', playSpeech);
		el.ttsPause.addEventListener('click', pauseSpeech);
		el.ttsStop.addEventListener('click', stopSpeech);

		el.sampleBtn.addEventListener('click', function () {
			el.editor.value = SAMPLE;
			state.doc = SAMPLE;
			renderMarkdown();
			scheduleSave();
			toast('Sample document loaded.');
		});

		el.clearBtn.addEventListener('click', function () {
			if (!el.editor.value.trim()) return;
			el.editor.value = '';
			state.doc = '';
			stopSpeech();
			renderMarkdown();
			scheduleSave();
			el.editor.focus();
		});

		el.copyBtn.addEventListener('click', function () {
			copyText(el.editor.value, 'Markdown copied to the clipboard.');
		});

		el.downloadBtn.addEventListener('click', downloadMarkdown);

		el.openBtn.addEventListener('click', function () { el.fileInput.click(); });
		el.fileInput.addEventListener('change', function () {
			openFile(el.fileInput.files[0]);
			el.fileInput.value = '';
		});

		// Drag & drop a .md file onto the editor.
		var editorPane = document.getElementById('editorPane');
		['dragenter', 'dragover'].forEach(function (type) {
			editorPane.addEventListener(type, function (event) {
				event.preventDefault();
				editorPane.classList.add('is-dragover');
			});
		});
		['dragleave', 'drop'].forEach(function (type) {
			editorPane.addEventListener(type, function (event) {
				event.preventDefault();
				if (type === 'dragleave' && editorPane.contains(event.relatedTarget)) return;
				editorPane.classList.remove('is-dragover');
			});
		});
		editorPane.addEventListener('drop', function (event) {
			var file = event.dataTransfer && event.dataTransfer.files[0];
			if (file) openFile(file);
		});

		el.tabWrite.addEventListener('click', function () { setView('write'); });
		el.tabRead.addEventListener('click', function () { setView('read'); });

		window.addEventListener('beforeunload', saveState);
	}

	function setupPwa() {
		if ('serviceWorker' in navigator) {
			window.addEventListener('load', function () {
				navigator.serviceWorker.register('./sw.js').catch(function () {
					/* offline support is a bonus, never a blocker */
				});
			});
		}

		window.addEventListener('beforeinstallprompt', function (event) {
			event.preventDefault();
			state.installPrompt = event;
			el.installBtn.hidden = false;
		});

		el.installBtn.addEventListener('click', function () {
			if (!state.installPrompt) {
				toast('Use your browser menu → “Add to Home Screen”.');
				return;
			}
			state.installPrompt.prompt();
			state.installPrompt.userChoice.then(function (choice) {
				if (choice.outcome === 'accepted') el.installBtn.hidden = true;
				state.installPrompt = null;
			});
		});

		window.addEventListener('appinstalled', function () {
			el.installBtn.hidden = true;
			toast('Bionic Reader installed.');
		});
	}

	/* ---------------------------------------------------------------------
	   Boot
	   --------------------------------------------------------------------- */

	function init() {
		loadState();
		el.editor.value = state.doc || '';
		applySettings();
		setView(/[?&]view=read/.test(window.location.search) ? 'read' : 'write');
		bindEvents();
		setupPwa();

		if (window.marked && window.marked.setOptions) {
			window.marked.setOptions({ gfm: true, breaks: true });
		}

		if (window.speechSynthesis) {
			populateVoices();
			window.speechSynthesis.onvoiceschanged = populateVoices;
		}

		renderMarkdown();
	}

	if (document.readyState === 'loading') {
		document.addEventListener('DOMContentLoaded', init);
	} else {
		init();
	}
})();
