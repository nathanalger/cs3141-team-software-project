export {};
import type { SettingValue, SettingsValues } from './settings';
import type {
   Account,
   AccountInput,
   AccountUpdateInput,
   FetchEmailsRequest,
   MailboxInfo,
   MailboxSyncRequest,
   MailboxSyncState,
   MailConnectionResult,
   SendEmailRequest,
   SendEmailResult,
} from '../shared/email';
import type { StoredEmail } from './email';

declare global {
   interface Window {
      desktop: {
         platform: NodeJS.Platform;
         minimize: () => Promise<void>;
         toggleMaximize: () => Promise<boolean>;
         close: () => Promise<void>;
         isMaximized: () => Promise<boolean>;
         getSettings: () => Promise<SettingsValues>;
         setSetting: (key: string, value: SettingValue) => Promise<SettingsValues>;
         testMailConnections: () => Promise<MailConnectionResult>;
         listMailboxes: (accountID?: number) => Promise<MailboxInfo[]>;
         getMailboxSyncState: (request: MailboxSyncRequest) => Promise<MailboxSyncState>;
         fetchEmails: (request?: FetchEmailsRequest) => Promise<StoredEmail[]>;
         sendEmail: (request: SendEmailRequest) => Promise<SendEmailResult>;
         getAttachmentPreview: (attachmentID: number) => Promise<string>;
         openAttachment: (attachmentID: number) => Promise<void>;
         saveAttachment: (attachmentID: number) => Promise<boolean>;
         getAccounts: () => Promise<Account[]>;
         createAccount: (account: AccountInput) => Promise<Account>;
         updateAccount: (account: AccountUpdateInput) => Promise<Account>;
         deleteAccount: (accountID: number) => Promise<void>;
         onMaximizeChange: (callback: (isMaximized: boolean) => void) => () => void;
      };
   }
}
