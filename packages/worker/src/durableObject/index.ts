import { DurableObject } from "cloudflare:workers";
import { DOQB } from "workers-qb";
import {
	ensureMailboxRouting,
	isManagedAddress,
	type ProvisionResult,
} from "../routing";
import type { Env, Session, User } from "../types";
import { authMigrations, mailboxMigrations } from "./migrations";

const ALLOWED_SORT_COLUMNS = [
	"id",
	"subject",
	"sender",
	"recipient",
	"date",
	"read",
	"starred",
] as const;

type SortColumn = (typeof ALLOWED_SORT_COLUMNS)[number];

interface GetEmailsOptions {
	folder?: string;
	page?: number;
	limit?: number;
	sortColumn?: SortColumn;
	sortDirection?: "ASC" | "DESC";
}

interface EmailData {
	id: string;
	subject: string;
	sender: string;
	recipient: string;
	date: string;
	body: string;
	read?: boolean;
	starred?: boolean;
	in_reply_to?: string | null;
	email_references?: string | null;
	thread_id?: string | null;
}

interface AttachmentData {
	id: string;
	email_id: string;
	filename: string;
	mimetype: string;
	size: number;
	content_id?: string | null;
	disposition?: string | null;
}

export class MailboxDO extends DurableObject<Env> {
	declare __DURABLE_OBJECT_BRAND: never;
	#qb: DOQB;
	#isAuthDO: boolean;

	constructor(state: DurableObjectState, env: Env) {
		super(state, env);
		this.#qb = new DOQB(this.ctx.storage.sql);
		// this.#qb.setDebugger(true);

		// Detect if this is the auth singleton
		// We use a marker in storage to identify the auth DO
		const authMarker = this.ctx.storage.sql
			.exec(
				"SELECT name FROM sqlite_master WHERE type='table' AND name='users'",
			)
			.toArray();
		const hasAuthTables = authMarker.length > 0;

		// Check if this is first initialization
		const isFirstInit =
			this.ctx.storage.sql
				.exec(
					"SELECT name FROM sqlite_master WHERE type='table' AND name='migrations'",
				)
				.toArray().length === 0;

		// If first init, check the ID to determine type
		// idFromName creates deterministic IDs, so we check if this ID matches the expected AUTH ID
		if (isFirstInit) {
			// Create a test ID to compare
			const testAuthId = env.MAILBOX.idFromName("AUTH");
			this.#isAuthDO = this.ctx.id.equals(testAuthId);
		} else {
			// On subsequent loads, check if auth tables exist
			this.#isAuthDO = hasAuthTables;
		}

		// Apply appropriate migrations
		if (this.#isAuthDO) {
			this.#qb.migrations({ migrations: authMigrations }).apply();
		} else {
			this.#qb.migrations({ migrations: mailboxMigrations }).apply();
		}
	}

	// Auth helper: hash password using Web Crypto API
	async #hashPassword(password: string): Promise<string> {
		const encoder = new TextEncoder();
		const data = encoder.encode(password);
		const hash = await crypto.subtle.digest("SHA-256", data);
		const hashArray = Array.from(new Uint8Array(hash));
		return hashArray.map((b) => b.toString(16).padStart(2, "0")).join("");
	}

	// Auth helper: verify password
	async #verifyPassword(password: string, hash: string): Promise<boolean> {
		const passwordHash = await this.#hashPassword(password);
		return passwordHash === hash;
	}

	// Auth helper: generate session token
	#generateToken(): string {
		return crypto.randomUUID();
	}

	// Auth operation: check if any users exist
	async hasUsers(): Promise<boolean> {
		if (!this.#isAuthDO) return false;
		const result = this.#qb.select("users").fields(["COUNT(*) as count"]).one();
		return (result.results?.count as number) > 0;
	}

	// Auth operation: check if user is admin
	async isAdmin(userId: string): Promise<boolean> {
		if (!this.#isAuthDO) return false;
		const result = this.#qb
			.select("users")
			.fields(["is_admin"])
			.where("id = ?", userId)
			.one();
		return result.results?.is_admin === 1;
	}

	// Auth operation: register a user
	async register(
		email: string,
		password: string,
		isFirstUser = false,
	): Promise<User> {
		if (!this.#isAuthDO) throw new Error("Not an auth DO");

		const userId = crypto.randomUUID();
		const passwordHash = await this.#hashPassword(password);
		const now = Date.now();

		this.#qb
			.insert({
				tableName: "users",
				data: {
					id: userId,
					email,
					password_hash: passwordHash,
					is_admin: isFirstUser ? 1 : 0,
					created_at: now,
					updated_at: now,
				},
			})
			.execute();

		return {
			id: userId,
			email,
			isAdmin: isFirstUser,
			createdAt: now,
			updatedAt: now,
		};
	}

	// Auth operation: login
	async login(email: string, password: string): Promise<Session | null> {
		if (!this.#isAuthDO) throw new Error("Not an auth DO");

		const result = this.#qb
			.select("users")
			.fields(["id", "email", "password_hash", "is_admin"])
			.where("email = ?", email)
			.one();

		if (!result.results) return null;

		const user = result.results;
		const isValid = await this.#verifyPassword(
			password,
			String(user.password_hash),
		);

		if (!isValid) return null;

		return this.#createSession(
			String(user.id),
			String(user.email),
			user.is_admin === 1,
		);
	}

	async loginCustos(
		issuer: string,
		subject: string,
		email: string,
		approvedEmail: string | undefined,
		bootstrapMailbox: string,
	): Promise<Session | null> {
		if (!this.#isAuthDO) throw new Error("Not an auth DO");
		const sql = this.ctx.storage.sql;
		return this.ctx.storage.transactionSync(() => {
			const linked = sql
				.exec<{ id: string; email: string; is_admin: number }>(
					`
				SELECT users.id, users.email, users.is_admin FROM custos_identities
				JOIN users ON users.id = custos_identities.user_id
				WHERE issuer = ? AND subject = ?
				`,
					issuer,
					subject,
				)
				.toArray()[0];
			// Account links survive a verified primary email change.
			if (linked) return this.#custosSession(linked);

			const canonicalEmail = email.trim().toLowerCase();
			const candidate = this.#custosUserByEmail(canonicalEmail);
			const bootstrap =
				approvedEmail?.trim().toLowerCase() === canonicalEmail &&
				!sql.exec("SELECT 1 FROM users WHERE is_admin = 1 LIMIT 1").toArray()
					.length;
			const user =
				candidate ??
				(bootstrap ? this.#insertCustosUser(canonicalEmail, true) : null);
			if (!user || user.password_hash !== "custos-only") return null;
			if (
				sql
					.exec("SELECT 1 FROM custos_identities WHERE user_id = ?", user.id)
					.toArray().length
			) {
				return null;
			}

			if (bootstrap) {
				user.is_admin = 1;
				sql.exec("UPDATE users SET is_admin = 1 WHERE id = ?", user.id);
				sql.exec(
					"INSERT OR IGNORE INTO user_mailboxes (user_id, mailbox_id, role) VALUES (?, ?, 'owner')",
					user.id,
					bootstrapMailbox,
				);
			}
			const session = this.#custosSession(user);
			if (session) {
				sql.exec(
					"INSERT INTO custos_identities (issuer, subject, user_id) VALUES (?, ?, ?)",
					issuer,
					subject,
					user.id,
				);
			}
			return session;
		});
	}

	#custosSession(user: {
		id: string;
		email: string;
		is_admin: number;
	}): Session | null {
		const isAdmin = user.is_admin === 1;
		const hasMailbox =
			this.ctx.storage.sql
				.exec("SELECT 1 FROM user_mailboxes WHERE user_id = ? LIMIT 1", user.id)
				.toArray().length > 0;
		return isAdmin || hasMailbox
			? this.#createSession(user.id, user.email, isAdmin)
			: null;
	}

	#custosUserByEmail(email: string) {
		return this.ctx.storage.sql
			.exec<{
				id: string;
				email: string;
				is_admin: number;
				password_hash: string;
			}>(
				"SELECT id, email, is_admin, password_hash FROM users WHERE LOWER(email) = ?",
				email,
			)
			.toArray()[0];
	}

	#insertCustosUser(email: string, admin = false) {
		const user = {
			id: crypto.randomUUID(),
			email,
			is_admin: admin ? 1 : 0,
			password_hash: "custos-only",
		};
		const now = Date.now();
		this.ctx.storage.sql.exec(
			"INSERT INTO users (id, email, is_admin, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
			user.id,
			email,
			user.is_admin,
			user.password_hash,
			now,
			now,
		);
		return user;
	}

	async listCustosAssignments() {
		if (!this.#isAuthDO) throw new Error("Not an auth DO");
		return this.ctx.storage.sql
			.exec<{ mailbox_id: string; email: string }>(`
			SELECT user_mailboxes.mailbox_id, users.email FROM user_mailboxes JOIN users ON users.id = user_mailboxes.user_id
			ORDER BY users.email`)
			.toArray();
	}

	async assignCustosMailbox(mailbox: string, email: string): Promise<boolean> {
		if (!this.#isAuthDO) throw new Error("Not an auth DO");
		return this.ctx.storage.transactionSync(() => {
			const user =
				this.#custosUserByEmail(email) ?? this.#insertCustosUser(email);
			if (user.password_hash !== "custos-only") return false;
			this.ctx.storage.sql.exec(
				"INSERT OR IGNORE INTO user_mailboxes (user_id, mailbox_id, role) VALUES (?, ?, 'write')",
				user.id,
				mailbox,
			);
			return true;
		});
	}

	async removeCustosMailboxAssignment(
		mailbox: string,
		email: string,
	): Promise<void> {
		if (!this.#isAuthDO) throw new Error("Not an auth DO");
		this.ctx.storage.sql.exec(
			"DELETE FROM user_mailboxes WHERE mailbox_id = ? AND user_id IN (SELECT id FROM users WHERE LOWER(email) = ?)",
			mailbox,
			email,
		);
	}

	async opsPersonalOwner(
		workspace: string,
		userId: string,
		address: string,
		reserve = false,
	) {
		if (!this.#isAuthDO) throw new Error("Not an auth DO");
		return this.ctx.storage.transactionSync(() => {
			const sql = this.ctx.storage.sql;
			sql.exec(`CREATE TABLE IF NOT EXISTS ops_personal_mailboxes (
				workspace TEXT NOT NULL, user_id TEXT NOT NULL, address TEXT NOT NULL UNIQUE,
				PRIMARY KEY(workspace,user_id)
			)`);
			const current = sql
				.exec<{ workspace: string; user_id: string; address: string }>(
					"SELECT * FROM ops_personal_mailboxes WHERE address=? OR (workspace=? AND user_id=?)",
					address,
					workspace,
					userId,
				)
				.toArray();
			if (current.length > 0) {
				const row = current[0];
				return current.length === 1 &&
					row.address === address &&
					row.workspace === workspace &&
					row.user_id === userId
					? "owned"
					: "conflict";
			}
			if (!reserve) return "unclaimed";
			sql.exec(
				"INSERT INTO ops_personal_mailboxes (workspace,user_id,address) VALUES (?,?,?)",
				workspace,
				userId,
				address,
			);
			return "owned";
		});
	}

	async hasOpsPersonalAssignment(address: string) {
		if (!this.#isAuthDO) throw new Error("Not an auth DO");
		return (
			this.ctx.storage.sql
				.exec(
					`SELECT 1 FROM user_mailboxes m
			JOIN users u ON u.id=m.user_id WHERE m.mailbox_id=? AND u.email=?`,
					address,
					address,
				)
				.toArray().length > 0
		);
	}

	async manageOpsPersonalMailbox(
		workspace: string,
		userId: string,
		address: string,
		domain: string,
		method: "GET" | "PUT" | "DELETE",
	): Promise<{
		address: string;
		state: "unclaimed" | "active" | "revoked" | "conflict" | "unavailable";
	}> {
		if (
			!this.ctx.id.equals(this.env.MAILBOX.idFromName(address)) ||
			!isManagedAddress(address, domain)
		)
			return { address, state: "unavailable" };
		return this.ctx.blockConcurrencyWhile(async () => {
			const auth = this.env.MAILBOX.get(this.env.MAILBOX.idFromName("AUTH"));
			let owner = await auth.opsPersonalOwner(workspace, userId, address);
			const exists = !!(await this.env.BUCKET.head(
				`mailboxes/${address}.json`,
			));
			if (owner === "conflict" || (owner === "unclaimed" && exists))
				return { address, state: "conflict" };
			if (method === "PUT") {
				owner = await auth.opsPersonalOwner(workspace, userId, address, true);
				if (owner !== "owned") return { address, state: "conflict" };
				const result = await this.#provisionMailbox(address);
				if (result !== "ready") return { address, state: result };
				if (!(await auth.assignCustosMailbox(address, address)))
					return { address, state: "conflict" };
				return { address, state: "active" };
			}
			if (owner === "unclaimed") return { address, state: "unclaimed" };
			if (method === "DELETE") {
				await auth.removeCustosMailboxAssignment(address, address);
				return { address, state: "revoked" };
			}
			return {
				address,
				state:
					exists && (await auth.hasOpsPersonalAssignment(address))
						? "active"
						: "revoked",
			};
		});
	}

	async provisionCustosMailbox(
		address: string,
		domain: string,
	): Promise<ProvisionResult> {
		if (
			!this.ctx.id.equals(this.env.MAILBOX.idFromName(address)) ||
			!isManagedAddress(address, domain)
		) {
			return "unavailable";
		}
		return this.ctx.blockConcurrencyWhile(() =>
			this.#provisionMailbox(address),
		);
	}

	async #provisionMailbox(address: string): Promise<ProvisionResult> {
		const key = `mailboxes/${address}.json`;
		try {
			if (await this.env.BUCKET.head(key)) return "ready";
			const result = await ensureMailboxRouting(this.env, address);
			if (result === "ready") {
				await this.env.BUCKET.put(key, "{}", {
					onlyIf: { etagDoesNotMatch: "*" },
				});
			}
			return result;
		} catch {
			return "unavailable";
		}
	}

	#createSession(userId: string, email: string, isAdmin: boolean): Session {
		// Create session (30 days expiry)
		const sessionId = this.#generateToken();
		const now = Date.now();
		const expiresAt = now + 30 * 24 * 60 * 60 * 1000;

		this.#qb
			.insert({
				tableName: "sessions",
				data: {
					id: sessionId,
					user_id: userId,
					expires_at: expiresAt,
					created_at: now,
				},
			})
			.execute();

		return {
			id: sessionId,
			userId,
			email,
			isAdmin,
			expiresAt,
		};
	}

	// Auth operation: validate session
	async validateSession(sessionId: string): Promise<Session | null> {
		if (!this.#isAuthDO) throw new Error("Not an auth DO");

		const result = this.#qb
			.select("sessions")
			.fields(["id", "user_id", "expires_at"])
			.where("id = ?", sessionId)
			.one();

		if (!result.results) return null;

		const session = result.results;
		const expiresAt = Number(session.expires_at);

		// Check if expired
		if (expiresAt < Date.now()) {
			this.#qb
				.delete({
					tableName: "sessions",
					where: {
						conditions: "id = ?",
						params: [sessionId],
					},
				})
				.execute();
			return null;
		}

		// Get user info
		const userResult = this.#qb
			.select("users")
			.fields(["email", "is_admin"])
			.where("id = ?", String(session.user_id))
			.one();

		if (!userResult.results) return null;

		return {
			id: String(session.id),
			userId: String(session.user_id),
			email: String(userResult.results.email),
			isAdmin: userResult.results.is_admin === 1,
			expiresAt,
		};
	}

	// Auth operation: logout
	async logout(sessionId: string): Promise<boolean> {
		if (!this.#isAuthDO) throw new Error("Not an auth DO");

		this.#qb
			.delete({
				tableName: "sessions",
				where: {
					conditions: "id = ?",
					params: [sessionId],
				},
			})
			.execute();

		return true;
	}

	// Auth operation: get all users (admin only)
	async getUsers(): Promise<User[]> {
		if (!this.#isAuthDO) throw new Error("Not an auth DO");

		const result = this.#qb
			.select("users")
			.fields(["id", "email", "is_admin", "created_at", "updated_at"])
			.execute();

		return (
			result.results?.map((user) => ({
				id: String(user.id),
				email: String(user.email),
				isAdmin: user.is_admin === 1,
				createdAt: Number(user.created_at),
				updatedAt: Number(user.updated_at),
			})) ?? []
		);
	}

	// Auth operation: get user by email
	async getUserByEmail(email: string): Promise<User | null> {
		if (!this.#isAuthDO) throw new Error("Not an auth DO");

		const result = this.#qb
			.select("users")
			.fields(["id", "email", "is_admin", "created_at", "updated_at"])
			.where("email = ?", email)
			.execute();

		if (!result.results || result.results.length === 0) {
			return null;
		}

		const user = result.results[0];
		return {
			id: String(user.id),
			email: String(user.email),
			isAdmin: user.is_admin === 1,
			createdAt: Number(user.created_at),
			updatedAt: Number(user.updated_at),
		};
	}

	// Auth operation: update user password
	async updateUserPassword(userId: string, newPassword: string): Promise<void> {
		if (!this.#isAuthDO) throw new Error("Not an auth DO");

		const hashedPassword = await this.#hashPassword(newPassword);

		this.#qb
			.update({
				tableName: "users",
				data: {
					password_hash: hashedPassword,
					updated_at: Date.now(),
				},
				where: {
					conditions: "id = ?",
					params: [userId],
				},
			})
			.execute();
	}

	// Auth operation: grant mailbox access
	async grantMailboxAccess(
		userId: string,
		mailboxId: string,
		role: string,
	): Promise<void> {
		if (!this.#isAuthDO) throw new Error("Not an auth DO");

		this.#qb
			.insert({
				tableName: "user_mailboxes",
				data: {
					user_id: userId,
					mailbox_id: mailboxId,
					role,
				},
			})
			.execute();
	}

	// Auth operation: revoke mailbox access
	async revokeMailboxAccess(userId: string, mailboxId: string): Promise<void> {
		if (!this.#isAuthDO) throw new Error("Not an auth DO");

		this.#qb
			.delete({
				tableName: "user_mailboxes",
				where: {
					conditions: "user_id = ? AND mailbox_id = ?",
					params: [userId, mailboxId],
				},
			})
			.execute();
	}

	// Auth operation: get user mailboxes
	async getUserMailboxes(
		userId: string,
	): Promise<Array<{ mailboxId: string; role: string }>> {
		if (!this.#isAuthDO) throw new Error("Not an auth DO");

		const result = this.#qb
			.select("user_mailboxes")
			.fields(["mailbox_id", "role"])
			.where("user_id = ?", userId)
			.execute();

		return (
			result.results?.map((row) => ({
				mailboxId: String(row.mailbox_id),
				role: String(row.role),
			})) ?? []
		);
	}

	async countUnreadEmails() {
		return this.ctx.storage.sql
			.exec<{ count: number }>(
				"SELECT COUNT(*) AS count FROM emails WHERE COALESCE(read, 0) = 0 AND folder_id != 'trash'",
			)
			.one().count;
	}

	async getEmails(options: GetEmailsOptions = {}) {
		const {
			folder,
			page = 1,
			limit = 25,
			sortColumn: rawSortColumn = "date",
			sortDirection = "DESC",
		} = options;

		const sortColumn: SortColumn = ALLOWED_SORT_COLUMNS.includes(
			rawSortColumn as SortColumn,
		)
			? rawSortColumn
			: "date";

		let query = this.#qb
			.select<EmailData>("emails")
			.fields([
				"id",
				"subject",
				"sender",
				"recipient",
				"date",
				"read",
				"starred",
				"in_reply_to",
				"email_references",
				"thread_id",
			]);

		if (folder) {
			const folderIdSubquery = this.#qb
				.select("folders")
				.fields(["id"])
				.where("name = ? OR id = ?", [folder, folder])
				.limit(1);
			query = query.where("folder_id = ?", folderIdSubquery);
		}

		const offset = (page - 1) * limit;
		query = query
			.orderBy(`${sortColumn} ${sortDirection}`)
			.limit(limit)
			.offset(offset);

		const result = query.execute();

		return (
			result.results?.map((email) => ({
				...email,
				read: !!email.read,
				starred: !!email.starred,
			})) ?? []
		);
	}

	async getEmail(id: string) {
		const email = this.#qb
			.select("emails")
			.fields(["*"])
			.where("id = ?", id)
			.one();

		if (!email.results) {
			return null;
		}

		const attachments = this.#qb
			.select("attachments")
			.fields(["*"])
			.where("email_id = ?", id)
			.execute();

		return {
			...email.results,
			read: !!email.results.read,
			starred: !!email.results.starred,
			attachments: attachments.results || [],
		};
	}

	async updateEmail(
		id: string,
		{ read, starred }: { read?: boolean; starred?: boolean },
	) {
		const data: { read?: number; starred?: number } = {};
		if (read !== undefined) {
			data.read = read ? 1 : 0;
		}
		if (starred !== undefined) {
			data.starred = starred ? 1 : 0;
		}

		if (Object.keys(data).length === 0) {
			return this.getEmail(id);
		}

		this.#qb
			.update({
				tableName: "emails",
				data,
				where: {
					conditions: "id = ?",
					params: [id],
				},
			})
			.execute();

		return this.getEmail(id);
	}

	async deleteEmail(id: string) {
		const attachments = this.#qb
			.select("attachments")
			.fields(["id", "filename"])
			.where("email_id = ?", id)
			.execute();

		this.#qb
			.delete({
				tableName: "emails",
				where: {
					conditions: "id = ?",
					params: [id],
				},
			})
			.execute();

		return attachments.results || [];
	}

	async getAttachment(id: string) {
		const result = this.#qb
			.select<AttachmentData>("attachments")
			.fields(["*"])
			.where("id = ?", id)
			.one();
		return result.results;
	}

	async getFolders() {
		const query = this.#qb.select("folders").fields(["id", "name"]);

		const result = query.execute();
		return result.results || [];
	}

	async createFolder(id: string, name: string) {
		try {
			const result = this.#qb
				.insert({
					tableName: "folders",
					data: { id, name },
					returning: ["id", "name"],
				})
				.execute();
			const newFolder = result.results;
			return { ...newFolder, unreadCount: 0 };
		} catch (e: any) {
			if (e.message.includes("UNIQUE constraint failed")) {
				return null;
			}
			throw e;
		}
	}

	async updateFolder(id: string, name: string) {
		this.#qb
			.update({
				tableName: "folders",
				data: { name },
				where: {
					conditions: "id = ?",
					params: [id],
				},
			})
			.execute();
		const query = this.#qb
			.select("folders")
			.fields(["id", "name"])
			.where("id = ?", id);
		const result = query.one();
		return result.results;
	}

	async deleteFolder(id: string) {
		const folder = this.#qb
			.select<{ is_deletable: number }>("folders")
			.fields(["is_deletable"])
			.where("id = ?", id)
			.one();

		if (!folder.results || folder.results.is_deletable === 0) {
			return false;
		}

		this.#qb
			.delete({
				tableName: "folders",
				where: {
					conditions: "id = ?",
					params: [id],
				},
			})
			.execute();

		return true;
	}

	async getContacts() {
		const query = this.#qb.select("contacts").fields(["id", "name", "email"]);
		const result = query.execute();
		return result.results || [];
	}

	async createContact(contact: { name?: string; email: string }) {
		const result = this.#qb
			.insert({
				tableName: "contacts",
				data: contact,
				returning: ["id", "name", "email"],
			})
			.execute();
		return result.results;
	}

	async updateContact(id: number, contact: { name?: string; email?: string }) {
		this.#qb
			.update({
				tableName: "contacts",
				data: contact,
				where: {
					conditions: "id = ?",
					params: [id],
				},
			})
			.execute();
		const query = this.#qb
			.select("contacts")
			.fields(["id", "name", "email"])
			.where("id = ?", id);
		const result = query.one();
		return result.results;
	}

	async deleteContact(id: number) {
		this.#qb
			.delete({
				tableName: "contacts",
				where: {
					conditions: "id = ?",
					params: [id],
				},
			})
			.execute();
		return true;
	}

	async moveEmail(id: string, folderId: string) {
		const folder = this.#qb
			.select("folders")
			.fields(["id"])
			.where("id = ?", folderId)
			.one();

		if (!folder.results) {
			return false;
		}

		this.#qb
			.update({
				tableName: "emails",
				data: { folder_id: folderId },
				where: {
					conditions: "id = ?",
					params: [id],
				},
			})
			.execute();

		return true;
	}

	async searchEmails(options: {
		query: string;
		folder?: string;
		from?: string;
		to?: string;
		date_start?: string;
		date_end?: string;
	}) {
		const { query, folder, from, to, date_start, date_end } = options;
		let qb = this.#qb
			.select<EmailData>("emails")
			.fields([
				"id",
				"subject",
				"sender",
				"recipient",
				"date",
				"read",
				"starred",
				"in_reply_to",
				"email_references",
				"thread_id",
			]);

		if (folder) {
			const folderIdSubquery = this.#qb
				.select("folders")
				.fields(["id"])
				.where("name = ? OR id = ?", [folder, folder])
				.limit(1);
			qb = qb.where("folder_id = ?", folderIdSubquery);
		}

		if (from) {
			qb = qb.where("sender LIKE ?", `%${from}%`);
		}

		if (to) {
			qb = qb.where("recipient LIKE ?", `%${to}%`);
		}

		if (date_start) {
			qb = qb.where("date >= ?", date_start);
		}

		if (date_end) {
			qb = qb.where("date <= ?", date_end);
		}

		qb = qb.where("(subject LIKE ? OR body LIKE ?)", [
			`%${query}%`,
			`%${query}%`,
		]);

		const result = qb.execute();

		return (
			result.results?.map((email) => ({
				...email,
				read: !!email.read,
				starred: !!email.starred,
			})) ?? []
		);
	}

	async createEmail(
		folder: string,
		email: EmailData,
		attachments: AttachmentData[],
	) {
		this.#qb
			.insert({
				tableName: "emails",
				data: { ...email, folder_id: folder },
			})
			.execute();

		if (attachments.length > 0) {
			this.#qb
				.insert({
					tableName: "attachments",
					data: attachments as any,
				})
				.execute();
		}
	}
}
