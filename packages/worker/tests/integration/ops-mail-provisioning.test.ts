import { env, fetchMock } from "cloudflare:test";
import { expect, it } from "vitest";
import { opsMailProvisioning } from "../../ops-mail-provisioning";

it("provisions only the user's own new mailbox, safely retries, and never takes over a shared mailbox", async () => {
	const address = "new-employee@from-trees.com";
	const shared = "shared@from-trees.com";
	const bindings = {
		...env,
		OPS_PERSONAL_MAIL_WORKSPACES: JSON.stringify(["ops", "other"]),
		EMAIL_ROUTING_ZONE_ID: "fixture-zone",
		EMAIL_ROUTING_WORKER: "employee-mail-fixture",
		EMAIL_ROUTING_API_TOKEN: "fixture-token",
	};
	await env.BUCKET.put(`mailboxes/${shared}.json`, "{}");
	const send = (
		workspace: string,
		method: string,
		email = address,
		user = "new-user",
	) =>
		opsMailProvisioning(
			new Request(
				"https://mail.internal/personal?" +
					new URLSearchParams({
						workspace,
						scope: workspace,
						email,
						user,
					}),
				{ method },
			),
			bindings,
		);
	expect((await send("unknown", "GET")).status).toBe(403);
	expect((await send("ops", "PUT", shared)).status).toBe(409);
	expect((await send("ops", "PUT", "unmatched@from-trees.com")).status).toBe(
		400,
	);

	fetchMock.activate();
	fetchMock.disableNetConnect();
	try {
		const rules = fetchMock.get("https://api.cloudflare.com");
		const path = "/client/v4/zones/fixture-zone/email/routing/rules";
		rules
			.intercept({ path: `${path}?page=1&per_page=50` })
			.reply(200, { success: true, result: [] });
		rules.intercept({ path, method: "POST" }).reply(({ body }) => {
			const value =
				typeof body === "string"
					? body
					: new TextDecoder().decode(body as Uint8Array);
			expect(JSON.parse(value).matchers[0].value).toBe(address);
			return { statusCode: 200, data: { success: true } };
		});

		expect(await (await send("ops", "PUT")).json()).toEqual({
			address,
			state: "active",
		});
		expect(await (await send("ops", "PUT")).json()).toEqual({
			address,
			state: "active",
		});
		expect((await send("other", "DELETE")).status).toBe(409);
		expect((await send("ops", "PUT", "another@from-trees.com")).status).toBe(
			409,
		);
		expect((await send("ops", "DELETE")).status).toBe(200);
		expect(await (await send("ops", "GET")).json()).toEqual({
			address,
			state: "revoked",
		});
		expect(await env.BUCKET.head(`mailboxes/${address}.json`)).not.toBeNull();
		fetchMock.assertNoPendingInterceptors();
	} finally {
		fetchMock.deactivate();
	}
});
