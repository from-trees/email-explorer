<template>
  <div class="bg-white dark:bg-gray-800 shadow-xl rounded-2xl overflow-hidden border border-gray-200 dark:border-gray-700">
    <div class="px-6 py-5 border-b border-gray-200 dark:border-gray-700 bg-gradient-to-r from-gray-50 to-white dark:from-gray-800 dark:to-gray-800/50 flex items-center justify-between">
      <h1 class="text-2xl font-bold text-gray-900 dark:text-white capitalize">{{ folderName }}</h1>
      <button 
        @click="handleRefresh()"
        :disabled="isRefreshing || isApplying"
        class="p-2 text-gray-600 dark:text-gray-400 hover:text-indigo-600 dark:hover:text-indigo-400 rounded-lg hover:bg-indigo-50 dark:hover:bg-gray-700/50 transition-all duration-200 disabled:opacity-70 disabled:cursor-not-allowed"
        :title="isRefreshing ? 'Refreshing...' : 'Refresh emails'"
      >
        <svg v-if="!isRefreshing" class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
        </svg>
        <svg v-else class="w-5 h-5 animate-spin" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle>
          <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
        </svg>
      </button>
    </div>
    <div v-if="emails.length > 0 || isApplying" class="flex flex-wrap items-center gap-2 border-b border-gray-200 px-6 py-3 text-sm text-gray-700 dark:border-gray-700 dark:text-gray-200">
      <label class="mr-2 inline-flex items-center gap-2">
        <input
          type="checkbox"
          class="size-4 accent-indigo-600"
          :checked="allSelected"
          :indeterminate="selectedIds.size > 0 && !allSelected"
          :disabled="isApplying || isRefreshing"
          @change="toggleAll"
        />
        Select all shown
      </label>
      <template v-if="selectedIds.size > 0 || isApplying">
        <span role="status">{{ isApplying ? 'Applying…' : selectedIds.size + ' selected' }}</span>
        <button type="button" class="bulk-action" :disabled="actionsDisabled" @click="applyBulk('read')">Mark as read</button>
        <button v-if="folderId !== 'archive'" type="button" class="bulk-action" :disabled="actionsDisabled" @click="applyBulk('archive')">Archive</button>
        <button type="button" class="bulk-action text-red-700 dark:text-red-300" :disabled="actionsDisabled" @click="applyBulk('delete')">Delete</button>
        <form class="flex min-w-0 items-center gap-2" @submit.prevent="applyBulk('move')">
          <select v-model="destination" aria-label="Destination folder" class="bulk-action min-w-0 max-w-full" :disabled="actionsDisabled || !moveToFolders.length">
            <option value="" disabled>Choose folder</option>
            <option v-for="folder in moveToFolders" :key="folder.id" :value="folder.id">{{ folder.name }}</option>
          </select>
          <button type="submit" class="bulk-action" :disabled="actionsDisabled || !destination">Move</button>
        </form>
      </template>
    </div>
    <ul v-if="emails.length > 0" class="divide-y divide-gray-100 dark:divide-gray-700/50">
      <li v-for="email in emails" :key="email.id" class="group relative flex items-center transition-all duration-200" :class="{ 'bg-indigo-50/30 dark:bg-indigo-900/10': !email.read, 'hover:bg-gradient-to-r hover:from-indigo-50/50 hover:to-purple-50/30 dark:hover:from-indigo-900/10 dark:hover:to-purple-900/10': true }">
        <input
          type="checkbox"
          class="ml-6 size-4 shrink-0 accent-indigo-600"
          :aria-label="`Select ${email.subject || 'message from ' + email.sender}`"
          :checked="selectedIds.has(email.id)"
          :disabled="isApplying || isRefreshing"
          @change="toggleSelection(email.id)"
        />
        <router-link :to="{ name: 'EmailDetail', params: { id: email.id }, query: { fromFolder: folderId } }" class="block min-w-0 flex-1 px-4 py-4">
          <div class="flex items-start justify-between gap-4">
            <div class="flex-grow overflow-hidden min-w-0">
              <div class="flex items-center gap-2 mb-1">
                <div v-if="!email.read" class="w-2 h-2 bg-indigo-600 dark:bg-indigo-400 rounded-full flex-shrink-0"></div>
                <p class="text-sm font-semibold text-gray-900 dark:text-white truncate" :class="{'font-bold': !email.read}">{{ email.sender }}</p>
              </div>
              <p class="text-base text-gray-800 dark:text-gray-300 truncate" :class="{'font-semibold': !email.read, 'font-normal': email.read}">{{ email.subject }}</p>
            </div>
            <div class="flex-shrink-0 flex items-center gap-2">
              <p class="text-xs text-gray-500 dark:text-gray-400 group-hover:hidden whitespace-nowrap">{{ email.date }}</p>
              <div class="hidden group-hover:flex items-center gap-1">
                <button @click.prevent="toggleStarStatus(email)" :disabled="isApplying" class="p-2 text-gray-400 hover:text-yellow-500 dark:text-gray-500 dark:hover:text-yellow-400 rounded-lg hover:bg-yellow-50 dark:hover:bg-gray-700/50 transition-all duration-200" :class="{'text-yellow-500 dark:text-yellow-400': email.starred}" :title="email.starred ? 'Unstar' : 'Star'">
                  <svg v-if="email.starred" xmlns="http://www.w3.org/2000/svg" class="h-5 w-5" viewBox="0 0 20 20" fill="currentColor">
                    <path d="M9.049 2.927c.3-.921 1.603-.921 1.902 0l1.07 3.292a1 1 0 00.95.69h3.462c.969 0 1.371 1.24.588 1.81l-2.8 2.034a1 1 0 00-.364 1.118l1.07 3.292c.3.921-.755 1.688-1.54 1.118l-2.8-2.034a1 1 0 00-1.175 0l-2.8 2.034c-.784.57-1.838-.197-1.539-1.118l1.07-3.292a1 1 0 00-.364-1.118L2.98 8.72c-.783-.57-.38-1.81.588-1.81h3.461a1 1 0 00.951-.69l1.07-3.292z" />
                  </svg>
                  <svg v-else xmlns="http://www.w3.org/2000/svg" class="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M11.049 2.927c.3-.921 1.603-.921 1.902 0l1.519 4.674a1 1 0 00.95.69h4.915c.969 0 1.371 1.24.588 1.81l-3.976 2.888a1 1 0 00-.363 1.118l1.518 4.674c.3.922-.755 1.688-1.538 1.118l-3.976-2.888a1 1 0 00-1.176 0l-3.976 2.888c-.783.57-1.838-.197-1.538-1.118l1.518-4.674a1 1 0 00-.363-1.118l-3.976-2.888c-.783-.57-.38-1.81.588-1.81h4.914a1 1 0 00.951-.69l1.519-4.674z" />
                  </svg>
                </button>
                <button @click.prevent="toggleReadStatus(email)" :disabled="isApplying" class="p-2 text-gray-400 hover:text-indigo-600 dark:text-gray-500 dark:hover:text-indigo-400 rounded-lg hover:bg-indigo-50 dark:hover:bg-gray-700/50 transition-all duration-200" :title="email.read ? 'Mark as unread' : 'Mark as read'">
                  <svg v-if="email.read" xmlns="http://www.w3.org/2000/svg" class="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
                  </svg>
                  <svg v-else xmlns="http://www.w3.org/2000/svg" class="h-5 w-5" viewBox="0 0 20 20" fill="currentColor">
                    <path d="M2.003 5.884L10 9.882l7.997-3.998A2 2 0 0016 4H4a2 2 0 00-1.997 1.884z" />
                    <path d="M18 8.118l-8 4-8-4V14a2 2 0 002 2h12a2 2 0 002-2V8.118z" />
                  </svg>
                </button>
                <button @click.prevent="handleDelete(email.id)" :disabled="isApplying" class="p-2 text-gray-400 hover:text-red-600 dark:text-gray-500 dark:hover:text-red-400 rounded-lg hover:bg-red-50 dark:hover:bg-gray-700/50 transition-all duration-200" title="Delete">
                  <svg xmlns="http://www.w3.org/2000/svg" class="h-5 w-5" viewBox="0 0 20 20" fill="currentColor">
                    <path fill-rule="evenodd" d="M9 2a1 1 0 00-.894.553L7.382 4H4a1 1 0 000 2v10a2 2 0 002 2h8a2 2 0 002-2V6a1 1 0 100-2h-3.382l-.724-1.447A1 1 0 0011 2H9zM7 8a1 1 0 012 0v6a1 1 0 11-2 0V8zm4 0a1 1 0 012 0v6a1 1 0 11-2 0V8z" clip-rule="evenodd" />
                  </svg>
                </button>
              </div>
            </div>
          </div>
        </router-link>
      </li>
    </ul>
    <p v-else-if="isRefreshing" role="status" class="p-8 text-center">Loading messages…</p>
    <div v-else class="p-16 text-center">
      <div class="w-20 h-20 mx-auto mb-6 rounded-full bg-gradient-to-br from-gray-100 to-gray-200 dark:from-gray-700 dark:to-gray-800 flex items-center justify-center">
        <svg class="w-10 h-10 text-gray-400 dark:text-gray-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M20 13V6a2 2 0 00-2-2H6a2 2 0 00-2 2v7m16 0v5a2 2 0 01-2 2H6a2 2 0 01-2-2v-5m16 0h-2.586a1 1 0 00-.707.293l-2.414 2.414a1 1 0 01-.707.293h-3.172a1 1 0 01-.707-.293l-2.414-2.414A1 1 0 006.586 13H4" />
        </svg>
      </div>
      <h2 class="text-xl font-bold text-gray-900 dark:text-white mb-2">This folder is empty</h2>
      <p class="text-gray-600 dark:text-gray-400">No emails found in this folder.</p>
    </div>
  </div>
</template>

<script setup lang="ts">
import { storeToRefs } from "pinia";
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import { useRoute } from "vue-router";
import { useToast } from "@/composables/useToast";
import api from "@/services/api";
import { useEmailStore } from "@/stores/emails";
import { useFolderStore } from "@/stores/folders";
import type { Email } from "@/types";

const emailStore = useEmailStore();
const { emails, isRefreshing } = storeToRefs(emailStore);
const folderStore = useFolderStore();
const route = useRoute();
const toast = useToast();

const mailboxId = computed(() => route.params.mailboxId as string);
const folderId = computed(() => route.params.folder as string);
const folders = computed(() =>
	folderStore.mailboxId === mailboxId.value ? folderStore.folders : [],
);
const currentFolder = computed(() =>
	folders.value.find(
		(folder) => folder.id === folderId.value || folder.name === folderId.value,
	),
);
const folderName = computed(() => currentFolder.value?.name ?? folderId.value);
const moveToFolders = computed(() =>
	folders.value.filter(
		(folder) => folder.id !== (currentFolder.value?.id ?? folderId.value),
	),
);

const selectedIds = ref(new Set<string>());
const destination = ref("");
const isApplying = ref(false);
const allSelected = computed(
	() =>
		emails.value.length > 0 &&
		emails.value.every((email) => selectedIds.value.has(email.id)),
);
const actionsDisabled = computed(() => isApplying.value || isRefreshing.value);
let refreshInterval: ReturnType<typeof setInterval>;
let viewVersion = 0;
let mounted = false;

const handleRefresh = async (showError = true) => {
	const version = viewVersion;
	try {
		await emailStore.fetchEmails(mailboxId.value, { folder: folderId.value });
	} catch (error) {
		if (showError && version === viewVersion)
			toast.error("Could not refresh messages");
		console.error(error);
	}
};

watch(
	[mailboxId, folderId],
	() => {
		viewVersion++;
		selectedIds.value.clear();
		destination.value = "";
		emails.value = [];
		if (mailboxId.value && folderId.value) void handleRefresh();
	},
	{ immediate: true },
);

watch(emails, (messages) => {
	const visibleIds = new Set(messages.map((email) => email.id));
	for (const id of selectedIds.value) {
		if (!visibleIds.has(id)) selectedIds.value.delete(id);
	}
});

onMounted(() => {
	mounted = true;
	refreshInterval = setInterval(() => {
		if (!document.hidden && !actionsDisabled.value) void handleRefresh(false);
	}, 30000);
});

onUnmounted(() => {
	mounted = false;
	viewVersion++;
	clearInterval(refreshInterval);
});

const toggleSelection = (id: string) => {
	if (!selectedIds.value.delete(id)) selectedIds.value.add(id);
};

const toggleAll = () => {
	selectedIds.value = new Set(
		allSelected.value ? [] : emails.value.map((email) => email.id),
	);
};

type BulkAction = "read" | "archive" | "delete" | "move";

const applyBulk = async (action: BulkAction) => {
	const ids = [...selectedIds.value];
	if (actionsDisabled.value || ids.length === 0) return;

	const mailbox = mailboxId.value;
	const version = viewVersion;
	const source = currentFolder.value?.id ?? folderId.value;
	const target =
		action === "archive"
			? "archive"
			: action === "delete"
				? "trash"
				: destination.value;
	const permanentDelete = action === "delete" && source === "trash";

	if (
		action === "move" &&
		!moveToFolders.value.some((folder) => folder.id === target)
	)
		return;
	if (
		permanentDelete &&
		!confirm(`Permanently delete ${ids.length} selected messages?`)
	)
		return;

	const apply = (id: string) => {
		if (action === "read") return api.updateEmail(mailbox, id, { read: true });
		if (permanentDelete) return api.deleteEmail(mailbox, id);
		return api.moveEmail(mailbox, id, target);
	};

	isApplying.value = true;
	try {
		const succeeded = new Set<string>();
		for (let offset = 0; offset < ids.length; offset += 5) {
			const batch = ids.slice(offset, offset + 5);
			const results = await Promise.allSettled(batch.map(apply));
			batch.forEach((id, index) => {
				if (results[index]?.status === "fulfilled") succeeded.add(id);
			});
		}

		const failed = ids.length - succeeded.size;
		if (failed > 0)
			toast.error(
				`Updated ${succeeded.size} of ${ids.length} messages. ${failed} failed.`,
			);
		else
			toast.success(
				`Updated ${ids.length} ${ids.length === 1 ? "message" : "messages"}.`,
			);
		if (version === viewVersion) {
			for (const id of succeeded) selectedIds.value.delete(id);
			emails.value =
				action === "read"
					? emails.value.map((email) =>
							succeeded.has(email.id) ? { ...email, read: true } : email,
						)
					: emails.value.filter((email) => !succeeded.has(email.id));
			if (failed === 0) destination.value = "";
		}
		if (mounted && mailboxId.value === mailbox) await handleRefresh();
	} finally {
		isApplying.value = false;
	}
};

const toggleReadStatus = (email: Email) => {
	emailStore.updateEmail(mailboxId.value, email.id, { read: !email.read });
};

const toggleStarStatus = (email: Email) => {
	emailStore.updateEmail(mailboxId.value, email.id, {
		starred: !email.starred,
	});
};

const handleDelete = (emailId: string) => {
	if (confirm("Are you sure you want to delete this email?")) {
		emailStore.deleteEmail(mailboxId.value, emailId);
	}
};
</script>

<style scoped>
@reference "../assets/main.css";

.bulk-action {
  @apply rounded-md border border-gray-300 bg-white px-2.5 py-1.5 hover:bg-gray-50 disabled:opacity-50 dark:border-gray-600 dark:bg-gray-800 dark:hover:bg-gray-700;
}
</style>
