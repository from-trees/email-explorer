import { EmailExplorer } from "./src/index";

export { OpsMailProvisioning } from "./ops-mail-provisioning";
export { MailboxDO } from "./src/durableObject/index";

export default EmailExplorer({
	auth: { registerEnabled: false },
	outbound: "smtp2go",
	custos: {
		issuer: "https://signin.from-trees.com",
		clientId: "email-explorer-web",
		origin: "https://mail.from-trees.com",
		mailbox: "postmaster@from-trees.com",
		mailDomain: "from-trees.com",
		catchAllMailbox: "unmatched@from-trees.com",
	},
});
