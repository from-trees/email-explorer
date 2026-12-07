import { defineWorkersConfig } from "@cloudflare/vitest-pool-workers/config";

export default defineWorkersConfig({
	esbuild: {
		target: "esnext",
	},
	test: {
		poolOptions: {
			workers: {
				singleWorker: true,
				wrangler: {
					configPath: "../dev/wrangler.jsonc",
				},
				miniflare: {
					bindings: {
						EMAIL_ROUTING_ZONE_ID: "fixture-zone",
						EMAIL_ROUTING_WORKER: "employee-mail-fixture",
						EMAIL_ROUTING_API_TOKEN: "fixture-token",
					},
					r2Persist: false,
					isolatedStorage: true,
					compatibilityFlags: ["nodejs_compat", "nodejs_als"],
					serviceBindings: {
						async SEND_EMAIL() {
							return {};
						},
					},
				},
			},
		},
	},
});
