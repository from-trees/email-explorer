<template>
	<div class="container mx-auto max-w-4xl space-y-6 p-4 sm:p-8">
		<header class="flex flex-wrap items-center justify-between gap-3">
			<h1 class="text-3xl font-bold text-gray-900 dark:text-white">Manage mailboxes</h1>
			<router-link to="/" class="text-sm font-medium text-indigo-600 dark:text-indigo-400">Back to mail</router-link>
		</header>

		<p v-if="error" class="rounded-lg bg-red-50 p-3 text-sm text-red-800" role="alert">{{ error }}</p>
		<p v-if="status" class="text-sm text-gray-700 dark:text-gray-300" role="status">{{ status }}</p>
		<p v-if="loading" role="status">Loading mailboxes…</p>

		<section v-if="domain" class="rounded-xl border border-gray-200 bg-white p-5 dark:border-gray-700 dark:bg-gray-800">
			<h2 class="mb-3 text-lg font-semibold">Create a mailbox</h2>
			<form class="flex flex-wrap items-end gap-3" @submit.prevent="createMailbox">
				<label class="flex-1 min-w-48 text-sm font-medium">
					Mailbox name
					<span class="mt-1 flex items-center gap-2">
						<input v-model="localPart" required maxlength="64" autocomplete="off" spellcheck="false"
							class="min-w-0 flex-1 rounded-lg border border-gray-300 bg-transparent px-3 py-2 dark:border-gray-600" />
						<span class="text-gray-500 dark:text-gray-400">@{{ domain }}</span>
					</span>
				</label>
				<button class="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white disabled:opacity-50" :disabled="busy">
					Create mailbox
				</button>
			</form>
		</section>

		<section v-for="mailbox in mailboxes" :key="mailbox.address"
			class="space-y-3 rounded-xl border border-gray-200 bg-white p-5 dark:border-gray-700 dark:bg-gray-800">
			<h2 class="break-all text-lg font-semibold">{{ mailbox.address }}</h2>
			<p v-if="mailbox.assignees.length === 0" class="text-sm text-gray-500 dark:text-gray-400">No employees assigned.</p>
			<ul v-else class="divide-y divide-gray-200 dark:divide-gray-700">
				<li v-for="employee in mailbox.assignees" :key="employee" class="flex flex-wrap items-center justify-between gap-2 py-2">
					<span class="break-all text-sm">{{ employee }}</span>
					<button type="button" class="text-sm font-medium text-red-700 disabled:opacity-50 dark:text-red-400"
						:aria-label="'Remove access for ' + employee + ' from ' + mailbox.address" :disabled="busy"
						@click="updateAccess(mailbox.address, employee, false)">Remove access</button>
				</li>
			</ul>
			<form class="flex flex-wrap items-end gap-3" @submit.prevent="updateAccess(mailbox.address, assignment[mailbox.address] ?? '', true)">
				<label class="flex-1 min-w-48 text-sm font-medium">
					Employee’s Custos sign-in email
					<input v-model="assignment[mailbox.address]" type="email" required maxlength="254" autocomplete="off"
						class="mt-1 block w-full rounded-lg border border-gray-300 bg-transparent px-3 py-2 dark:border-gray-600" />
				</label>
				<button class="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white disabled:opacity-50" :disabled="busy">
					Assign mailbox
				</button>
			</form>
		</section>
	</div>
</template>

<script setup lang="ts">
import { isAxiosError } from "axios";
import { onMounted, reactive, ref } from "vue";
import api from "@/services/api";

const localPart = ref("");
const domain = ref("");
const mailboxes = ref<Array<{ address: string; assignees: string[] }>>([]);
const assignment = reactive<Record<string, string>>({});
const error = ref("");
const status = ref("");
const loading = ref(true);
const busy = ref(false);

function errorText(value: unknown) {
	return isAxiosError<{ error?: string }>(value)
		? (value.response?.data?.error ?? "Could not update mailboxes. Try again.")
		: "Could not update mailboxes. Try again.";
}

async function load() {
	const { data } = await api.listCustosMailboxes();
	domain.value = data.domain;
	mailboxes.value = data.mailboxes;
}

onMounted(async () => {
	try {
		await load();
	} catch (value) {
		error.value = errorText(value);
	} finally {
		loading.value = false;
	}
});

async function perform(operation: () => Promise<string>) {
	error.value = "";
	status.value = "";
	busy.value = true;
	try {
		status.value = await operation();
		await load();
	} catch (value) {
		error.value = errorText(value);
	} finally {
		busy.value = false;
	}
}

function createMailbox() {
	return perform(async () => {
		const { data } = await api.createCustosMailbox(localPart.value);
		localPart.value = "";
		return `Created ${data.address}.`;
	});
}

function updateAccess(address: string, employee: string, grant: boolean) {
	return perform(async () => {
		await api.setCustosMailboxAccess(address, employee, grant);
		if (grant) assignment[address] = "";
		return grant
			? `Assigned ${address} to ${employee}.`
			: `Removed access for ${employee}.`;
	});
}
</script>
