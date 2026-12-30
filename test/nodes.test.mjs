import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createRequire } from 'node:module';
import { describe, test } from 'node:test';

const require = createRequire(import.meta.url);
const { Mailthentic } = require('../dist/nodes/Mailthentic/Mailthentic.node.js');
const { MailthenticTrigger } = require('../dist/nodes/Mailthentic/MailthenticTrigger.node.js');

const JOB_ID = '3f2b8c1e-5d7a-4e9b-8a6c-1d2e3f4a5b6c';
const RESULT = {
	email: 'a@example.com',
	status: 'deliverable_confirmed',
	bucket: 'valid',
	display_recommendation: 'Safe to Send',
	confidence_score: 98,
	reason: 'ok',
	is_catch_all: false,
	mailbox_confirmed: true,
	domain: 'example.com',
	mx_hosts: ['mx'],
};
const node = {
	id: '1',
	name: 'Mailthentic',
	type: 'mailthentic',
	typeVersion: 1,
	position: [0, 0],
	parameters: {},
};
const reply = (statusCode, body) => ({ statusCode, body, headers: {} });

/** A stand-in for n8n's execution context whose replies come from a queue. */
function context(params, replies, extra = {}) {
	const calls = [];
	const hints = [];
	const staticData = extra.staticData ?? {};
	return {
		calls,
		hints,
		staticData,
		getNode: () => node,
		getInputData: () => extra.items ?? [{ json: {} }],
		getNodeParameter: (name, index, fallback) => {
			const value = params[name] ?? fallback;
			return typeof value === 'function' ? value(index) : value;
		},
		continueOnFail: () => extra.continueOnFail ?? false,
		addExecutionHints: (hint) => hints.push(hint),
		getWorkflowStaticData: () => staticData,
		getNodeWebhookUrl: () => 'https://n8n.example.com/webhook/x',
		getBodyData: () => extra.body,
		helpers: {
			assertBinaryData: () => ({ fileName: 'my "list".csv' }),
			getBinaryDataBuffer: async () => Buffer.from('email\nb@example.com\n'),
			returnJsonArray: (json) => [{ json }],
			httpRequestWithAuthentication: async (credential, options) => {
				assert.equal(credential, 'mailthenticApi');
				calls.push(options);
				assert.ok(replies.length, `unexpected request ${options.method} ${options.url}`);
				return replies.shift();
			},
		},
	};
}
const run = (ctx) => new Mailthentic().execute.call(ctx);
const email = {
	resource: 'email',
	operation: 'verify',
	email: 'a@example.com',
	simplify: true,
	options: {},
};
const hooks = new MailthenticTrigger().webhookMethods.default;
const readForm = ({ body, headers }) =>
	new Response(body, { headers: { 'Content-Type': headers['Content-Type'] } }).formData();

describe('Mailthentic node', { concurrency: true }, () => {
	test('verifies an email and returns the simplified result', async () => {
		const ctx = context(email, [
			reply(202, { job_id: JOB_ID }),
			reply(200, { state: 'running' }),
			reply(200, { state: 'done', result: RESULT }),
		]);
		const [[item]] = await run(ctx);
		assert.equal(item.json.status, 'deliverable_confirmed');
		assert.equal(item.json.recommendation, 'Safe to Send');
		assert.equal(item.json.job_id, JOB_ID);
		assert.equal(item.json.mx_hosts, undefined);
		assert.ok(Object.keys(item.json).length <= 10);
		assert.deepEqual(ctx.calls[0].body, { email: 'a@example.com' });
	});

	test('returns the raw result when Simplify is off', async () => {
		const ctx = context({ ...email, simplify: false }, [
			reply(202, { job_id: JOB_ID }),
			reply(200, { state: 'done', result: RESULT }),
		]);
		assert.deepEqual((await run(ctx))[0][0].json.mx_hosts, ['mx']);
	});

	test('returns pending with the job ID after the timeout', async () => {
		const ctx = context({ ...email, options: { timeout: 1 } }, [
			reply(202, { job_id: JOB_ID }),
			reply(200, { state: 'running' }),
		]);
		assert.deepEqual((await run(ctx))[0][0].json, {
			email: 'a@example.com',
			status: 'pending',
			job_id: JOB_ID,
		});
	});

	test('repeats a rate-limited submission after the requested delay', async () => {
		const ctx = context(email, [
			reply(429, { error: 'slow', retry_after: 1 }),
			reply(202, { job_id: JOB_ID }),
			reply(200, { state: 'done', result: RESULT }),
		]);
		await run(ctx);
		assert.equal(ctx.calls.filter((call) => call.method === 'POST').length, 2);
	});

	test('never repeats a submission after a server fault, so credits are not spent twice', async () => {
		const ctx = context(email, [reply(502, '<html>')]);
		await assert.rejects(run(ctx), /status 502/);
		assert.equal(ctx.calls.length, 1);
	});

	test('keeps polling through a temporary server fault', async () => {
		const ctx = context(email, [
			reply(202, { job_id: JOB_ID }),
			reply(502, ''),
			reply(200, { state: 'done', result: RESULT }),
		]);
		assert.equal((await run(ctx))[0][0].json.bucket, 'valid');
	});

	test('returns pending instead of losing a paid check when every poll fails', async () => {
		const ctx = context({ ...email, options: { timeout: 1 } }, [
			reply(202, { job_id: JOB_ID }),
			reply(502, ''),
		]);
		assert.deepEqual((await run(ctx))[0][0].json, {
			email: 'a@example.com',
			status: 'pending',
			job_id: JOB_ID,
		});
	});

	test('returns the result of a finished single check from List > Get', async () => {
		const ctx = context({ resource: 'list', operation: 'get', jobId: JOB_ID, simplify: true }, [
			reply(200, { job_id: JOB_ID, state: 'done', result: RESULT }),
		]);
		const [[{ json }]] = await run(ctx);
		assert.equal(json.status, 'deliverable_confirmed');
		assert.equal(json.job_id, JOB_ID);
	});

	test('does not wait when too many lists are running', async () => {
		const ctx = context(
			{
				resource: 'list',
				operation: 'verify',
				source: 'emails',
				emails: 'a@example.com',
				options: {},
			},
			[reply(429, { error: 'Two lists are running.', code: 'bulk_concurrency_limit' })],
		);
		await assert.rejects(run(ctx), /Two lists are running/);
		assert.equal(ctx.calls.length, 1);
	});

	test('shows the API message and advice when a plan is needed', async () => {
		const ctx = context(
			{
				resource: 'list',
				operation: 'verify',
				source: 'emails',
				emails: 'a@example.com',
				options: {},
			},
			[
				reply(402, {
					error: 'This API call requires an active subscription.',
					detail: 'Subscribe to a plan.',
				}),
			],
		);
		await assert.rejects(run(ctx), (error) => {
			assert.equal(error.message, 'This API call requires an active subscription.');
			assert.equal(error.description, 'Subscribe to a plan.');
			assert.equal(error.httpCode, '402');
			return true;
		});
	});

	test('continues with the next item when asked to', async () => {
		const ctx = context(
			{ ...email, email: (index) => (index ? 'a@example.com' : '') },
			[reply(202, { job_id: JOB_ID }), reply(200, { state: 'done', result: RESULT })],
			{ continueOnFail: true, items: [{ json: {} }, { json: {} }] },
		);
		const [items] = await run(ctx);
		assert.match(items[0].json.error, /empty/);
		assert.equal(items[1].json.status, 'deliverable_confirmed');
		assert.deepEqual(items[1].pairedItem, { item: 1 });
	});

	test('submits typed addresses as a CSV upload', async () => {
		const ctx = context(
			{
				resource: 'list',
				operation: 'verify',
				source: 'emails',
				emails: 'a@example.com, b@example.com\nc@example.com',
				options: { label: 'Leads' },
			},
			[reply(202, { job_id: JOB_ID, total_items: 3 })],
		);
		assert.deepEqual((await run(ctx))[0][0].json, { job_id: JOB_ID, total_items: 3 });
		const form = await readForm(ctx.calls[0]);
		assert.equal(form.get('label'), 'Leads');
		assert.equal(
			await form.get('file').text(),
			'email\n"a@example.com"\n"b@example.com"\n"c@example.com"\n',
		);
	});

	test('keeps each array element in its own row, even when it is malformed', async () => {
		const emails = ['a@example.com', '"x', 'b@example.com,c@example.com', 'd@example.com'];
		const ctx = context(
			{ resource: 'list', operation: 'verify', source: 'emails', emails, options: {} },
			[reply(202, { job_id: JOB_ID })],
		);
		await run(ctx);
		const csv = await (await readForm(ctx.calls[0])).get('file').text();
		assert.equal(
			csv,
			'email\n"a@example.com"\n"""x"\n"b@example.com,c@example.com"\n"d@example.com"\n',
		);
	});

	test('returns only the name and credits of the account', async () => {
		const ctx = context({ resource: 'account', operation: 'get' }, [
			reply(200, { id: 1, email: 'o@example.com', name: 'O', credits: 5 }),
		]);
		assert.deepEqual((await run(ctx))[0][0].json, { name: 'O', credits: 5 });
	});

	test('submits a file from a previous node with a safe file name', async () => {
		const ctx = context(
			{
				resource: 'list',
				operation: 'verify',
				source: 'file',
				binaryPropertyName: 'data',
				options: {},
			},
			[reply(202, JSON.stringify({ job_id: JOB_ID, total_items: 1 }))],
		);
		assert.equal((await run(ctx))[0][0].json.job_id, JOB_ID);
		assert.equal((await readForm(ctx.calls[0])).get('file').name, 'my _list_.csv');
	});

	test('reads every result page and warns when results are withheld', async () => {
		const page = (n) =>
			reply(200, {
				state: 'done',
				page: n,
				total_pages: 2,
				results: [RESULT],
				notice: '5 more results are available.',
			});
		const ctx = context(
			{ resource: 'list', operation: 'getResults', jobId: JOB_ID, simplify: true, returnAll: true },
			[page(1), page(2)],
		);
		assert.equal((await run(ctx))[0].length, 2);
		assert.deepEqual(
			ctx.calls.map((call) => call.qs.page),
			[1, 2],
		);
		assert.equal(ctx.hints.length, 1);
	});

	test('refuses results of an unfinished list and an invalid job ID', async () => {
		const params = {
			resource: 'list',
			operation: 'getResults',
			jobId: JOB_ID,
			simplify: true,
			returnAll: false,
			limit: 1,
		};
		await assert.rejects(
			run(context(params, [reply(200, { state: 'running', results: [] })])),
			/not finished/,
		);
		await assert.rejects(run(context({ ...params, jobId: '../me' }, [])), /not valid/);
	});
});

describe('Mailthentic Trigger', () => {
	const params = { event: 'job.completed' };

	test('subscribes, recognises its subscription and unsubscribes', async () => {
		const ctx = context(params, [reply(201, { id: 7 }), reply(204, '')]);
		assert.equal(await hooks.checkExists.call(ctx), false);
		assert.equal(await hooks.create.call(ctx), true);
		assert.deepEqual(ctx.calls[0].body, {
			target_url: 'https://n8n.example.com/webhook/x',
			event: 'job.completed',
		});
		assert.equal(await hooks.checkExists.call(ctx), true);
		assert.equal(await hooks.delete.call(ctx), true);
		assert.match(ctx.calls[1].url, /\/hooks\/7$/);
		assert.deepEqual(ctx.staticData, {});
	});

	test('switches off when the subscription is already gone', async () => {
		const ctx = context(params, [reply(404, { error: 'Webhook not found.' })], {
			staticData: { hookId: 7 },
		});
		assert.equal(await hooks.delete.call(ctx), true);
	});

	test('removes the old subscription before replacing it', async () => {
		const staticData = { hookId: 7, event: 'job.failed' };
		const ctx = context(params, [reply(204, ''), reply(201, { id: 8, secret: 's' })], {
			staticData,
		});
		await hooks.create.call(ctx);
		assert.deepEqual(
			ctx.calls.map((call) => call.method),
			['DELETE', 'POST'],
		);
		assert.equal(staticData.hookId, 8);
		assert.equal(staticData.secret, 's');
	});

	test('refuses a call whose signature does not match', async () => {
		const trigger = new MailthenticTrigger();
		const body = { event: 'job.completed' };
		const rawBody = Buffer.from(JSON.stringify(body));
		const call = async (signature) => {
			let status = 200;
			const ctx = context(params, [], { body, staticData: { secret: 's' } });
			ctx.getHeaderData = () => ({ 'x-webhook-signature': signature });
			ctx.getRequestObject = () => ({ rawBody });
			ctx.getResponseObject = () => ({ status: (code) => ((status = code), { json: () => {} }) });
			return { result: await trigger.webhook.call(ctx), status: () => status };
		};
		const good = await call(createHmac('sha256', 's').update(rawBody).digest('hex'));
		assert.deepEqual(good.result.workflowData, [[{ json: body }]]);
		for (const signature of [undefined, 'bad', '0'.repeat(64)]) {
			const bad = await call(signature);
			assert.equal(bad.result.workflowData, undefined);
			assert.equal(bad.status(), 401);
		}
	});

	test('starts the workflow only for the chosen event', async () => {
		const trigger = new MailthenticTrigger();
		const body = { event: 'job.completed', data: { uuid: JOB_ID } };
		assert.deepEqual((await trigger.webhook.call(context(params, [], { body }))).workflowData, [
			[{ json: body }],
		]);
		assert.deepEqual(
			await trigger.webhook.call(context(params, [], { body: { event: 'credits.low' } })),
			{},
		);
	});
});
