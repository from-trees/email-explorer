import { Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import * as oidc from "openid-client";
import { z } from "zod";
import type { EmailExplorerOptions, Env } from "../types";

const prefix = "/api/v1/auth/custos";
export const custosSessionCookie = "__Host-ee-session";
const flowCookie = "__Host-ee-custos";
const cookieOptions = { path: "/", httpOnly: true, secure: true } as const;
const flowSchema = z.object({
	state: z.string(),
	nonce: z.string(),
	verifier: z.string(),
	expiresAt: z.number(),
});
type CustosConfig = NonNullable<EmailExplorerOptions["custos"]>;

export function handleCustosLogin(
	request: Request,
	env: Env,
	config: CustosConfig,
) {
	if (new URL(request.url).origin !== config.origin) {
		return new Response(null, { status: 404 });
	}

	const callback = new URL(`${prefix}/callback`, config.origin);
	const discover = () =>
		oidc.discovery(
			new URL(config.issuer),
			config.clientId,
			{
				id_token_signed_response_alg: "RS256",
			},
			oidc.None(),
			{ execute: [oidc.enableNonRepudiationChecks] },
		);
	const app = new Hono();
	app.use("*", async (c, next) => {
		c.header("Cache-Control", "no-store");
		c.header("Referrer-Policy", "no-referrer");
		await next();
	});
	app.get(`${prefix}/login`, async (c) => {
		try {
			const provider = await discover();
			const flow = {
				state: oidc.randomState(),
				nonce: oidc.randomNonce(),
				verifier: oidc.randomPKCECodeVerifier(),
				expiresAt: Date.now() + 600_000,
			};
			const authorize = oidc.buildAuthorizationUrl(provider, {
				redirect_uri: callback.href,
				scope: "openid email",
				code_challenge: await oidc.calculatePKCECodeChallenge(flow.verifier),
				code_challenge_method: "S256",
				state: flow.state,
				nonce: flow.nonce,
			});
			setCookie(c, flowCookie, JSON.stringify(flow), {
				...cookieOptions,
				maxAge: 600,
				sameSite: "Lax",
			});
			return c.redirect(authorize.href);
		} catch {
			return c.redirect("/login?custos_error=1");
		}
	});
	app.get(`${prefix}/callback`, async (c) => {
		const cookie = getCookie(c, flowCookie);
		deleteCookie(c, flowCookie, { ...cookieOptions, sameSite: "Lax" });
		try {
			const flow = flowSchema.parse(JSON.parse(cookie ?? "null"));
			if (flow.expiresAt <= Date.now())
				throw new Error("Expired Custos sign-in");
			const provider = await discover();
			const tokens = await oidc.authorizationCodeGrant(
				provider,
				new URL(c.req.url),
				{
					expectedState: flow.state,
					expectedNonce: flow.nonce,
					pkceCodeVerifier: flow.verifier,
				},
			);
			const claims = tokens.claims();
			if (
				!claims ||
				claims.email_verified !== true ||
				typeof claims.email !== "string"
			) {
				throw new Error("Custos did not verify the account email");
			}

			const auth = env.MAILBOX.get(env.MAILBOX.idFromName("AUTH"));
			const session = await auth.loginCustos(
				claims.iss,
				claims.sub,
				claims.email,
				env.CUSTOS_PILOT_OWNER_EMAIL,
				config.mailbox,
			);
			if (!session) return c.redirect("/login?custos_error=1");

			if (session.isAdmin) {
				const key = `mailboxes/${config.mailbox}.json`;
				await env.BUCKET.put(key, "{}", { onlyIf: { etagDoesNotMatch: "*" } });
			}
			setCookie(c, custosSessionCookie, session.id, {
				...cookieOptions,
				sameSite: "Strict",
				maxAge: Math.floor((session.expiresAt - Date.now()) / 1000),
			});
			return c.redirect("/");
		} catch {
			return c.redirect("/login?custos_error=1");
		}
	});
	return app.fetch(request);
}
