import { env } from "cloudflare:test";
import { expect, it } from "vitest";
import { opsMailProvisioning } from "../../ops-mail-provisioning";

it("only assigns and revokes delegated mailboxes for an approved workspace", async () => {
	const email = "employee@from-trees.com";
	const delegated = "unmatched@from-trees.com";
	const other = "private@from-trees.com";
	const bindings = {
		...env,
		OPS_MAILBOX_SCOPES: JSON.stringify({ ops: [delegated], other: [other] }),
	};
	for (const address of [delegated, other])
		await env.BUCKET.put(`mailboxes/${address}.json`, "{}");
	const send = (workspace: string, method: string, mailbox = delegated) =>
		opsMailProvisioning(
			new Request(
				"https://mail.internal/assignments?" +
					new URLSearchParams({ workspace, email, mailbox }),
				{ method },
			),
			bindings,
		);
	expect((await send("unknown", "GET")).status).toBe(403);
	expect((await send("ops", "PUT", other)).status).toBe(403);
	expect((await send("ops", "PUT")).status).toBe(200);
	expect(await (await send("ops", "GET")).json()).toEqual({
		mailboxes: [{ address: delegated, assigned: true, available: true }],
	});
	expect((await send("other", "DELETE")).status).toBe(403);
	expect((await send("ops", "DELETE")).status).toBe(200);
	expect(await (await send("ops", "GET")).json()).toEqual({
		mailboxes: [{ address: delegated, assigned: false, available: true }],
	});
});
