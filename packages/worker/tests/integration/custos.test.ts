import { createExecutionContext, env, fetchMock } from "cloudflare:test";
import { afterEach, beforeEach, expect, it } from "vitest";
import { EmailExplorer } from "../../src/index";

const issuer = "https://identity.example.com";
const origin = "https://mail.example.com";
const mailbox = "pilot@mail.example.com";
const email = "owner@example.com";
const clientId = "webmail";
const authPath = "/api/v1/auth/custos";
const app = EmailExplorer({
	auth: { registerEnabled: false },
	custos: { issuer, clientId, origin, mailbox },
});
const bindings = { ...env, CUSTOS_PILOT_OWNER_EMAIL: email };
const fetchApp = (path: string, options?: RequestInit) =>
	app.fetch(
		new Request(origin + path, options),
		bindings,
		createExecutionContext(),
	);

beforeEach(() => {
	fetchMock.activate();
	fetchMock.disableNetConnect();
	fetchMock
		.get(issuer)
		.intercept({ path: "/.well-known/openid-configuration" })
		.reply(
			200,
			{
				issuer,
				authorization_endpoint: issuer + "/authorize",
				token_endpoint: issuer + "/token",
				jwks_uri: issuer + "/jwks",
				response_types_supported: ["code"],
				id_token_signing_alg_values_supported: ["RS256"],
			},
			{ headers: { "Content-Type": "application/json" } },
		)
		.persist();
});
afterEach(() => fetchMock.deactivate());

function base64url(data: Uint8Array) {
	return btoa(String.fromCharCode(...data))
		.replaceAll("+", "-")
		.replaceAll("/", "_")
		.replace(/=+$/, "");
}

it("signs the designated owner in and shows the message addressed to the SMTP envelope", async () => {
	const start = await fetchApp(authPath + "/login");
	expect(start.status).toBe(302);
	const authorize = new URL(start.headers.get("location")!);
	expect(authorize.searchParams.get("code_challenge_method")).toBe("S256");
	const flow = start.headers.get("set-cookie")!.split(";")[0];

	const keys = await crypto.subtle.generateKey(
		{
			name: "RSASSA-PKCS1-v1_5",
			hash: "SHA-256",
			modulusLength: 2048,
			publicExponent: new Uint8Array([1, 0, 1]),
		},
		true,
		["sign", "verify"],
	);
	const publicKey = await crypto.subtle.exportKey("jwk", keys.publicKey);
	const now = Math.floor(Date.now() / 1000);
	const encode = (value: object) =>
		base64url(new TextEncoder().encode(JSON.stringify(value)));
	const body =
		encode({ alg: "RS256", kid: "fixture" }) +
		"." +
		encode({
			iss: issuer,
			aud: clientId,
			sub: "owner-id",
			iat: now,
			exp: now + 120,
			nonce: authorize.searchParams.get("nonce"),
			email,
			email_verified: true,
		});
	const sig = await crypto.subtle.sign(
		"RSASSA-PKCS1-v1_5",
		keys.privateKey,
		new TextEncoder().encode(body),
	);
	const headers = { "Content-Type": "application/json" };
	fetchMock
		.get(issuer)
		.intercept({ path: "/jwks" })
		.reply(
			200,
			{
				keys: [{ ...publicKey, kid: "fixture", alg: "RS256" }],
			},
			{ headers },
		);
	fetchMock
		.get(issuer)
		.intercept({ method: "POST", path: "/token" })
		.reply(
			200,
			{
				id_token: body + "." + base64url(new Uint8Array(sig)),
				token_type: "Bearer",
				access_token: "synthetic",
			},
			{ headers },
		);

	const state = authorize.searchParams.get("state");
	const callback = await fetchApp(
		authPath + "/callback?code=fixture&state=" + state,
		{
			headers: { cookie: flow! },
		},
	);
	expect(callback.headers.get("location")).toBe("/");
	const cookie = callback.headers
		.getSetCookie()
		.find((value) => value.startsWith("__Host-ee-session="))!
		.split(";")[0];

	const raw = new TextEncoder().encode(
		"From: sender@example.com\r\nTo: mailing-list@example.com\r\nSubject: Envelope message\r\n\r\nTest body",
	);
	await app.email(
		{ to: mailbox, raw: new Blob([raw]).stream(), rawSize: raw.length },
		bindings,
	);
	const inbox = await fetchApp(
		"/api/v1/mailboxes/" + mailbox + "/emails?folder=inbox",
		{
			headers: { cookie: cookie! },
		},
	);
	expect(inbox.status).toBe(200);
	expect(await inbox.json()).toMatchObject([
		{ subject: "Envelope message", recipient: mailbox },
	]);

	const auth = env.MAILBOX.get(env.MAILBOX.idFromName("AUTH"));
	expect(
		await auth.loginCustos(issuer, "different-id", email, email, mailbox),
	).toBeNull();
	expect(
		await auth.loginCustos(
			issuer,
			"owner-id",
			"renamed@example.com",
			email,
			mailbox,
		),
	).toBeTruthy();
});

it("rejects a callback with the wrong state and disables password login", async () => {
	const start = await fetchApp(authPath + "/login");
	const flow = start.headers.get("set-cookie")!.split(";")[0];
	const response = await fetchApp(
		authPath + "/callback?code=fixture&state=wrong",
		{
			headers: { cookie: flow! },
		},
	);
	expect(response.headers.get("location")).toBe("/login?custos_error=1");
	expect(
		response.headers
			.getSetCookie()
			.some((cookie) => cookie.startsWith("__Host-ee-session=")),
	).toBe(false);
	expect(
		(await fetchApp("/api/v1/auth/login", { method: "POST" })).status,
	).toBe(404);
});

it("rejects incoming mail for an unprovisioned envelope address", async () => {
	let rejection: string | undefined;
	await app.email(
		{
			to: "other@mail.example.com",
			raw: new ReadableStream(),
			rawSize: 0,
			setReject: (reason) => {
				rejection = reason;
			},
		},
		bindings,
	);
	expect(rejection).toBe("Unknown mailbox");
	expect((await env.BUCKET.list({ prefix: "mailboxes/" })).objects).toEqual([]);
});

it("uses the mail domain for exact and catch-all delivery and preserves the envelope recipient", async () => {
	const primary = "postmaster@example.com";
	const catchAll = "unmatched@example.com";
	const unknown = "typo+tag@example.com";
	const worker = EmailExplorer({
		custos: {
			issuer,
			clientId,
			origin,
			mailbox: primary,
			mailDomain: "example.com",
			catchAllMailbox: catchAll,
		},
	});
	const raw = new TextEncoder().encode(
		"From: Sender <sender@outside.example>\r\nTo: different@outside.example\r\nSubject: Test\r\n\r\nBody\r\n",
	);
	const reject = (reason: string) => {
		throw new Error(reason);
	};
	for (const to of [primary, unknown]) {
		await worker.email(
			{
				to,
				raw: new Blob([raw]).stream(),
				rawSize: raw.length,
				setReject: reject,
			},
			bindings,
		);
	}

	const primaryInbox = env.MAILBOX.get(env.MAILBOX.idFromName(primary));
	const catchAllInbox = env.MAILBOX.get(env.MAILBOX.idFromName(catchAll));
	expect(await primaryInbox.getEmails({ folder: "inbox" })).toMatchObject([
		{ recipient: primary },
	]);
	expect(await catchAllInbox.getEmails({ folder: "inbox" })).toMatchObject([
		{ recipient: unknown },
	]);

	let rejection: string | undefined;
	await worker.email(
		{
			to: "typo@mail.example.com",
			raw: new ReadableStream(),
			rawSize: 0,
			setReject: (reason) => {
				rejection = reason;
			},
		},
		bindings,
	);
	expect(rejection).toBe("Unknown mailbox");
	expect(await catchAllInbox.getEmails({ folder: "inbox" })).toHaveLength(1);
});
