import { WorkerEntrypoint } from "cloudflare:workers";
import { isManagedAddress } from "./src/routing";
import type { Env } from "./src/types";

type Bindings = Env & { OPS_PERSONAL_MAIL_WORKSPACES?: string };
const domain = "from-trees.com";
const validId = (id: string): boolean => /^[-_A-Za-z0-9]{1,128}$/.test(id);
const protectedAddresses = new Set([
	`postmaster@${domain}`,
	`unmatched@${domain}`,
]);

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
	if (url.origin !== "https://mail.internal" || !validId(workspace))
		return reply({ error: "invalid_scope" }, 400);

	try {
		const configured: unknown = JSON.parse(
			env.OPS_PERSONAL_MAIL_WORKSPACES ?? "[]",
		);
		if (!Array.isArray(configured) || !configured.includes(workspace))
			return reply({ error: "workspace_not_approved" }, 403);
	} catch {
		return reply({ error: "invalid_scope_configuration" }, 503);
	}

	if (request.method === "GET" && url.pathname === "/connection")
		return reply({
			scopeId: workspace,
			label: "From Trees personal mailboxes",
		});
	if (
		url.pathname !== "/personal" ||
		url.searchParams.get("scope") !== workspace
	)
		return reply({ error: "not_found" }, 404);

	const email = url.searchParams.get("email")?.toLowerCase() ?? "";
	const userId = url.searchParams.get("user") ?? "";
	if (
		!validId(userId) ||
		!isManagedAddress(email, domain) ||
		protectedAddresses.has(email)
	)
		return reply({ error: "invalid_personal_address" }, 400);

	const method = request.method;
	if (method !== "GET" && method !== "PUT" && method !== "DELETE")
		return reply({ error: "method_not_allowed" }, 405);

	const mailbox = env.MAILBOX.get(env.MAILBOX.idFromName(email));
	const result = await mailbox.manageOpsPersonalMailbox(
		workspace,
		userId,
		email,
		domain,
		method,
	);
	if (result.state === "unavailable")
		return reply({ error: "mailbox_provisioning_unavailable" }, 503);
	if (method !== "GET" && result.state === "conflict")
		return reply({ error: "address_is_already_in_use" }, 409);
	return reply(result);
}
