// Run from the repo root after building the library, worker and HTTP server.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import {
	Image,
	keyFile,
	Renderer,
	Row,
	rasterInfo,
	Text,
} from '../dist/typst-remote.js';
import { checkParity } from './parity.mjs';

const origin = 'http://127.0.0.1:18788';
const client = 'https://reports.example.org';
const secret = () => randomBytes(32).toString('hex');
const password = secret(),
	email = 'owner@example.org',
	metrics = secret();
const request = (path, init) =>
	fetch(origin + path, {
		redirect: 'manual',
		signal: AbortSignal.timeout(30000),
		...init,
		headers: { 'x-real-ip': '192.0.2.1', ...init?.headers },
	});
const post = (path, fields, cookie = '') =>
	request(path, {
		method: 'POST',
		headers: { origin, cookie },
		body: fields instanceof FormData ? fields : new URLSearchParams(fields),
	});
function session(r) {
	assert.equal(r.status, 303);
	return r.headers.get('set-cookie').split(';')[0];
}
async function shown(r) {
	assert.equal(r.status, 200);
	const text = (await r.text())
		.match(/<code[^>]*>(.*?)<\/code>/s)?.[1]
		.replaceAll(/<!--.*?-->/g, '');
	assert.ok(text);
	return text;
}
async function recoveryCodes(response) {
	assert.equal(response.status, 200);
	const text = response.headers.get('content-type').startsWith('text/html')
		? await shown(response)
		: await response.text();
	const codes = text.split('\n');
	assert.equal(codes.length, 5);
	assert.equal(new Set(codes).size, 5);
	assert.ok(codes.every((code) => /^[a-zA-Z0-9]{22}$/.test(code)));
	return codes;
}
const limits = {
	worker_seconds: 10,
	fetch_seconds: 5,
	fetch_mib: 8,
	file_limit: 32,
	total_mib: 32,
};
async function makeKey(cookie, title, quota = 10000, total = quota) {
	const response = await post(
		'/keys',
		{
			action: 'create',
			title,
			period: 'week',
			quota,
			total_quota: total,
			origins: client,
			...limits,
		},
		cookie,
	);
	const key = await shown(response.clone());
	const html = await response.text();
	assert.ok(html.includes('function renderPdf()'));
	assert.ok(html.includes(`fetch('${origin}/v1/render'`));
	assert.ok(html.includes(`Bearer ${key}`));
	assert.equal(response.headers.get('cache-control'), 'no-store');
	return key;
}
async function pdf(key, body, expected = 200, caller = client) {
	const start = performance.now();
	// An authorization or quota rejection can arrive before Undici finishes streaming the body.
	if (expected === 403 || expected === 429)
		body = await new Response(body).blob();
	const res = await request('/v1/render', {
		method: 'POST',
		body,
		headers: { authorization: `Bearer ${key}`, origin: caller },
	});
	const buf = Buffer.from(await res.arrayBuffer());
	assert.equal(
		res.status,
		expected,
		res.ok ? 'Unexpected PDF' : buf.toString(),
	);
	if (expected === 200) {
		assert.equal(res.headers.get('access-control-allow-origin'), client);
		assert.equal(buf.subarray(0, 5).toString(), '%PDF-');
	}
	return { ms: performance.now() - start, bytes: buf.length, body: buf };
}
async function check(cookie) {
	const page = async (path) =>
		(await (await request(path, { headers: { cookie } })).text()).replaceAll(
			/<!--.*?-->/g,
			'',
		);
	const checkValues = (html, values) => {
		for (const [name, value] of Object.entries(values))
			assert.ok(
				new RegExp(`<input[^>]*name="${name}"[^>]*value="${value}"`).test(html),
				name,
			);
	};
	const create = await page('/keys/new');
	checkValues(create, { quota: 100, total_quota: 5000, ...limits });
	assert.ok(!create.includes('render time p95'));
	const key = await makeKey(cookie, 'Billing', 2, 3);
	const png = await readFile('images/logo.png');
	const report = new Renderer({ fontPreset: 'none' });
	report.addFont(keyFile('body.ttf'));
	report.add(
		new Text('Report'),
		new Image(keyFile('logo.png'), {
			width: 152,
			height: 'auto',
			info: rasterInfo(png),
		}),
	);
	const body = await report.toFormData();
	for (const [name, data] of [
		['logo.png', png],
		['body.ttf', await readFile('tests/fixtures/DejaVuSans.ttf')],
	]) {
		const f = new FormData();
		f.set('id', '1');
		f.set('name', name);
		f.set('file', new Blob([data]), name);
		assert.equal((await post('/files', f, cookie)).status, 303);
	}
	await pdf(key, body, 403, 'https://other.example.org');
	const results = await Promise.all([pdf(key, body), pdf(key, body)]);
	const sizes = results.map((result) => result.bytes);
	await pdf(key, body, 429);
	const second = await makeKey(cookie, 'Distinct');
	assert.equal(
		JSON.parse((await pdf(second, body, 422)).body).code,
		'invalid-resource',
	);
	const external = await new Renderer({ delegateResources: true })
		.add(new Image('https://example.org/logo.png'))
		.toFormData();
	assert.equal(
		JSON.parse((await pdf(second, external, 422)).body).code,
		'invalid-manifest',
	);
	const good = await new Renderer().add(new Text('Hello')).toFormData();
	await pdf(second, good);
	assert.equal((await request('/metrics')).status, 401);
	const scrape = await request('/metrics', {
		headers: { authorization: `Bearer ${metrics}` },
	});
	assert.match(await scrape.text(), /pdf_requests_total 6\n/);
	const overview = await page('/');
	const detail = await page('/keys/1');
	assert.ok(detail.includes("type KeyFileName = 'body.ttf' | 'logo.png';"));
	assert.ok(detail.includes("renderer.addFont(keyFiles('body.ttf'))"));
	assert.ok(detail.includes("new Image(keyFiles('logo.png')"));
	assert.ok(detail.includes(`fetch('${origin}/v1/render'`));
	assert.ok(!detail.includes(key));
	const empty = await page('/keys/2');
	assert.ok(empty.includes('type KeyFileName = never;'));
	assert.ok(!empty.includes('keyFiles('));
	assert.match(overview, /pdfs rendered<\/small><strong>3</);
	assert.match(detail, /pdfs rendered<\/small><strong>2</);
	assert.ok(
		detail.includes(
			`pdf size p95</small><strong>${Math.round(Math.max(...sizes) / 1000)} kb</strong>`,
		),
	);
	assert.ok(!detail.includes('Distinct'));
	for (const html of [detail, overview]) {
		assert.match(html, /pdf size p95<\/small><strong>\d+ kb</);
		assert.match(html, /render time p95<\/small><strong>\d+ ms</);
		assert.match(html, /p90 \d+ · p95 \d+ · p99 \d+ · p100 \d+ ms/);
	}
	const changed = {
		total_quota: 250,
		worker_seconds: 1,
		fetch_seconds: 3,
		fetch_mib: 4,
		file_limit: 2,
		total_mib: 1,
	};
	const update = {
		action: 'update',
		id: 2,
		title: 'Distinct',
		period: 'month',
		quota: 100,
		origins: client,
		...changed,
	};
	for (const invalid of [
		{ total_quota: 99 },
		{ total_quota: 10000001 },
		{ worker_seconds: 0 },
		{ fetch_seconds: 16 },
		{ fetch_mib: 17 },
		{ file_limit: 0 },
		{ file_limit: 257 },
		{ total_mib: 0 },
		{ total_mib: 33 },
	])
		assert.equal(
			(await post('/keys', { ...update, ...invalid }, cookie)).status,
			400,
		);
	assert.equal(
		(await post('/keys', update, cookie)).headers.get('location'),
		'/keys/2?saved#key-settings',
	);
	checkValues(await page('/keys/2'), changed);
	// One saved image and one uploaded font share the same count and byte budget.
	const saved = new FormData();
	saved.set('id', '2');
	saved.set('name', 'logo.png');
	saved.set('file', new Blob([png]), 'logo.png');
	assert.equal((await post('/files', saved, cookie)).status, 303);
	const mixed = new Renderer({ fontPreset: 'none' });
	const font = Buffer.alloc((1 << 20) - png.length);
	(await readFile('tests/fixtures/DejaVuSans.ttf')).copy(font);
	mixed.addFont(font);
	mixed.add(
		new Text('Boundary'),
		new Image(keyFile('logo.png'), {
			width: 152,
			height: 'auto',
			info: rasterInfo(png),
		}),
	);
	const files = await mixed.toFormData();
	await pdf(second, files);
	files.set('font', new Blob([font, new Uint8Array(1)]), 'body.ttf');
	await pdf(second, files, 413);
	files.set(
		'font',
		new Blob([await readFile('tests/fixtures/DejaVuSans.ttf')]),
		'body.ttf',
	);
	files.append('assets/image-99', new Blob([png]), 'extra.png');
	await pdf(second, files, 413);
	const slow = await new Renderer().add(new Text('slow')).toFormData();
	slow.set(
		'main.typ',
		new Blob([
			'#for i in range(10000) { for j in range(10000) { let x = calc.sqrt(i+j) } }',
		]),
		'main.typ',
	);
	assert.ok((await pdf(second, slow, 504)).ms < 5000);
	await pdf(second, good);
	const inviteEmail = 'member@example.org';
	const invite = await shown(
		await post('/account/invite', { email: inviteEmail }, cookie),
	);
	const fields = {
		email: inviteEmail,
		password: secret(),
		code: invite.split('#invite=')[1],
	};
	const accepted = await post('/account/accept', fields);
	const member = accepted.headers.get('set-cookie').split(';')[0];
	const codes = await recoveryCodes(accepted);
	assert.equal((await post('/account/accept', fields)).status, 403);
	assert.equal((await post('/account/invite', { email }, member)).status, 403);
	const dashboard = await (
		await request('/', { headers: { cookie: member } })
	).text();
	assert.ok(!dashboard.includes('Billing'));
	assert.equal(
		(await request('/keys/1', { headers: { cookie: member } })).status,
		404,
	);
	assert.equal((await post('/keys', update, member)).status, 403);
	const rotate = { action: 'rotate', id: 2, prefix: second.slice(0, 12) };
	assert.equal((await post('/keys', rotate, member)).status, 403);
	const before = await page('/keys/2');
	const rotated = await shown(await post('/keys', rotate, cookie));
	assert.notEqual(rotated, second);
	assert.equal((await post('/keys', rotate, cookie)).status, 403);
	const after = await page('/keys/2');
	assert.ok(!after.includes(rotated));
	assert.ok(after === before.replaceAll(rotate.prefix, rotated.slice(0, 12)));
	await pdf(second, good, 403);
	await pdf(rotated, good, 403, 'https://other.example.org');
	await pdf(rotated, await mixed.toFormData());
	const exhaustedKey = await shown(
		await post('/keys', { ...rotate, id: 1, prefix: key.slice(0, 12) }, cookie),
	);
	await pdf(exhaustedKey, good, 429);
	// Two accepted requests and two per-IP rejections leave one shared slot after rotation.
	const payload = await new Response(good).blob();
	const attempt = async (ip) => {
		const res = await request('/v1/render', {
			method: 'POST',
			headers: { authorization: `Bearer ${exhaustedKey}`, 'x-real-ip': ip },
			body: payload,
		});
		await res.arrayBuffer();
		if (res.status === 429)
			assert.ok(Number(res.headers.get('retry-after')) > 0);
		return res.status;
	};
	const race = await Promise.all(['192.0.2.2', '192.0.2.3'].map(attempt));
	assert.deepEqual(race.sort(), [200, 429]);
	assert.equal(await attempt('192.0.2.4'), 429);
	assert.ok(
		dashboard.includes('5 recovery codes left') &&
			codes.every((code) => !dashboard.includes(code)),
	);
	const reset = { ...fields, code: codes[0], password: secret() };
	const recovered = session(await post('/account/reset', reset));
	assert.equal((await post('/account/reset', reset)).status, 403);
	const afterReset = await (
		await request('/', { headers: { cookie: recovered } })
	).text();
	assert.ok(afterReset.includes('4 recovery codes left'));
	assert.equal(
		(await post('/account/recovery', { current: secret() }, recovered)).status,
		403,
	);
	const next = session(
		await post('/account/reset', { ...reset, code: codes[1] }),
	);
	const fresh = await recoveryCodes(
		await post('/account/recovery', { current: reset.password }, next),
	);
	assert.equal(
		(await post('/account/reset', { ...reset, code: codes[2] })).status,
		403,
	);
	let last;
	for (const code of fresh)
		last = session(await post('/account/reset', { ...reset, code }));
	const exhausted = await (
		await request('/', { headers: { cookie: last } })
	).text();
	assert.ok(exhausted.includes('0 recovery codes left'));
	assert.ok(
		(
			await (await request('/', { headers: { cookie: member } })).text()
		).includes('log in'),
	);
	session(
		await post('/account/login', {
			email: inviteEmail,
			password: reset.password,
		}),
	);
	assert.equal(
		(await post('/keys', { action: 'revoke', id: 2 }, cookie)).status,
		303,
	);
	await pdf(rotated, good, 403);
	const parityKey = await makeKey(cookie, 'Parity');
	await checkParity(
		async (body, status) => (await pdf(parityKey, body, status)).body,
	);
	console.log(
		'Verified registration by invite, recovery, session invalidation, origin and rate limits, key-scoped files, native PDFs, scrape, rotation and revocation.',
	);
}
async function benchmark(cookie, workers, reuse, direct = false) {
	const key = await makeKey(cookie, 'Benchmark');
	const jobs = await Promise.all(
		Array.from({ length: 61 }, async (_, n) => {
			const r = new Renderer({ direct });
			r.add(new Text(`Statement ${n}`));
			for (let i = 0; i < 80; i++)
				r.add(
					new Row([
						new Text(`Line ${i}`),
						new Text('Subscription', { flex: 1 }),
						new Text(`${i + 10}.00`),
					]),
				);
			const form = await r.toFormData();
			assert.equal(form.has('document.json'), direct);
			return form;
		}),
	);
	for (const mode of ['same', 'changed']) {
		const times = [];
		let i = 0;
		const batch = () =>
			Promise.all(
				Array.from({ length: 3 }, () =>
					pdf(key, jobs[mode === 'same' ? 0 : i++]),
				),
			);
		await Promise.all([
			pdf(key, jobs[0]),
			pdf(key, jobs[0]),
			pdf(key, jobs[0]),
		]);
		const start = performance.now();
		for (let b = 0; b < 20; b++)
			times.push(...(await batch()).map((result) => result.ms));
		const ms = performance.now() - start;
		times.sort((a, b) => a - b);
		console.log({
			direct,
			workers,
			reuse,
			mode,
			perSecond: +(60000 / ms).toFixed(1),
			p50: Math.round(times[29]),
			p95: Math.round(times[56]),
		});
	}
}
const bench = process.argv.includes('--bench');
const compare = bench && process.argv.includes('--direct');
const freshWorkers = process.argv.includes('--no-cache');
for (const workers of bench && !compare ? [1, 2, 4] : [2])
	for (const reuse of freshWorkers
		? [false]
		: bench && !compare
			? [false, true]
			: [compare]) {
		const child = spawn(
			process.env.SERVER_BIN ?? 'server/target/release/pdf-server',
			[],
			{
				stdio: 'inherit',
				env: {
					PORT: '18788',
					PUBLIC_ORIGIN: origin,
					TRUSTED_PROXY: '127.0.0.1',
					DATABASE: ':memory:',
					INITIAL_EMAIL: email,
					INITIAL_PASSWORD: password,
					SERVER_SECRET: secret(),
					METRICS_TOKEN: metrics,
					WORKER_PATH: process.env.WORKER_PATH,
					WORKERS: String(workers),
					REUSE_WORKERS: String(reuse),
				},
			},
		);
		try {
			for (let i = 0; i < 100; i++) {
				if (child.exitCode !== null) throw Error('server failed');
				if (await request('/health').catch(() => null)) break;
				await delay(100);
			}
			const first = await post('/account/login', { email, password });
			await recoveryCodes(first);
			const initial = first.headers.get('set-cookie').split(';')[0];
			assert.equal((await post('/account/logout', {}, initial)).status, 303);
			assert.ok(
				(
					await (await request('/', { headers: { cookie: initial } })).text()
				).includes('log in'),
			);
			const cookie = session(await post('/account/login', { email, password }));
			if (bench) {
				await benchmark(cookie, workers, reuse);
				if (compare) await benchmark(cookie, workers, reuse, true);
			} else await check(cookie);
		} finally {
			if (child.exitCode === null) {
				const stopped = once(child, 'exit');
				child.kill();
				await stopped;
			}
		}
	}
