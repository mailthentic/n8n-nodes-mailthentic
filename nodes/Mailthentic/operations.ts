import type { IDataObject, IExecuteFunctions } from 'n8n-workflow';
import { NodeOperationError, sleep } from 'n8n-workflow';

import { apiRequest, buildMultipart } from './transport';

const POLL_INTERVAL_MS = 3000;
const JOB_ID_PATTERN = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const EMAIL_SEPARATORS = /[\s,;]+/;

function simplifyResult(result: IDataObject): IDataObject {
	return {
		email: result.email,
		status: result.status,
		bucket: result.bucket,
		recommendation: result.display_recommendation,
		confidence_score: result.confidence_score,
		reason: result.reason,
		is_catch_all: result.is_catch_all,
		mailbox_confirmed: result.mailbox_confirmed,
		domain: result.domain,
	};
}

function simplifyJob(job: IDataObject): IDataObject {
	if (job.result) return { ...simplifyResult(job.result as IDataObject), job_id: job.job_id };
	const counts = (job.counts ?? {}) as IDataObject;
	return {
		job_id: job.job_id,
		state: job.state,
		progress_percent: job.progress_percent,
		total_items: job.total_items,
		processed_items: job.processed_items,
		valid: counts.deliverable,
		risky: counts.risky,
		invalid: counts.invalid,
		unknown: counts.unknown,
		error_message: job.error_message,
	};
}

/** Array elements stay whole, so one malformed address cannot turn into several or hide the others. */
function parseEmails(raw: string | string[]): string[] {
	const emails = Array.isArray(raw)
		? raw.map((email) => String(email ?? '').trim())
		: String(raw ?? '').split(EMAIL_SEPARATORS);
	return emails.filter(Boolean);
}

/** Mailthentic reads the file type from the extension, which some nodes leave out of the name. */
function getFileName(fileName = 'list', fileExtension = 'csv'): string {
	return /\.[a-z0-9]+$/i.test(fileName) ? fileName : `${fileName}.${fileExtension}`;
}

function toCsv(emails: string[]): string {
	return ['email', ...emails.map((email) => `"${email.replace(/"/g, '""')}"`), ''].join('\n');
}

function getJobId(context: IExecuteFunctions, itemIndex: number): string {
	const jobId = String(context.getNodeParameter('jobId', itemIndex)).trim();
	if (!JOB_ID_PATTERN.test(jobId)) {
		throw new NodeOperationError(context.getNode(), "The 'Job ID' is not valid", {
			itemIndex,
			description: "Use the 'job_id' returned by List > Verify, or 'data.uuid' from the Mailthentic Trigger.",
		});
	}
	return jobId;
}

export async function verifyEmail(this: IExecuteFunctions, itemIndex: number): Promise<IDataObject[]> {
	const email = String(this.getNodeParameter('email', itemIndex) ?? '').trim();
	const simplify = this.getNodeParameter('simplify', itemIndex) as boolean;
	const options = this.getNodeParameter('options', itemIndex, {}) as { timeout?: number };
	if (!email) {
		throw new NodeOperationError(this.getNode(), "The 'Email' field is empty", { itemIndex });
	}

	const job = await apiRequest.call(this, 'POST', '/verify/single', { body: { email }, itemIndex });
	const jobId = String(job.job_id);
	const deadline = Date.now() + (options.timeout ?? 120) * 1000;

	while (Date.now() < deadline) {
		await sleep(POLL_INTERVAL_MS);
		let status: IDataObject;
		try {
			status = await apiRequest.call(this, 'GET', `/jobs/${jobId}/status`, { itemIndex, retry: false });
		} catch {
			// The credit is already spent, so a missed poll must not lose the job.
			continue;
		}
		if (status.state === 'failed') {
			throw new NodeOperationError(this.getNode(), `${email} could not be checked`, {
				itemIndex,
				description: String(status.error_message || 'You can run the node again. A new check uses another credit.'),
			});
		}
		if (status.result) {
			const result = status.result as IDataObject;
			return [{ ...(simplify ? simplifyResult(result) : result), job_id: jobId }];
		}
	}

	return [{ email, status: 'pending', job_id: jobId }];
}

export async function verifyList(this: IExecuteFunctions, itemIndex: number): Promise<IDataObject[]> {
	const source = this.getNodeParameter('source', itemIndex) as string;
	const options = this.getNodeParameter('options', itemIndex, {}) as { label?: string };
	let file: { name: string; content: Buffer };

	if (source === 'file') {
		const binaryProperty = this.getNodeParameter('binaryPropertyName', itemIndex) as string;
		const binary = this.helpers.assertBinaryData(itemIndex, binaryProperty);
		file = {
			name: getFileName(binary.fileName, binary.fileExtension),
			content: await this.helpers.getBinaryDataBuffer(itemIndex, binaryProperty),
		};
	} else {
		const raw = this.getNodeParameter('emails', itemIndex) as string | string[];
		const emails = parseEmails(raw);
		if (!emails.length) {
			throw new NodeOperationError(this.getNode(), "The 'Email Addresses' field is empty", { itemIndex });
		}
		file = { name: 'n8n-list.csv', content: Buffer.from(toCsv(emails)) };
	}

	const { body, contentType } = buildMultipart(file, options.label ? { label: options.label } : {});
	const job = await apiRequest.call(this, 'POST', '/verify/bulk', {
		body,
		headers: { 'Content-Type': contentType },
		itemIndex,
	});
	return [{ job_id: job.job_id, total_items: job.total_items }];
}

export async function getList(this: IExecuteFunctions, itemIndex: number): Promise<IDataObject[]> {
	const jobId = getJobId(this, itemIndex);
	const simplify = this.getNodeParameter('simplify', itemIndex) as boolean;
	const job = await apiRequest.call(this, 'GET', `/jobs/${jobId}/status`, { itemIndex });
	return [simplify ? simplifyJob(job) : job];
}

export async function getListResults(this: IExecuteFunctions, itemIndex: number): Promise<IDataObject[]> {
	const jobId = getJobId(this, itemIndex);
	const simplify = this.getNodeParameter('simplify', itemIndex) as boolean;
	const returnAll = this.getNodeParameter('returnAll', itemIndex) as boolean;
	const limit = returnAll ? Infinity : (this.getNodeParameter('limit', itemIndex) as number);
	const results: IDataObject[] = [];
	let page = 1;
	let totalPages = 1;

	do {
		const response = await apiRequest.call(this, 'GET', `/jobs/${jobId}/results`, { qs: { page }, itemIndex });
		if (response.state !== 'done') {
			throw new NodeOperationError(this.getNode(), `This list is not finished yet (state: ${response.state})`, {
				itemIndex,
				description: "Start the workflow with the Mailthentic Trigger, or wait until List > Get returns the state 'done'.",
			});
		}
		if (page === 1 && response.notice) {
			this.addExecutionHints({ message: String(response.notice), type: 'warning', location: 'outputPane' });
		}
		results.push(...(response.results as IDataObject[]));
		totalPages = Number(response.total_pages);
		page++;
	} while (page <= totalPages && results.length < limit);

	return results.slice(0, limit).map((result) => (simplify ? simplifyResult(result) : result));
}

export async function getAccount(this: IExecuteFunctions, itemIndex: number): Promise<IDataObject[]> {
	const { name, credits } = await apiRequest.call(this, 'GET', '/me', { itemIndex });
	return [{ name, credits }];
}
