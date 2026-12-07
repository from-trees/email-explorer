import { EmailMessage } from "cloudflare:email";
import { buildMimeMessage, type MimeMessageOptions } from "./mime-builder";
import { isManagedAddress, mailboxDomain } from "./routing";
import type { Env } from "./types";

type SendFailure = { error: string; status: 400 | 500 | 502 | 503 };

export async function sendMailboxMessage(
	env: Env,
	mailboxId: string,
	message: MimeMessageOptions,
): Promise<SendFailure | null> {
	if (
		env.config?.custos &&
		(!isManagedAddress(mailboxId, mailboxDomain(env.config.custos)) ||
			message.from !== mailboxId)
	) {
		return { error: "Choose your own mailbox as the sender.", status: 400 };
	}

	const recipients = Array.isArray(message.to) ? message.to : [message.to];
	if (env.config?.outbound !== "smtp2go") {
		try {
			await env.SEND_EMAIL.send(
				new EmailMessage(
					message.from,
					recipients[0],
					buildMimeMessage(message),
				),
			);
			return null;
		} catch (error) {
			return { error: (error as Error).message, status: 500 };
		}
	}

	if (!env.SMTP2GO_API_KEY) {
		return { error: "Outbound email is awaiting sender setup.", status: 503 };
	}
	const references = message.references ?? [];
	if (
		[message.inReplyTo, ...references].some(
			(value) => value && /[\r\n]/.test(value),
		)
	) {
		return { error: "The email has an invalid threading header.", status: 400 };
	}

	const attachments = [];
	const inlines = [];
	for (const attachment of message.attachments ?? []) {
		const file = {
			filename: attachment.filename,
			fileblob: attachment.content,
			mimetype: attachment.type,
		};
		if (attachment.disposition === "inline" && attachment.contentId) {
			inlines.push({ ...file, filename: attachment.contentId });
		} else {
			attachments.push(file);
		}
	}
	const customHeaders = [];
	if (message.inReplyTo)
		customHeaders.push({
			header: "In-Reply-To",
			value: `<${message.inReplyTo}>`,
		});
	if (references.length) {
		customHeaders.push({
			header: "References",
			value: references.map((reference) => `<${reference}>`).join(" "),
		});
	}

	try {
		const response = await fetch("https://api.smtp2go.com/v3/email/send", {
			method: "POST",
			headers: {
				"X-Smtp2go-Api-Key": env.SMTP2GO_API_KEY,
				"Content-Type": "application/json",
			},
			redirect: "manual",
			signal: AbortSignal.timeout(15_000),
			body: JSON.stringify({
				sender: message.from,
				to: recipients,
				subject: message.subject,
				html_body: message.html,
				text_body: message.text,
				custom_headers: customHeaders,
				attachments,
				inlines,
			}),
		});
		if (response.ok) {
			const result = await response.json<{
				data?: { failed?: number; succeeded?: number };
			}>();
			if (result.data?.failed === 0 && (result.data?.succeeded ?? 0) > 0)
				return null;
		}
		console.error("SMTP2GO send not confirmed", { status: response.status });
	} catch {
		// The provider may already have received the message when the connection failed.
	}
	return {
		error:
			"SMTP2GO did not confirm delivery to all recipients. Check sending activity before retrying.",
		status: 502,
	};
}
