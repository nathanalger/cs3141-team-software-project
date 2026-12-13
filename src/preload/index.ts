import { contextBridge, ipcRenderer } from 'electron';
import type { SettingValue, SettingsValues } from '../types/settings';
import type {
   AccountInput,
   AccountUpdateInput,
   DeleteEmailsRequest,
   FetchEmailsRequest,
   MailboxInfo,
   MailboxSyncRequest,
   MailboxSyncState,
   SendEmailRequest,
   SendEmailResult,
} from '../shared/email';
import type { StoredEmail } from '../types/email';

contextBridge.exposeInMainWorld('desktop', {
   platform: process.platform,
   minimize: () => ipcRenderer.invoke('window:minimize'),
   toggleMaximize: () => ipcRenderer.invoke('window:toggle-maximize'),
   close: () => ipcRenderer.invoke('window:close'),
   isMaximized: () => ipcRenderer.invoke('window:is-maximized'),
   testMailConnections: () => ipcRenderer.invoke('mail:test-connections'),
   listMailboxes: (accountID?: number): Promise<MailboxInfo[]> =>
      ipcRenderer.invoke('mail:list-mailboxes', accountID),
   getMailboxSyncState: (request: MailboxSyncRequest): Promise<MailboxSyncState> =>
      ipcRenderer.invoke('mail:get-sync-state', request),
   fetchEmails: (request?: FetchEmailsRequest): Promise<StoredEmail[]> =>
      ipcRenderer.invoke('mail:fetch-emails', request ?? {}),
   deleteEmails: (request: DeleteEmailsRequest): Promise<void> =>
      ipcRenderer.invoke('mail:delete-emails', request),
   sendEmail: (request: SendEmailRequest): Promise<SendEmailResult> =>
      ipcRenderer.invoke('mail:send-email', request),
   getAttachmentPreview: (attachmentID: number): Promise<string> =>
      ipcRenderer.invoke('mail:get-attachment-preview', attachmentID),
   openAttachment: (attachmentID: number): Promise<void> =>
      ipcRenderer.invoke('mail:open-attachment', attachmentID),
   saveAttachment: (attachmentID: number): Promise<boolean> =>
      ipcRenderer.invoke('mail:save-attachment', attachmentID),
   getAccounts: () => ipcRenderer.invoke('accounts:list'),
   createAccount: (account: AccountInput) => ipcRenderer.invoke('accounts:create', account),
   updateAccount: (account: AccountUpdateInput) => ipcRenderer.invoke('accounts:update', account),
   deleteAccount: (accountID: number) => ipcRenderer.invoke('accounts:delete', accountID),
   getSettings: (): Promise<SettingsValues> => ipcRenderer.invoke('settings:get-all'),
   setSetting: (key: string, value: SettingValue): Promise<SettingsValues> =>
      ipcRenderer.invoke('settings:set', key, value),
   onMaximizeChange: (callback: (isMaximized: boolean) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, isMaximized: boolean) => callback(isMaximized);
      ipcRenderer.on('window:maximize-change', listener);

      return () => ipcRenderer.removeListener('window:maximize-change', listener);
   },
});
