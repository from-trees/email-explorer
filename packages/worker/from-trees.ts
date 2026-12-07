import { EmailExplorer } from "./src/index";

export { MailboxDO } from "./src/durableObject/index";

export default EmailExplorer({
	auth: { registerEnabled: false },
	outbound: "smtp2go",
	custos: {
		issuer: "https://signin.from-trees.com",
		clientId: "email-explorer-web",
		origin: "https://ee.from-trees.com",
		mailbox: "test@ee.from-trees.com",
	},
});
