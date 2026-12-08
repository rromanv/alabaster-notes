<script setup lang="ts">
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { t } from '@/copy/en'
import { useAccountStore } from '@/stores/account'
import { useReadinessStore } from '@/stores/readiness'

const open = defineModel<boolean>('open', { required: true })
const account = useAccountStore()
const readiness = useReadinessStore()

function confirm(): void {
  if (!readiness.online || readiness.resuming) return
  open.value = false
  account.signOut()
}
</script>

<template>
  <AlertDialog v-model:open="open">
    <AlertDialogContent data-testid="sign-out-dialog">
      <AlertDialogHeader>
        <AlertDialogTitle>{{ t('account.signOut.title') }}</AlertDialogTitle>
        <AlertDialogDescription class="flex flex-col gap-2">
          <span>{{ t('account.signOut.body') }}</span>
          <span v-if="!readiness.online" data-testid="sign-out-offline-note">
            {{ t('account.signOut.offline') }}
          </span>
        </AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel>{{ t('action.cancel') }}</AlertDialogCancel>
        <AlertDialogAction
          :disabled="!readiness.online || readiness.resuming"
          data-testid="sign-out-confirm"
          @click="confirm"
        >
          {{ t('action.signOut') }}
        </AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
</template>
