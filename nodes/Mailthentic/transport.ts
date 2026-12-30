import type {
	IDataObject,
	IExecuteFunctions,
	IHookFunctions,
	IHttpRequestMethods,
	IHttpRequestOptions,
	IN8nHttpFullResponse,
} from 'n8n-workflow';
import { NodeApiError, sleep } from 'n8n-workflow';

const BASE_URL = 'https://mailthentic.com/api';
const MAX_ATTEMPTS = 5;
const DEFAULT_RETRY_SECONDS = 5;
const MAX_RETRY_SECONDS = 60;

interface RequestExtras {
	body?: IDataObject | Buffer;
	headers?: IDataObject;
	qs?: IDataObject;
	itemIndex?: number;
	/** Status codes returned to the caller instead of being thrown. */
	allowedStatusCodes?: number[];
	/** Set to false when the caller does its own waiting. */
	retry?: boolean;
}

/** A 429 is refused before any credit is spent, so it is safe to repeat. A full list queue can take hours to clear. */
function shouldRetry(method: IHttpRequestMethods, statusCode: number, code: unknown): boolean {
	if (code === 'bulk_concurrency_limit') return false;
	return statusCode === 429 || (method === 'GET' && statusCode >= 500);
}

function retryDelayMs(body: IDataObject): number {
	const seconds = Number(body.retry_after) || DEFAULT_RETRY_SECONDS;
	return Math.min(Math.max(seconds, 1), MAX_RETRY_SECONDS) * 1000;
}

export async function apiRequest(
	this: IExecuteFunctions | IHookFunctions,
	method: IHttpRequestMethods,
	path: string,
	extras: RequestExtras = {},
): Promise<IDataObject> {
	const options: IHttpRequestOptions = {
		method,
		url: `${BASE_URL}${path}`,
		headers: { Accept: 'application/json', ...extras.headers },
		qs: extras.qs,
		body: extras.body,
		json: !Buffer.isBuffer(extras.body),
		returnFullResponse: true,
		ignoreHttpStatusErrors: true,
	};

	for (let attempt = 1; ; attempt++) {
		const response = (await this.helpers.httpRequestWithAuthentication.call(
			this,
			'mailthenticApi',
			options,
		)) as IN8nHttpFullResponse;
		const { statusCode } = response;
		const body = parseBody(response.body);

		if (statusCode < 400 || extras.allowedStatusCodes?.includes(statusCode)) return body;

		if (extras.retry !== false && attempt < MAX_ATTEMPTS && shouldRetry(method, statusCode, body.code)) {
			await sleep(retryDelayMs(body));
			continue;
		}

		throw new NodeApiError(
			this.getNode(),
			{ statusCode, ...body },
			{
				message: String(body.error ?? body.detail ?? `Mailthentic replied with status ${statusCode}`),
				description: body.error && body.detail ? String(body.detail) : undefined,
				httpCode: String(statusCode),
				itemIndex: extras.itemIndex,
			},
		);
	}
}

/** Bodies sent as a Buffer come back as text, and a proxy page may not be JSON at all. */
function parseBody(body: unknown): IDataObject {
	if (typeof body !== 'string') return (body ?? {}) as IDataObject;
	try {
		return JSON.parse(body) as IDataObject;
	} catch {
		return {};
	}
}

/** Builds a multipart body by hand, because verified nodes may not add dependencies. */
export function buildMultipart(
	file: { name: string; content: Buffer },
	fields: Record<string, string>,
): { body: Buffer; contentType: string } {
	const boundary = `----mailthentic${Date.now().toString(16)}${Math.random().toString(16).slice(2)}`;
	const fileName = file.name.replace(/["\r\n]/g, '_');
	const parts: Buffer[] = Object.entries(fields).map(([name, value]) =>
		Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`),
	);
	const fileHeader = Buffer.from(
		`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${fileName}"\r\n` +
			'Content-Type: application/octet-stream\r\n\r\n',
	);
	return {
		body: Buffer.concat([...parts, fileHeader, file.content, Buffer.from(`\r\n--${boundary}--\r\n`)]),
		contentType: `multipart/form-data; boundary=${boundary}`,
	};
}
