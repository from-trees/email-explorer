import { Hono } from "hono";
import { z } from "zod";
import { isManagedAddress, mailboxDomain } from "../routing";
import type { Env, Session } from "../types";

const createSchema = z.object({ localPart: z.string().trim().toLowerCase() });
const assignmentSchema = z.object({
	email: z.string().trim().toLowerCase().email(),
});

export const custosAdmin = new Hono<{
	Bindings: Env;
	Variables: { session?: Session; domain: string };
}>();

custosAdmin.use("*", async (c, next) => {
	const config = c.env.config?.custos;
	if (!config) return c.notFound();
	if (!c.get("session")?.isAdmin)
		return c.json({ error: "Administrator access is required." }, 403);
	if (c.req.method !== "GET" && c.req.header("Origin") !== config.origin) {
		return c.json(
			{ error: "Open the webmail admin page to manage mailboxes." },
			403,
		);
	}
	c.set("domain", mailboxDomain(config));
	await next();
});

custosAdmin.get("/mailboxes", async (c) => {
	const { BUCKET, MAILBOX } = c.env;
	const auth = MAILBOX.get(MAILBOX.idFromName("AUTH"));
	const domain = c.get("domain");
	const assignments = await auth.listCustosAssignments();
	const mailboxes: { address: string; assignees: string[] }[] = [];
	let cursor: string | undefined;
	do {
		const page = await BUCKET.list({ prefix: "mailboxes/", cursor });
		for (const entry of page.objects) {
			if (!entry.key.endsWith(".json")) continue;
			const address = entry.key.slice("mailboxes/".length, -".json".length);
			if (!isManagedAddress(address, domain)) continue;
			mailboxes.push({
				address,
				assignees: assignments
					.filter((row) => row.mailbox_id === address)
					.map((row) => row.email),
			});
		}
		cursor = page.truncated ? page.cursor : undefined;
	} while (cursor);
	return c.json({ domain, mailboxes });
});

custosAdmin.post("/mailboxes", async (c) => {
	const body = createSchema.safeParse(await c.req.json().catch(() => null));
	if (!body.success) return c.json({ error: "Enter a mailbox name." }, 400);
	const domain = c.get("domain");
	const address = `${body.data.localPart}@${domain}`;
	if (!isManagedAddress(address, domain)) {
		return c.json(
			{
				error:
					"Use letters, numbers, dots, hyphens, or underscores in the mailbox name.",
			},
			400,
		);
	}
	const mailbox = c.env.MAILBOX.get(c.env.MAILBOX.idFromName(address));
	const result = await mailbox.provisionCustosMailbox(address, domain);
	if (result === "conflict")
		return c.json(
			{ error: "This address already has a different Cloudflare mail rule." },
			409,
		);
	if (result !== "ready")
		return c.json(
			{ error: "Cloudflare could not provision the address. Try again." },
			503,
		);
	return c.json({ address }, 201);
});

custosAdmin.on(
	["PUT", "DELETE"],
	"/mailboxes/:address/assignments",
	async (c) => {
		const address = c.req.param("address");
		const body = assignmentSchema.safeParse(
			await c.req.json().catch(() => null),
		);
		if (!body.success)
			return c.json(
				{ error: "Enter the employee’s verified Custos sign-in email." },
				400,
			);
		if (
			!isManagedAddress(address, c.get("domain")) ||
			!(await c.env.BUCKET.head(`mailboxes/${address}.json`))
		) {
			return c.json({ error: "Mailbox not found." }, 404);
		}
		const auth = c.env.MAILBOX.get(c.env.MAILBOX.idFromName("AUTH"));
		if (c.req.method === "PUT") {
			const assigned = await auth.assignCustosMailbox(address, body.data.email);
			if (!assigned)
				return c.json(
					{
						error: "This address already belongs to a local-password account.",
					},
					409,
				);
		} else {
			await auth.removeCustosMailboxAssignment(address, body.data.email);
		}
		return c.body(null, 204);
	},
);
