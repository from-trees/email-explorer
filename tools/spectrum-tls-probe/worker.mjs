import { Duplex } from "node:stream";
import { finished } from "node:stream/promises";
import { TLSSocket } from "lemon-tls";

export default {
	async connect(socket, env) {
		if (!env.IMAP_TLS_KEY || !env.IMAP_TLS_CERT) {
			await socket.close();
			return;
		}

		const transport = Duplex.fromWeb({
			readable: socket.readable,
			writable: socket.writable,
		});
		const tls = new TLSSocket(transport, {
			isServer: true,
			key: env.IMAP_TLS_KEY,
			cert: env.IMAP_TLS_CERT,
			minVersion: "TLSv1.2",
		});
		tls.once("secureConnect", () => {
			tls.end("* BYE Email Explorer TLS probe\r\n");
		});
		const timeout = setTimeout(() => tls.destroy(new Error("TLS probe timed out")), 5000);
		try {
			const completion = finished(tls, { cleanup: true });
			tls.resume();
			await completion;
		} catch (error) {
			console.error("TLS probe connection failed:", error.message);
		} finally {
			clearTimeout(timeout);
			tls.destroy();
			transport.destroy();
		}
	},
};
