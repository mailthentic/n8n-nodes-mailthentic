import type {
	IAuthenticateGeneric,
	Icon,
	ICredentialTestRequest,
	ICredentialType,
	INodeProperties,
} from 'n8n-workflow';

export class MailthenticApi implements ICredentialType {
	name = 'mailthenticApi';

	displayName = 'Mailthentic API';

	icon: Icon = {
		light: 'file:../icons/mailthentic.svg',
		dark: 'file:../icons/mailthentic.dark.svg',
	};

	documentationUrl = 'https://github.com/mailthentic/n8n-nodes-mailthentic#credentials';

	properties: INodeProperties[] = [
		{
			displayName: 'API Key',
			name: 'apiKey',
			type: 'string',
			typeOptions: { password: true },
			required: true,
			default: '',
			description: 'Create a key in your Mailthentic dashboard. It needs the verify:read and verify:write scopes.',
		},
	];

	authenticate: IAuthenticateGeneric = {
		type: 'generic',
		properties: {
			headers: {
				Authorization: '=Bearer {{$credentials.apiKey}}',
			},
		},
	};

	test: ICredentialTestRequest = {
		request: {
			baseURL: 'https://mailthentic.com/api',
			url: '/me',
		},
	};
}
