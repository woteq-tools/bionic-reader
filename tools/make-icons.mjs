#!/usr/bin/env node
/**
 * make-icons.mjs — generates the PWA icons with zero dependencies.
 *
 * Everything is rasterised by hand into an RGBA buffer and encoded as PNG with
 * Node's built-in zlib. Run with:  node tools/make-icons.mjs
 *
 * The artwork is a sheet of paper where every line starts with a thick
 * (bold) segment and continues with a thin one — the Bionic Reading idea.
 */
import zlib from 'node:zlib';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'icons');

/* ------------------------------------------------------------ PNG encoder */

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC_TABLE = (() => {
	const table = new Int32Array(256);
	for (let n = 0; n < 256; n++) {
		let c = n;
		for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		table[n] = c;
	}
	return table;
})();

function crc32(buf) {
	let c = 0xffffffff;
	for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
	return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
	const len = Buffer.alloc(4);
	len.writeUInt32BE(data.length, 0);
	const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
	const crc = Buffer.alloc(4);
	crc.writeUInt32BE(crc32(body), 0);
	return Buffer.concat([len, body, crc]);
}

function encodePNG(width, height, rgba) {
	const stride = width * 4;
	const raw = Buffer.alloc((stride + 1) * height);
	for (let y = 0; y < height; y++) {
		raw[y * (stride + 1)] = 0; // filter: none
		Buffer.from(rgba.buffer, rgba.byteOffset + y * stride, stride).copy(
			raw,
			y * (stride + 1) + 1,
		);
	}
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(width, 0);
	ihdr.writeUInt32BE(height, 4);
	ihdr[8] = 8; // bit depth
	ihdr[9] = 6; // colour type: RGBA
	ihdr[10] = 0;
	ihdr[11] = 0;
	ihdr[12] = 0;
	return Buffer.concat([
		PNG_SIG,
		chunk('IHDR', ihdr),
		chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
		chunk('IEND', Buffer.alloc(0)),
	]);
}

/* ------------------------------------------------------------- rasteriser */

const hex = (h) => [
	parseInt(h.slice(1, 3), 16),
	parseInt(h.slice(3, 5), 16),
	parseInt(h.slice(5, 7), 16),
];

class Raster {
	constructor(w, h) {
		this.w = w;
		this.h = h;
		this.px = new Float64Array(w * h * 4);
	}

	blend(x, y, c, alpha) {
		if (alpha <= 0 || x < 0 || y < 0 || x >= this.w || y >= this.h) return;
		const i = (y * this.w + x) * 4;
		const p = this.px;
		const a = Math.min(1, alpha);
		const ia = 1 - a;
		const ca = c[3] === undefined ? 1 : c[3];
		p[i] = c[0] * a + p[i] * ia;
		p[i + 1] = c[1] * a + p[i + 1] * ia;
		p[i + 2] = c[2] * a + p[i + 2] * ia;
		p[i + 3] = ca * a + p[i + 3] * ia;
	}

	/** Rounded-rectangle coverage test in device pixels. */
	static inRoundRect(px, py, x, y, w, h, r) {
		if (px < x || py < y || px > x + w || py > y + h) return false;
		const cx = Math.min(Math.max(px, x + r), x + w - r);
		const cy = Math.min(Math.max(py, y + r), y + h - r);
		const dx = px - cx;
		const dy = py - cy;
		return dx * dx + dy * dy <= r * r;
	}

	fillRect(x, y, w, h, color, alpha = 1) {
		const c = typeof color === 'string' ? hex(color) : color;
		for (let py = Math.floor(y); py < Math.ceil(y + h); py++) {
			for (let px = Math.floor(x); px < Math.ceil(x + w); px++) this.blend(px, py, c, alpha);
		}
	}

	fillGradient(x, y, w, h, top, bottom) {
		const ct = typeof top === 'string' ? hex(top) : top;
		const cb = typeof bottom === 'string' ? hex(bottom) : bottom;
		for (let py = Math.floor(y); py < Math.ceil(y + h); py++) {
			const t = h <= 1 ? 0 : (py - y) / h;
			const c = [
				ct[0] + (cb[0] - ct[0]) * t,
				ct[1] + (cb[1] - ct[1]) * t,
				ct[2] + (cb[2] - ct[2]) * t,
			];
			for (let px = Math.floor(x); px < Math.ceil(x + w); px++) this.blend(px, py, c, 1);
		}
	}

	fillRoundRect(x, y, w, h, r, color, alpha = 1) {
		const c = typeof color === 'string' ? hex(color) : color;
		for (let py = Math.floor(y); py < Math.ceil(y + h); py++) {
			for (let px = Math.floor(x); px < Math.ceil(x + w); px++) {
				if (Raster.inRoundRect(px + 0.5, py + 0.5, x, y, w, h, r)) this.blend(px, py, c, alpha);
			}
		}
	}

	fillCircle(cx, cy, r, color, alpha = 1) {
		const c = typeof color === 'string' ? hex(color) : color;
		for (let py = Math.floor(cy - r); py <= Math.ceil(cy + r); py++) {
			for (let px = Math.floor(cx - r); px <= Math.ceil(cx + r); px++) {
				const dx = px + 0.5 - cx;
				const dy = py + 0.5 - cy;
				if (dx * dx + dy * dy <= r * r) this.blend(px, py, c, alpha);
			}
		}
	}
}

/** Box-downsample a supersampled raster to the target size. */
function downsample(raster, factor) {
	const w = raster.w / factor;
	const h = raster.h / factor;
	const out = new Uint8Array(w * h * 4);
	for (let y = 0; y < h; y++) {
		for (let x = 0; x < w; x++) {
			let r = 0, g = 0, b = 0, a = 0;
			for (let sy = 0; sy < factor; sy++) {
				for (let sx = 0; sx < factor; sx++) {
					const i = ((y * factor + sy) * raster.w + (x * factor + sx)) * 4;
					r += raster.px[i];
					g += raster.px[i + 1];
					b += raster.px[i + 2];
					a += raster.px[i + 3];
				}
			}
			const n = factor * factor;
			const o = (y * w + x) * 4;
			out[o] = Math.round(r / n);
			out[o + 1] = Math.round(g / n);
			out[o + 2] = Math.round(b / n);
			out[o + 3] = Math.round((a / n) * 255);
		}
	}
	return { width: w, height: h, data: out };
}

/* ------------------------------------------------------------- icon design */

const INDIGO_TOP = '#6366f1';
const INDIGO_BOTTOM = '#7c3aed';
const PAPER = '#ffffff';
const INK = '#241d52';
const LIGHT = '#c3c2ee';
const AMBER = '#fbbf24';

/** Lines of "text": [start, width, thickness, colour] relative to the card. */
const LINES = [
	[[0.10, 0.30, 0.078, INK], [0.44, 0.42, 0.046, LIGHT]],
	[[0.10, 0.24, 0.078, INK], [0.38, 0.48, 0.046, LIGHT]],
	[[0.10, 0.29, 0.078, INK], [0.43, 0.31, 0.046, LIGHT]],
	[[0.10, 0.17, 0.078, AMBER], [0.31, 0.25, 0.046, LIGHT]],
];

/**
 * Draws the icon into `r` (already at the supersampled resolution).
 *
 * @param {Raster} r
 * @param {number} S       canvas size in pixels
 * @param {string} mode    'rounded' | 'bleed' | 'maskable'
 */
function drawIcon(r, S, mode) {
	const maskable = mode === 'maskable';

	/* --- background ------------------------------------------------------ */
	r.fillGradient(0, 0, S, S, INDIGO_TOP, INDIGO_BOTTOM);

	if (mode === 'rounded') {
		// Knock out the corners so the icon is a rounded square.
		const radius = S * 0.22;
		for (let py = 0; py < S; py++) {
			for (let px = 0; px < S; px++) {
				if (!Raster.inRoundRect(px + 0.5, py + 0.5, 0, 0, S, S, radius)) {
					const i = (py * S + px) * 4;
					r.px[i] = r.px[i + 1] = r.px[i + 2] = r.px[i + 3] = 0;
				}
			}
		}
	}

	/* --- paper ---------------------------------------------------------- */
	const k = maskable ? 0.62 : mode === 'bleed' ? 0.82 : 1;
	const box = S * k;
	const off = (S - box) / 2;

	const cw = box * 0.66;
	const ch = box * 0.70;
	const cx = off + (box - cw) / 2;
	const cy = off + (box - ch) / 2;

	r.fillRoundRect(cx, cy, cw, ch, box * 0.055, PAPER);

	/* --- text lines ----------------------------------------------------- */
	const lineGap = ch * 0.175;
	const top = cy + ch * 0.155;

	LINES.forEach((segments, index) => {
		const y = top + index * lineGap;
		segments.forEach(([sx, sw, th, color]) => {
			const height = ch * th;
			const x = cx + cw * sx;
			const width = cw * sw;
			r.fillRoundRect(x, y, width, height, height / 2, color);
		});
	});
}

/* ----------------------------------------------------------------- build */

const SS = 3; // supersampling factor

function build(size, mode) {
	const r = new Raster(size * SS, size * SS);
	drawIcon(r, size * SS, mode);
	const small = downsample(r, SS);
	return encodePNG(small.width, small.height, small.data);
}

fs.mkdirSync(OUT, { recursive: true });

const targets = [
	{ file: 'icon-192.png', size: 192, mode: 'rounded' },
	{ file: 'icon-512.png', size: 512, mode: 'rounded' },
	{ file: 'icon-maskable-192.png', size: 192, mode: 'maskable' },
	{ file: 'icon-maskable-512.png', size: 512, mode: 'maskable' },
	{ file: 'apple-touch-icon.png', size: 180, mode: 'bleed' },
	{ file: 'favicon.png', size: 64, mode: 'rounded' },
];

for (const t of targets) {
	const png = build(t.size, t.mode);
	fs.writeFileSync(path.join(OUT, t.file), png);
	console.log(`icons/${t.file}  ${t.size}x${t.size}  ${(png.length / 1024).toFixed(1)} kB`);
}
