import { WorkerEntrypoint } from "cloudflare:workers";
import { isManagedAddress } from "./src/routing";
import type { Env } from "./src/types";

type Bindings = Env & { OPS_MAILBOX_SCOPES?: string };

export class OpsMailProvisioning extends WorkerEntrypoint<Bindings> {
	override fetch(request: Request): Promise<Response> {
		return opsMailProvisioning(request, this.env);
	}
}

export async function opsMailProvisioning(
	request: Request,
	env: Bindings,
): Promise<Response> {
	const url = new URL(request.url);
	const workspace = url.searchParams.get("workspace") ?? "";
	const reply = (body: object, status = 200) =>
		Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

	if (
		url.origin !== "https://mail.internal" ||
		!/^[-_A-Za-z0-9]{1,128}$/.test(workspace)
	)
		return reply({ error: "invalid_scope" }, 400);

	let addresses: string[];
	try {
		const scopes: Record<string, unknown> = JSON.parse(
			env.OPS_MAILBOX_SCOPES ?? "{}",
		);
		const approved = Object.hasOwn(scopes, workspace)
			? scopes[workspace]
			: undefined;
		if (
			!Array.isArray(approved) ||
			!approved.every(
				(address) =>
					typeof address === "string" &&
					isManagedAddress(address, "from-trees.com"),
			)
		)
			return reply({ error: "workspace_not_approved" }, 403);
		addresses = [...new Set(approved)].sort();
	} catch {
		return reply({ error: "invalid_scope_configuration" }, 503);
	}

	if (request.method === "GET" && url.pathname === "/connection")
		return reply({ scopeId: workspace, label: "From Trees Mail" });
	if (url.pathname !== "/assignments")
		return reply({ error: "not_found" }, 404);

	const email = url.searchParams.get("email")?.toLowerCase() ?? "";
	if (email.length > 254 || !/^[^@\s,]+@[^@\s,]+\.[^@\s,]+$/.test(email))
		return reply({ error: "invalid_email" }, 400);
	const auth = env.MAILBOX.get(env.MAILBOX.idFromName("AUTH"));
	if (request.method === "GET") {
		const current = await auth.listCustosAssignments();
		const assigned = new Set(
			current.filter((row) => row.email === email).map((row) => row.mailbox_id),
		);
		return reply({
			mailboxes: await Promise.all(
				addresses.map(async (address) => ({
					address,
					assigned: assigned.has(address),
					available: !!(await env.BUCKET.head(`mailboxes/${address}.json`)),
				})),
			),
		});
	}

	if (request.method !== "PUT" && request.method !== "DELETE")
		return reply({ error: "method_not_allowed" }, 405);
	const mailbox = url.searchParams.get("mailbox") ?? "";
	if (!addresses.includes(mailbox))
		return reply({ error: "mailbox_not_delegated" }, 403);
	if (request.method === "PUT") {
		if (!(await env.BUCKET.head(`mailboxes/${mailbox}.json`)))
			return reply({ error: "mailbox_not_found" }, 404);
		if (!(await auth.assignCustosMailbox(mailbox, email)))
			return reply({ error: "account_conflict" }, 409);
	} else {
		await auth.removeCustosMailboxAssignment(mailbox, email);
	}
	return reply({ address: mailbox, assigned: request.method === "PUT" });
}
