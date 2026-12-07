import { createExecutionContext, env, fetchMock } from "cloudflare:test";
import { afterEach, beforeEach, expect, it } from "vitest";
import { EmailExplorer } from "../../src/index";

const mailbox = "pilot@mail.example.com";
const origin = "https://mail.example.com";
const issuer = "https://id.example.com";
const owner = "owner@example.com";
const app = EmailExplorer({
	outbound: "smtp2go",
	custos: { issuer, clientId: "webmail", origin, mailbox },
});
const bindings = { ...env, SMTP2GO_API_KEY: "synthetic-key" };
const recipients = ["first@example.com", "second@example.com"];
const draft = {
	from: mailbox,
	to: recipients,
	subject: "SMTP2GO test",
	text: "Example body",
	html: '<img src="cid:logo" alt="logo">',
	attachments: [
		{
			filename: "logo.png",
			content: "/wA=",
			type: "image/png",
			disposition: "inline",
			contentId: "logo",
		},
	],
};

let session: string;
let thread: string;
beforeEach(async () => {
	fetchMock.activate();
	fetchMock.disableNetConnect();
	const auth = env.MAILBOX.get(env.MAILBOX.idFromName("AUTH"));
	const user = await auth.loginCustosPilot(
		issuer,
		"pilot-owner",
		owner,
		owner,
		mailbox,
	);
	if (!user) throw new Error("Could not create the pilot owner fixture");
	session = user.id;
	await env.BUCKET.put(`mailboxes/${mailbox}.json`, "{}");
	const stored = env.MAILBOX.get(env.MAILBOX.idFromName(mailbox));
	thread = crypto.randomUUID();
	await stored.createEmail(
		"inbox",
		{
			id: thread,
			subject: "Original",
			sender: "first@example.com",
			recipient: mailbox,
			date: new Date().toISOString(),
			body: "Original body",
		},
		[],
	);
});
afterEach(() => fetchMock.deactivate());

function request(path: string, options?: RequestInit, provider = bindings) {
	const headers = new Headers(options?.headers);
	headers.set("Cookie", `__Host-ee-session=${session}`);
	return app.fetch(
		new Request(`${origin}/api/v1/mailboxes/${mailbox}/emails${path}`, {
			...options,
			headers,
		}),
		provider,
		createExecutionContext(),
	);
}

const send = (body = draft) => ({
	method: "POST",
	headers: { "Content-Type": "application/json" },
	body: JSON.stringify(body),
});

it.each(["compose", "reply", "forward"])(
	"sends %s through SMTP2GO and stores the binary Sent attachment",
	async (route) => {
		const path = route === "compose" ? "" : `/${thread}/${route}`;
		let requestBody: unknown;
		fetchMock
			.get("https://api.smtp2go.com")
			.intercept({
				method: "POST",
				path: "/v3/email/send",
				headers: { "x-smtp2go-api-key": "synthetic-key" },
			})
			.reply((options) => {
				requestBody = options.body;
				return {
					statusCode: 200,
					data: { data: { succeeded: 2, failed: 0 } },
					responseOptions: { headers: { "Content-Type": "application/json" } },
				};
			});

		const response = await request(path, send());
		expect(response.status).toBe(201);
		fetchMock.assertNoPendingInterceptors();
		const raw =
			typeof requestBody === "string"
				? requestBody
				: new TextDecoder().decode(requestBody as Uint8Array);
		const message = JSON.parse(raw);
		expect(message).toMatchObject({
			sender: mailbox,
			to: recipients,
			subject: draft.subject,
			text_body: draft.text,
			html_body: draft.html,
			inlines: [{ filename: "logo", fileblob: "/wA=", mimetype: "image/png" }],
		});
		if (route === "reply") {
			expect(message.custom_headers).toContainEqual({
				header: "In-Reply-To",
				value: `<${thread}>`,
			});
		}
		const sent = await request("?folder=sent");
		expect(await sent.json()).toMatchObject([
			{ recipient: recipients.join(", "), subject: draft.subject },
		]);
		const objects = await env.BUCKET.list({ prefix: "attachments/" });
		const entry = objects.objects[0];
		if (!entry) throw new Error("Sent attachment not stored");
		const object = await env.BUCKET.get(entry.key);
		if (!object) throw new Error("Sent attachment not readable");
		expect(Array.from(new Uint8Array(await object.arrayBuffer()))).toEqual([
			255, 0,
		]);
	},
);

it("rejects another sender and fails closed when the activation secret is missing", async () => {
	expect(
		(await request("", send({ ...draft, from: "wrong@example.com" }))).status,
	).toBe(400);
	expect(
		(await request("", send(), { ...bindings, SMTP2GO_API_KEY: "" })).status,
	).toBe(503);
});

it("does not add a Sent copy when SMTP2GO rejects the message", async () => {
	fetchMock
		.get("https://api.smtp2go.com")
		.intercept({ method: "POST", path: "/v3/email/send" })
		.reply(
			200,
			{ data: { succeeded: 0, failed: 2 } },
			{ headers: { "Content-Type": "application/json" } },
		);
	expect((await request("", send())).status).toBe(502);
	expect(await (await request("?folder=sent")).json()).toEqual([]);
});
