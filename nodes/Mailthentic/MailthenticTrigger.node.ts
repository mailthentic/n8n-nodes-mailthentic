import { createHmac, timingSafeEqual } from 'node:crypto';

import type {
	IDataObject,
	IHookFunctions,
	INodeType,
	INodeTypeDescription,
	IWebhookFunctions,
	IWebhookResponseData,
} from 'n8n-workflow';
import { NodeConnectionTypes } from 'n8n-workflow';

import { apiRequest } from './transport';

/** Mailthentic signs the raw request body with the secret it returned when the trigger subscribed. */
function hasValidSignature(rawBody: Buffer, signature: unknown, secret: string): boolean {
	const expected = Buffer.from(createHmac('sha256', secret).update(rawBody).digest('hex'));
	const received = Buffer.from(String(signature ?? ''));
	return received.length === expected.length && timingSafeEqual(received, expected);
}

async function removeHook(this: IHookFunctions, staticData: IDataObject): Promise<void> {
	await apiRequest.call(this, 'DELETE', `/hooks/${staticData.hookId}`, { allowedStatusCodes: [404] });
	for (const key of ['hookId', 'secret', 'targetUrl', 'event']) delete staticData[key];
}

export class MailthenticTrigger implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Mailthentic Trigger',
		name: 'mailthenticTrigger',
		icon: { light: 'file:../../icons/mailthentic.svg', dark: 'file:../../icons/mailthentic.dark.svg' },
		group: ['trigger'],
		version: 1,
		subtitle: '={{$parameter["event"]}}',
		description: 'Starts the workflow when a Mailthentic list finishes or a verification fails',
		defaults: { name: 'Mailthentic Trigger' },
		inputs: [],
		outputs: [NodeConnectionTypes.Main],
		credentials: [{ name: 'mailthenticApi', required: true }],
		webhooks: [{ name: 'default', httpMethod: 'POST', responseMode: 'onReceived', path: 'webhook' }],
		properties: [
			{
				displayName: 'This trigger needs a monthly or yearly Mailthentic plan',
				name: 'planNotice',
				type: 'notice',
				default: '',
			},
			{
				displayName: 'Event',
				name: 'event',
				type: 'options',
				required: true,
				options: [
					{
						name: 'List Finished',
						value: 'job.completed',
						description: 'Every address in a list has been checked',
					},
					{
						name: 'Verification Failed',
						value: 'job.failed',
						description: 'A list or a single check could not be finished',
					},
				],
				default: 'job.completed',
				description: 'What starts the workflow',
			},
		],
	};

	webhookMethods = {
		default: {
			async checkExists(this: IHookFunctions): Promise<boolean> {
				const data = this.getWorkflowStaticData('node');
				return (
					Boolean(data.hookId) &&
					data.targetUrl === this.getNodeWebhookUrl('default') &&
					data.event === this.getNodeParameter('event')
				);
			},

			async create(this: IHookFunctions): Promise<boolean> {
				const targetUrl = this.getNodeWebhookUrl('default') as string;
				const event = this.getNodeParameter('event') as string;
				const staticData = this.getWorkflowStaticData('node');
				// Left over when the webhook URL or the event changed.
				if (staticData.hookId) await removeHook.call(this, staticData);
				const hook = await apiRequest.call(this, 'POST', '/hooks', { body: { target_url: targetUrl, event } });
				Object.assign(staticData, {
					hookId: hook.id,
					secret: hook.secret,
					targetUrl,
					event,
				});
				return true;
			},

			async delete(this: IHookFunctions): Promise<boolean> {
				const data = this.getWorkflowStaticData('node');
				if (data.hookId) await removeHook.call(this, data);
				return true;
			},
		},
	};

	async webhook(this: IWebhookFunctions): Promise<IWebhookResponseData> {
		const { secret } = this.getWorkflowStaticData('node');
		if (secret) {
			const signature = this.getHeaderData()['x-webhook-signature'];
			if (!hasValidSignature(this.getRequestObject().rawBody, signature, String(secret))) {
				this.getResponseObject().status(401).json({ error: 'Invalid signature' });
				return { noWebhookResponse: true };
			}
		}

		const body = this.getBodyData() as IDataObject;
		if (body.event !== this.getNodeParameter('event')) return {};
		return { workflowData: [this.helpers.returnJsonArray(body)] };
	}
}
