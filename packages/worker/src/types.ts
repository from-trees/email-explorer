export interface EmailExplorerOptions {
	auth?: {
		enabled?: boolean;
		registerEnabled?: boolean;
	};
	custos?: {
		issuer: string;
		clientId: string;
		origin: string;
		mailbox: string;
		mailDomain?: string;
		catchAllMailbox?: string;
	};
	outbound?: "smtp2go";
	accountRecovery?: {
		fromEmail: string;
	};
}

export interface Session {
	id: string;
	userId: string;
	email: string;
	isAdmin: boolean;
	expiresAt: number;
}

export interface User {
	id: string;
	email: string;
	isAdmin: boolean;
	createdAt: number;
	updatedAt: number;
}

export type Env = {
	MAILBOX: DurableObjectNamespace<import("./durableObject/index").MailboxDO>;
	BUCKET: R2Bucket;
	SEND_EMAIL: SendEmail;
	SMTP2GO_API_KEY?: string;
	EMAIL_ROUTING_API_TOKEN?: string;
	EMAIL_ROUTING_ZONE_ID?: string;
	EMAIL_ROUTING_WORKER?: string;
	CUSTOS_PILOT_OWNER_EMAIL?: string;
	config?: EmailExplorerOptions;
};
