import { createExecutionContext, env, fetchMock } from "cloudflare:test";
import { afterEach, beforeEach, expect, it } from "vitest";
import { EmailExplorer } from "../../src/index";

const issuer = "https://id.example.com";
const origin = "https://mail.example.com";
const mailbox = "pilot@mail.example.com";
const ownerEmail = "owner@example.com";
const employeeEmail = "employee@example.com";
const address = "employee@mail.example.com";
const worker = "employee-mail-fixture";
const adminPath = "/api/v1/custos-admin/mailboxes";
const rulesPath = "/client/v4/zones/fixture-zone/email/routing/rules";
const binding = {
	...env,
	EMAIL_ROUTING_ZONE_ID: "fixture-zone",
	EMAIL_ROUTING_WORKER: worker,
	EMAIL_ROUTING_API_TOKEN: "fixture-token",
};
const app = EmailExplorer({
	custos: { issuer, origin, mailbox, clientId: "webmail" },
});

function request(
	path: string,
	session: string,
	method = "GET",
	body?: object,
	callerOrigin = origin,
) {
	return app.fetch(
		new Request(origin + path, {
			method,
			body: body ? JSON.stringify(body) : undefined,
			headers: {
				Cookie: `__Host-ee-session=${session}`,
				Origin: callerOrigin,
				"Content-Type": "application/json",
			},
		}),
		binding,
		createExecutionContext(),
	);
}

let owner: string;
const auth = () => env.MAILBOX.get(env.MAILBOX.idFromName("AUTH"));

beforeEach(async () => {
	fetchMock.activate();
	fetchMock.disableNetConnect();
	const session = await auth().loginCustos(
		issuer,
		"owner-id",
		ownerEmail,
		ownerEmail,
		mailbox,
	);
	if (!session) throw new Error("Could not create owner session");
	owner = session.id;
	await env.BUCKET.put(`mailboxes/${mailbox}.json`, "{}");
});
afterEach(() => fetchMock.deactivate());

it("provisions one exact route for concurrent owner requests and lets only assigned identities open mail", async () => {
	expect(
		(
			await request(adminPath, owner, "POST", {
				localPart: "admin@from-trees.com",
			})
		).status,
	).toBe(400);
	expect(
		(
			await request(
				adminPath,
				owner,
				"POST",
				{ localPart: "employee" },
				"https://other.example.com",
			)
		).status,
	).toBe(403);
	expect(
		await auth().loginCustos(
			issuer,
			"employee-id",
			employeeEmail,
			ownerEmail,
			mailbox,
		),
	).toBeNull();
	const cf = fetchMock.get("https://api.cloudflare.com");
	cf.intercept({ path: `${rulesPath}?page=1&per_page=50` }).reply(200, {
		success: true,
		result: [],
	});
	let routingBody: unknown;
	cf.intercept({
		path: rulesPath,
		method: "POST",
		headers: { authorization: "Bearer fixture-token" },
	}).reply((options) => {
		routingBody = options.body;
		return {
			statusCode: 200,
			data: { success: true, result: { id: "route" } },
		};
	});

	const results = await Promise.all([
		request(adminPath, owner, "POST", { localPart: "Employee" }),
		request(adminPath, owner, "POST", { localPart: "employee" }),
	]);
	expect(results.map((response) => response.status)).toEqual([201, 201]);
	const raw =
		typeof routingBody === "string"
			? routingBody
			: new TextDecoder().decode(routingBody as Uint8Array);
	expect(JSON.parse(raw)).toMatchObject({
		matchers: [{ type: "literal", field: "to", value: address }],
		actions: [{ type: "worker", value: [worker] }],
	});
	fetchMock.assertNoPendingInterceptors();

	const assignmentPath = `${adminPath}/${encodeURIComponent(address)}/assignments`;
	expect(
		(
			await request(assignmentPath, owner, "PUT", {
				email: "Employee@Example.com",
			})
		).status,
	).toBe(204);
	expect(
		(await request(assignmentPath, owner, "PUT", { email: employeeEmail }))
			.status,
	).toBe(204);
	const employee = await auth().loginCustos(
		issuer,
		"employee-id",
		employeeEmail,
		ownerEmail,
		mailbox,
	);
	if (!employee) throw new Error("Assigned employee could not sign in");
	expect(employee.isAdmin).toBe(false);
	expect(
		await auth().loginCustos(
			issuer,
			"different-subject",
			employeeEmail,
			ownerEmail,
			mailbox,
		),
	).toBeNull();

	const rawMessage = new TextEncoder().encode(
		"From: sender@example.com\r\nTo: list@example.org\r\nSubject: Employee message\r\n\r\nExample body",
	);
	await app.email(
		{
			to: address,
			raw: new Blob([rawMessage]).stream(),
			rawSize: rawMessage.byteLength,
		},
		binding,
	);
	const mailboxes = await request("/api/v1/mailboxes", employee.id);
	expect(await mailboxes.json()).toMatchObject([{ email: address }]);
	const employeeInbox = `/api/v1/mailboxes/${address}/emails?folder=inbox`;
	expect(
		await (await request(employeeInbox, employee.id)).json(),
	).toMatchObject([{ subject: "Employee message", recipient: address }]);
	expect((await request(employeeInbox, owner)).status).toBe(403);
	expect((await request(adminPath, employee.id)).status).toBe(403);
	expect(
		(await request(`/api/v1/mailboxes/${mailbox}`, employee.id)).status,
	).toBe(403);
	const inventory = await request(adminPath, owner);
	expect(await inventory.json()).toMatchObject({
		domain: "mail.example.com",
		mailboxes: [
			{ address, assignees: [employeeEmail] },
			{ address: mailbox, assignees: [ownerEmail] },
		],
	});

	expect(
		(await request(assignmentPath, owner, "DELETE", { email: employeeEmail }))
			.status,
	).toBe(204);
	expect((await request(employeeInbox, employee.id)).status).toBe(403);
	expect(
		await auth().loginCustos(
			issuer,
			"employee-id",
			employeeEmail,
			ownerEmail,
			mailbox,
		),
	).toBeNull();
});

it("leaves another service’s existing route alone", async () => {
	fetchMock
		.get("https://api.cloudflare.com")
		.intercept({ path: `${rulesPath}?page=1&per_page=50` })
		.reply(200, {
			success: true,
			result: [
				{
					enabled: true,
					matchers: [{ type: "literal", field: "to", value: address }],
					actions: [{ type: "forward", value: ["other@example.com"] }],
				},
			],
		});
	expect(
		(await request(adminPath, owner, "POST", { localPart: "employee" })).status,
	).toBe(409);
	expect(await env.BUCKET.head(`mailboxes/${address}.json`)).toBeNull();
});
