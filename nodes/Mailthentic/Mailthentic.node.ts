import type {
	IDataObject,
	IExecuteFunctions,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
	JsonObject,
} from 'n8n-workflow';
import { NodeApiError, NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';

import { properties } from './descriptions';
import { getAccount, getList, getListResults, verifyEmail, verifyList } from './operations';

type Operation = (this: IExecuteFunctions, itemIndex: number) => Promise<IDataObject[]>;

const OPERATIONS: Record<string, Operation> = {
	'account:get': getAccount,
	'email:verify': verifyEmail,
	'list:get': getList,
	'list:getResults': getListResults,
	'list:verify': verifyList,
};

export class Mailthentic implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Mailthentic',
		name: 'mailthentic',
		icon: { light: 'file:../../icons/mailthentic.svg', dark: 'file:../../icons/mailthentic.dark.svg' },
		group: ['transform'],
		version: 1,
		subtitle: '={{$parameter["operation"] + ": " + $parameter["resource"]}}',
		description: 'Verify email addresses and lists with Mailthentic',
		defaults: { name: 'Mailthentic' },
		usableAsTool: true,
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		credentials: [{ name: 'mailthenticApi', required: true }],
		properties,
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const returnData: INodeExecutionData[] = [];

		for (let itemIndex = 0; itemIndex < items.length; itemIndex++) {
			try {
				const resource = this.getNodeParameter('resource', itemIndex) as string;
				const operation = this.getNodeParameter('operation', itemIndex) as string;
				const run = OPERATIONS[`${resource}:${operation}`];
				if (!run) {
					throw new NodeOperationError(this.getNode(), `'${operation}' is not available for '${resource}'`, {
						itemIndex,
					});
				}
				const results = await run.call(this, itemIndex);
				returnData.push(...results.map((json) => ({ json, pairedItem: { item: itemIndex } })));
			} catch (error) {
				if (this.continueOnFail()) {
					returnData.push({ json: { error: (error as Error).message }, pairedItem: { item: itemIndex } });
					continue;
				}
				if (error instanceof NodeOperationError) {
					throw new NodeOperationError(this.getNode(), error, { itemIndex });
				}
				throw new NodeApiError(this.getNode(), error as JsonObject, { itemIndex });
			}
		}

		return [returnData];
	}
}
