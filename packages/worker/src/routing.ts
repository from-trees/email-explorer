import type { EmailExplorerOptions, Env } from "./types";

export function mailboxDomain(
	config: NonNullable<EmailExplorerOptions["custos"]>,
): string {
	return config.mailDomain ?? new URL(config.origin).hostname;
}

export function isManagedAddress(address: string, domain: string): boolean {
	const parts = address.split("@");
	const localPart = parts[0] ?? "";
	return (
		parts.length === 2 &&
		parts[1] === domain &&
		localPart.length <= 64 &&
		/^[a-z0-9][a-z0-9_-]*(?:\.[a-z0-9][a-z0-9_-]*)*$/.test(localPart)
	);
}

type Rule = {
	enabled: boolean;
	matchers: { type: string; field: string; value: string }[];
	actions: { type: string; value: string[] }[];
};

export type ProvisionResult = "ready" | "conflict" | "unavailable";

export async function ensureMailboxRouting(
	env: Env,
	address: string,
): Promise<ProvisionResult> {
	const {
		EMAIL_ROUTING_API_TOKEN: token,
		EMAIL_ROUTING_ZONE_ID: zone,
		EMAIL_ROUTING_WORKER: worker,
	} = env;
	if (!token || !zone || !worker) return "unavailable";
	const url = `https://api.cloudflare.com/client/v4/zones/${zone}/email/routing/rules`;
	const headers = {
		Authorization: `Bearer ${token}`,
		"Content-Type": "application/json",
	};
	const match = (rule: Rule) =>
		rule.matchers.some(
			(matcher) =>
				matcher.type === "literal" &&
				matcher.field === "to" &&
				matcher.value.toLowerCase() === address,
		);

	const signal = AbortSignal.timeout(18_000);
	let existing: Rule[] = [];
	for (let page = 1; ; page++) {
		const response = await fetch(`${url}?page=${page}&per_page=50`, {
			headers,
			redirect: "manual",
			signal,
		});
		if (!response.ok) return "unavailable";
		const { success, result, result_info } = await response.json<{
			success: boolean;
			result: Rule[];
			result_info?: { total_pages: number };
		}>();
		if (!success || !Array.isArray(result)) return "unavailable";
		existing = existing.concat(result.filter(match));
		const totalPages =
			result_info?.total_pages ?? (result.length === 50 ? page + 1 : page);
		if (page >= totalPages) break;
	}

	if (existing.length > 0) {
		const rule = existing[0];
		const action = rule?.actions[0];
		return existing.length === 1 &&
			rule?.enabled === true &&
			rule.matchers.length === 1 &&
			rule.actions.length === 1 &&
			action?.type === "worker" &&
			action.value.length === 1 &&
			action.value[0] === worker
			? "ready"
			: "conflict";
	}

	const response = await fetch(url, {
		method: "POST",
		headers,
		redirect: "manual",
		signal,
		body: JSON.stringify({
			name: `Email Explorer ${address}`,
			enabled: true,
			matchers: [{ type: "literal", field: "to", value: address }],
			actions: [{ type: "worker", value: [worker] }],
		}),
	});
	if (!response.ok) return "unavailable";
	return (await response.json<{ success: boolean }>()).success === true
		? "ready"
		: "unavailable";
}
