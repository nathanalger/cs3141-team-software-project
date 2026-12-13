import nodemailer from 'nodemailer';
import { net } from 'electron';
import { getDb } from './db';
import { ImapFlow } from 'imapflow';
import { simpleParser, type ParsedMail } from 'mailparser';
import type {
   AccountCredentials,
   DeleteEmailsRequest,
   EmailAddress,
   FetchEmailsRequest,
   MailConnectionResult,
   MailConnectionStatus,
   MailboxInfo,
   MailboxSyncRequest,
   MailboxSyncState,
   SendEmailRequest,
   SendEmailResult,
} from '../shared/email';
import type { EmailMessage, StoredEmail } from '../types/email';
import { AccountDao } from './dao/AccountDao';
import { EmailDao } from './dao/EmailDao';
import { EmailFolderDao, type EmailFolderRow } from './dao/EmailFolderDao';
import { readEml, removeAttachments, removeEml, removeFolderDir, writeAttachment, writeEml } from './email-filesystem';


const CONNECTION_TIMEOUT_MS = 10_000;

function errorMessage(error: unknown): string {
   if (error instanceof Error) return error.message;
   return 'An unknown connection error occurred';
}

function createImapClient(account: AccountCredentials): ImapFlow {
   const client = new ImapFlow({
      host: account.imapHost,
      port: account.imapPort,
      secure: account.imapSecurity === 'tls',
      doSTARTTLS: account.imapSecurity === 'starttls',
      auth: {
         user: account.imapUser ?? account.email,
         pass: account.imapPassword,
      },
      tls: { rejectUnauthorized: true },
      connectionTimeout: CONNECTION_TIMEOUT_MS,
      greetingTimeout: CONNECTION_TIMEOUT_MS,
      socketTimeout: CONNECTION_TIMEOUT_MS,
      logger: false,
   });
   client.on('error', (error) => {
      console.error('[mail] IMAP connection error:', error);
   });
   return client;
}

async function testImapConnection(account: AccountCredentials): Promise<MailConnectionStatus> {
   if (!account.imapPassword) {
      return {
         service: 'IMAP',
         accountEmail: account.email,
         success: false,
         message: 'No IMAP password is stored for this account.',
      };
   }

   let client: ImapFlow | undefined;
   let connected = false;

   try {
      client = createImapClient(account);
      await client.connect();
      connected = true;
      const mailboxes = await client.list();
      return {
         service: 'IMAP',
         accountEmail: account.email,
         success: true,
         message: `Connection and authentication succeeded (${mailboxes.length} mailbox${mailboxes.length === 1 ? '' : 'es'} found).`,
      };
   } catch (error) {
      return { service: 'IMAP', accountEmail: account.email, success: false, message: errorMessage(error) };
   } finally {
      if (client) {
         try {
            if (connected) {
               await client.logout();
            }
         } catch {
            // Logout errors do not change the result of the completed connection test.
         } finally {
            client.close();
         }
      }
   }
}

function toEmailAddresses(addresses: { name?: string; address?: string }[] | undefined): EmailAddress[] {
   return (addresses ?? [])
      .filter((item): item is { name?: string; address: string } => Boolean(item.address))
      .map(({ name, address }) => ({ address, ...(name ? { name } : {}) }));
}

function toEmailAddressesFromField(
   field: ParsedMail['from'] | ParsedMail['to'] | ParsedMail['cc'] | ParsedMail['bcc'] | ParsedMail['replyTo'],
): EmailAddress[] {
   const addressObjects = Array.isArray(field) ? field : field ? [field] : [];
   return addressObjects.flatMap(({ value }) => toEmailAddresses(value));
}

function toEmailMessage(parsed: Awaited<ReturnType<typeof simpleParser>>, uid: number): EmailMessage {
   const references = parsed.references
      ? Array.isArray(parsed.references)
         ? parsed.references
         : [parsed.references]
      : [];

   return {
      id: parsed.messageId || String(uid),
      ...(parsed.messageId ? { messageId: parsed.messageId } : {}),
      from: toEmailAddressesFromField(parsed.from),
      to: toEmailAddressesFromField(parsed.to),
      cc: toEmailAddressesFromField(parsed.cc),
      bcc: toEmailAddressesFromField(parsed.bcc),
      replyTo: toEmailAddressesFromField(parsed.replyTo),
      subject: parsed.subject ?? '',
      ...(parsed.text ? { text: parsed.text } : {}),
      ...(typeof parsed.html === 'string' ? { html: parsed.html } : {}),
      ...(parsed.date ? { date: parsed.date } : {}),
      ...(parsed.inReplyTo ? { inReplyTo: parsed.inReplyTo } : {}),
      references,
   };
}

export async function listMailboxes(accountID?: number): Promise<MailboxInfo[]> {
   const account = new AccountDao().getForMailOperations(accountID);
   try {
      if (!account.imapPassword) throw new Error(`No IMAP password is stored for ${account.email}.`);
      const client = createImapClient(account);
      let connected = false;
      try {
         await client.connect();
         connected = true;
         const mailboxes = await client.list();
         return mailboxes.map((mailbox) => ({
            path: mailbox.path,
            name: mailbox.name,
            delimiter: typeof mailbox.delimiter === 'string' ? mailbox.delimiter : '/',
            ...(mailbox.specialUse ? { specialUse: mailbox.specialUse } : {}),
            flags: [...mailbox.flags],
         }));
      } finally {
         try {
            if (connected) await client.logout();
         } finally {
            client.close();
         }
      }
   } catch (error) {
      const cached = new EmailFolderDao().listForAccount(account.accountID);
      if (cached.length === 0) throw error;
      console.warn(`[mail] Using cached mailbox list for ${account.email}:`, errorMessage(error));
      return cached.map((mailbox) => ({
         ...mailbox,
         flags: [],
      }));
   }
}

export async function getMailboxSyncState(request: MailboxSyncRequest): Promise<MailboxSyncState> {
   const account = new AccountDao().getForMailOperations(request.accountID);
   if (!account.imapPassword) throw new Error(`No IMAP password is stored for ${account.email}.`);

   const mailbox = request.mailbox.trim() || 'INBOX';
   const client = createImapClient(account);
   let connected = false;
   let lock: Awaited<ReturnType<ImapFlow['getMailboxLock']>> | undefined;
   try {
      await client.connect();
      connected = true;
      lock = await client.getMailboxLock(mailbox, { readOnly: true });
      const state = client.mailbox;
      if (!state) throw new Error(`The ${mailbox} mailbox could not be opened.`);

      return {
         uidValidity: Number(state.uidValidity),
         uidNext: state.uidNext,
         exists: state.exists,
         ...(state.highestModseq !== undefined ? { highestModseq: state.highestModseq.toString() } : {}),
      };
   } finally {
      try {
         lock?.release();
      } finally {
         try {
            if (connected) await client.logout();
         } finally {
            client.close();
         }
      }
   }
}

export async function fetchEmails(request: FetchEmailsRequest = {}): Promise<StoredEmail[]> {
   const account = new AccountDao().getForMailOperations(request.accountID);
   const mailbox = request.mailbox?.trim() || 'INBOX';
   const limit = request.limit ?? 50;
   if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
      throw new Error('The email limit must be a whole number between 1 and 200.');
   }
   const beforeUID = request.beforeUID;
   if (beforeUID !== undefined && (!Number.isInteger(beforeUID) || beforeUID < 1)) {
      throw new Error('beforeUID must be a positive whole number.');
   }

   // Sets up the Email folders and begins assigning UUIDs
   const folderDao = new EmailFolderDao();
   const emailDao = new EmailDao();
   let folder: EmailFolderRow;
   let uidValidity: number;

   const client = createImapClient(account);
   let connected = false;
   try {
      if (!account.imapPassword) throw new Error(`No IMAP password is stored for ${account.email}.`);
      await client.connect();
      connected = true;
      const lock = await client.getMailboxLock(mailbox, { readOnly: true });
      try {
         const state = client.mailbox;
         if (!state) throw new Error(`The ${mailbox} mailbox could not be opened.`);

         // folder row and UIDVALIDITY check for all of the emails
         folder = folderDao.getOrCreate(account.accountID, mailbox, state.delimiter || '/');
         uidValidity = Number(state.uidValidity);
         if (folder.uidValidity !== uidValidity) {
            if (folder.uidValidity !== null) await removeFolderDir(folder.pathOnDisk);
            folderDao.resetForUidValidity(folder.folderID, uidValidity);
         }

         // UID + flags for the whole folder, no bodies. Works on any IMAP server (no CONDSTORE/QRESYNC needed).
         const serverFlags = new Map<number, Set<string>>();
         if (state.exists > 0) {
            for (const item of await client.fetchAll('1:*', { uid: true, flags: true })) {
               serverFlags.set(item.uid, item.flags ?? new Set<string>());
            }
         }

         // only the newest page reconciles deletes/moves-out and flag changes
         if (!beforeUID) {
            const removedFiles = emailDao.syncFolderState(folder.folderID, serverFlags);
            await Promise.all(removedFiles.map((fileName) => removeEml(folder.pathOnDisk, fileName)));
         }

         // the `limit` newest UIDs below the cursor
         const uids = [...serverFlags.keys()]
            .filter((uid) => !beforeUID || uid < beforeUID)
            .sort((a, b) => a - b)
            .slice(-limit);

         if (uids.length) {
            // download only bodies that aren't saved yet
            const stored = emailDao.storedUids(folder.folderID, uids[0]);
            const missing = uids.filter((uid) => !stored.has(uid));

            if (missing.length) {
               const fetched = await client.fetchAll(
                  missing.join(','),
                  { uid: true, flags: true, size: true, source: true },
                  { uid: true },
               );

               // then use the filesystem fucntions to write the file, then the row
               for (const item of fetched) {
                  if (!item.source) continue;
                  const fileName = await writeEml(folder.pathOnDisk, item.uid, item.source);
                  const parsed = await simpleParser(item.source);
                  const attachments = await Promise.all(parsed.attachments.map(async (attachment, index) => ({
                     fileName: attachment.filename || `attachment-${index + 1}`,
                     contentType: attachment.contentType || 'application/octet-stream',
                     size: attachment.size,
                     ...(attachment.contentId ? { contentId: attachment.contentId } : {}),
                     pathOnDisk: await writeAttachment(
                        folder.pathOnDisk, item.uid, index, attachment.filename || `attachment-${index + 1}`, attachment.content,
                     ),
                  })));
                  emailDao.insert({
                     folderID: folder.folderID,
                     uid: item.uid,
                     fileName,
                     message: toEmailMessage(parsed, item.uid),
                     flags: item.flags ?? new Set<string>(),
                     ...(item.size !== undefined ? { size: item.size } : {}),
                     ...(parsed.text ? { snippet: parsed.text.slice(0, 200) } : {}),
                     hasAttach: parsed.attachments.length > 0,
                     attachments,
                  });
               }
            }
            if (!beforeUID) folderDao.markSynced(folder.folderID, uids[uids.length - 1]);
         }
      } finally {
         lock.release();
      }
   } catch (connectionError) {
      // Offline-first behavior: fall back to the last fully downloaded local copy.
      // A folder that has never been synchronized simply returns an empty page.
      console.warn(`[mail] Using cached ${mailbox} messages for ${account.email}:`, errorMessage(connectionError));
      folder = folderDao.getOrCreate(account.accountID, mailbox, '/');
      uidValidity = folder.uidValidity ?? 0;
   } finally {
      try {
         if (connected) await client.logout();
      } finally {
         client.close();
      }
   }

   // return the saved copies
   const rows = emailDao.listByFolder(folder.folderID, limit, beforeUID);

   // Recover attachment metadata for messages that were cached
   // before attachment extraction was implemented.
   for (const row of rows) {
      if (!row.hasAttach) continue;
      if (emailDao.listAttachments(row.emailID).length > 0) continue;

      const parsed = await simpleParser(await readEml(folder.pathOnDisk, row.fileName));
      if (parsed.attachments.length === 0) continue;

      const recoveredAttachments = await Promise.all(parsed.attachments.map(async (attachment, index) => {
         const fileName = attachment.filename || `attachment-${index + 1}`;
         return {
            fileName,
            contentType: attachment.contentType || 'application/octet-stream',
            size: attachment.size,
            ...(attachment.contentId ? { contentId: attachment.contentId } : {}),
            pathOnDisk: await writeAttachment(folder.pathOnDisk, row.uid, index, fileName, attachment.content),
         };
      }));
      emailDao.addAttachments(row.emailID, recoveredAttachments);
   }

   return Promise.all(rows.map(async (row): Promise<StoredEmail> => {
      const parsed = await simpleParser(await readEml(folder.pathOnDisk, row.fileName));
      const flags = new Set<string>();
      if (row.isRead) flags.add('\\Seen');
      if (row.isFlagged) flags.add('\\Flagged');
      if (row.isAnswered) flags.add('\\Answered');
      return {
         message: toEmailMessage(parsed, row.uid),
         mailbox,
         uid: row.uid,
         uidValidity,
         flags,
         attachments: emailDao.listAttachments(row.emailID),
         ...(row.size !== null ? { size: row.size } : {}),
      };
   }));
}

/** Synchronize every selectable mailbox for an account, downloading every message body
 * into the local EML cache and reconciling server deletions/flags. */
export async function syncAllMailboxes(accountID?: number): Promise<{ mailboxes: number; messages: number }> {
   const mailboxes = await listMailboxes(accountID);
   let messageCount = 0;
   for (const mailbox of mailboxes) {
      if (mailbox.flags.some((flag) => flag.toLowerCase() === '\\noselect')) continue;
      let beforeUID: number | undefined;
      while (true) {
         const page = await fetchEmails({ accountID, mailbox: mailbox.path, limit: 200, ...(beforeUID ? { beforeUID } : {}) });
         messageCount += page.length;
         if (page.length < 200) break;
         const lowestUID = Math.min(...page.map((email) => email.uid));
         if (!Number.isFinite(lowestUID) || lowestUID <= 1 || lowestUID === beforeUID) break;
         beforeUID = lowestUID;
      }
   }
   return { mailboxes: mailboxes.length, messages: messageCount };
}


/** Permanently deletes messages: flags them \Deleted and expunges them on the server,
 * then removes the local rows, EML files and attachments. */
export async function deleteEmails(request: DeleteEmailsRequest): Promise<void> {
   const mailbox = typeof request?.mailbox === 'string' ? request.mailbox.trim() : '';
   if (!mailbox) throw new Error('A mailbox is required.');
   if (!Array.isArray(request.uids) || request.uids.length === 0 ||
      !request.uids.every((uid) => Number.isInteger(uid) && uid > 0)) {
      throw new Error('At least one valid message UID is required.');
   }
   const uids = [...new Set(request.uids)];

   const account = new AccountDao().getForMailOperations(request.accountID);
   const client = createImapClient(account);
   let connected = false;
   let delimiter = '/';
   try {
      await client.connect();
      connected = true;
      const lock = await client.getMailboxLock(mailbox);
      try {
         delimiter = client.mailbox ? client.mailbox.delimiter || '/' : '/';
         const deleted = await client.messageDelete(uids, { uid: true });
         if (!deleted) throw new Error(`The messages could not be deleted from ${mailbox}.`);
      } finally {
         lock.release();
      }
   } finally {
      try {
         if (connected) await client.logout();
      } finally {
         client.close();
      }
   }

   const folder = new EmailFolderDao().getOrCreate(account.accountID, mailbox, delimiter);
   const removedFiles = new EmailDao().deleteByUids(folder.folderID, uids);
   await Promise.all([
      ...removedFiles.map((fileName) => removeEml(folder.pathOnDisk, fileName)),
      ...uids.map((uid) => removeAttachments(folder.pathOnDisk, uid)),
   ]);
}

function isTransientNetworkError(error: unknown): boolean {
   if (!error || typeof error !== 'object') return false;
   const code = 'code' in error ? String(error.code).toUpperCase() : '';
   return [
      'ECONNECTION', 'ETIMEDOUT', 'ESOCKET', 'EHOSTUNREACH', 'EHOSTDOWN',
      'ENETUNREACH', 'ENETDOWN', 'ECONNREFUSED', 'ECONNRESET', 'ECONNABORTED',
      'EAI_AGAIN', 'ENOTFOUND', 'EDNS', 'EPIPE',
   ].includes(code);
}

function enqueueEmail(request: SendEmailRequest): SendEmailResult {
   const accountID = request.accountID ?? new AccountDao().getForMailOperations().accountID;
   const result = getDb().prepare(
      'INSERT INTO OutgoingQueue (accountID, payload) VALUES (?, ?)',
   ).run(accountID, JSON.stringify({ ...request, accountID }));
   return { messageId: `queued-${Number(result.lastInsertRowid)}`, queued: true };
}

export function getQueuedEmailCount(): number {
   const row = getDb().prepare('SELECT COUNT(*) AS count FROM OutgoingQueue').get() as { count: number };
   return row.count;
}

/** Send queued messages in order when a connection is available. */
export async function flushQueuedEmails(): Promise<number> {
   if (!net.isOnline()) return getQueuedEmailCount();
   const db = getDb();
   const pending = db.prepare(
      'SELECT queueID, payload FROM OutgoingQueue ORDER BY queueID',
   ).all() as { queueID: number; payload: string }[];

   for (const item of pending) {
      try {
         const request = JSON.parse(item.payload) as SendEmailRequest;
         const account = new AccountDao().getForMailOperations(request.accountID);
         if (!account.smtpHost) throw new Error(`No SMTP server is configured for ${account.email}.`);
         if (account.smtpUser && !account.smtpPassword) {
            throw new Error(`No SMTP password is stored for ${account.email}.`);
         }
         const transporter = nodemailer.createTransport({
            host: account.smtpHost,
            port: account.smtpPort,
            secure: account.smtpSecurity === 'tls',
            requireTLS: account.smtpSecurity === 'starttls',
            ...(account.smtpUser ? { auth: { user: account.smtpUser, pass: account.smtpPassword ?? '' } } : {}),
            tls: { rejectUnauthorized: true },
            connectionTimeout: CONNECTION_TIMEOUT_MS,
            greetingTimeout: CONNECTION_TIMEOUT_MS,
            socketTimeout: CONNECTION_TIMEOUT_MS,
         });
         try {
            await transporter.sendMail({
               from: { name: account.displayName || `${account.fName} ${account.lName}`, address: account.email },
               to: request.to,
               ...(request.cc?.length ? { cc: request.cc } : {}),
               ...(request.bcc?.length ? { bcc: request.bcc } : {}),
               subject: request.subject,
               text: request.text,
               ...(request.html ? { html: request.html } : {}),
            });
         } finally {
            transporter.close();
         }
         db.prepare('DELETE FROM OutgoingQueue WHERE queueID = ?').run(item.queueID);
      } catch (error) {
         db.prepare('UPDATE OutgoingQueue SET lastError = ? WHERE queueID = ?')
            .run(errorMessage(error), item.queueID);
         // Preserve ordering and avoid repeatedly hammering a failing server.
         break;
      }
   }
   return getQueuedEmailCount();
}

export async function sendEmail(request: SendEmailRequest): Promise<SendEmailResult> {
   if (!request || !Array.isArray(request.to) || request.to.length === 0 ||
      (request.cc !== undefined && !Array.isArray(request.cc)) ||
      (request.bcc !== undefined && !Array.isArray(request.bcc))) {
      throw new Error('At least one valid recipient is required.');
   }
   [...request.to, ...(request.cc ?? []), ...(request.bcc ?? [])].forEach((recipient) => {
      if (!recipient || typeof recipient.address !== 'string' ||
         !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(recipient.address)) {
         throw new Error('A valid email address is required.');
      }
   });
   if (typeof request.subject !== 'string' || typeof request.text !== 'string') {
      throw new Error('A subject and plain-text message body are required.');
   }
   if (!request.text.trim() && !request.html?.trim()) {
      throw new Error('The email message cannot be empty.');
   }

   const account = new AccountDao().getForMailOperations(request.accountID);
   if (!account.smtpHost) throw new Error(`No SMTP server is configured for ${account.email}.`);
   if (account.smtpUser && !account.smtpPassword) {
      throw new Error(`No SMTP password is stored for ${account.email}.`);
   }

   if (!net.isOnline()) return enqueueEmail({ ...request, accountID: account.accountID });

   const transporter = nodemailer.createTransport({
      host: account.smtpHost,
      port: account.smtpPort,
      secure: account.smtpSecurity === 'tls',
      requireTLS: account.smtpSecurity === 'starttls',
      ...(account.smtpUser
         ? { auth: { user: account.smtpUser, pass: account.smtpPassword ?? '' } }
         : {}),
      tls: { rejectUnauthorized: true },
      connectionTimeout: CONNECTION_TIMEOUT_MS,
      greetingTimeout: CONNECTION_TIMEOUT_MS,
      socketTimeout: CONNECTION_TIMEOUT_MS,
   });

   const outgoingMessage = {
      from: {
         name: account.displayName || `${account.fName} ${account.lName}`,
         address: account.email,
      },
      to: request.to,
      ...(request.cc?.length ? { cc: request.cc } : {}),
      ...(request.bcc?.length ? { bcc: request.bcc } : {}),
      subject: request.subject,
      text: request.text,
      ...(request.html ? { html: request.html } : {}),
   };

   try {
      let result: Awaited<ReturnType<typeof transporter.sendMail>>;
      try {
         result = await transporter.sendMail(outgoingMessage);
      } catch (error) {
         if (isTransientNetworkError(error)) {
            return enqueueEmail({ ...request, accountID: account.accountID });
         }
         throw error;
      }
      // SMTP delivery and IMAP Sent-folder storage are separate operations. Save a
      // local copy on servers that expose a special-use Sent mailbox.
      try {
         const sentTransport = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: 'unix' });
         let rawMessage: Buffer | undefined;
         try {
            const rendered = await sentTransport.sendMail(outgoingMessage);
            rawMessage = Buffer.isBuffer(rendered.message) ? rendered.message : undefined;
         } finally {
            sentTransport.close();
         }
         if (rawMessage) {
            const imap = createImapClient(account);
            let connected = false;
            try {
               await imap.connect();
               connected = true;
               const boxes = await imap.list();
               const sentBox = boxes.find((box) => box.specialUse?.toLowerCase() === '\\sent')
                  ?? boxes.find((box) => /^(sent|sent mail|sent items)$/i.test(box.name));
               if (sentBox) await imap.append(sentBox.path, rawMessage, ['\\Seen']);
            } finally {
               try { if (connected) await imap.logout(); } finally { imap.close(); }
            }
         }
      } catch (archiveError) {
         console.warn('[mail] Message was sent, but its Sent-folder copy could not be archived:', archiveError);
      }
      return { messageId: result.messageId };
   } finally {
      transporter.close();
   }
}

async function testSmtpConnection(account: AccountCredentials): Promise<MailConnectionStatus> {
   if (!account.smtpHost) {
      return {
         service: 'SMTP',
         accountEmail: account.email,
         success: false,
         message: 'No SMTP server is configured for this account.',
      };
   }

   if (account.smtpUser && !account.smtpPassword) {
      return {
         service: 'SMTP',
         accountEmail: account.email,
         success: false,
         message: 'No SMTP password is stored for this account.',
      };
   }

   try {
      const transporter = nodemailer.createTransport({
         host: account.smtpHost,
         port: account.smtpPort,
         secure: account.smtpSecurity === 'tls',
         requireTLS: account.smtpSecurity === 'starttls',
         ...(account.smtpUser
            ? { auth: { user: account.smtpUser, pass: account.smtpPassword ?? '' } }
            : {}),
         tls: { rejectUnauthorized: true },
         connectionTimeout: CONNECTION_TIMEOUT_MS,
         greetingTimeout: CONNECTION_TIMEOUT_MS,
         socketTimeout: CONNECTION_TIMEOUT_MS,
      });

      try {
         await transporter.verify();
      } finally {
         transporter.close();
      }

      return {
         service: 'SMTP',
         accountEmail: account.email,
         success: true,
         message: account.smtpUser
            ? `Connection and authentication succeeded on port ${account.smtpPort}.`
            : `Connection succeeded on port ${account.smtpPort}.`,
      };
   } catch (error) {
      return { service: 'SMTP', accountEmail: account.email, success: false, message: errorMessage(error) };
   }
}

export async function testMailConnections(): Promise<MailConnectionResult> {
   const accounts = new AccountDao().getForConnectionTests();
   if (!accounts.length) {
      return {
         success: false,
         results: [{ service: 'IMAP', success: false, message: 'No accounts are stored yet.' }],
      };
   }

   const results = await Promise.all(
      accounts.flatMap((account) => [
         testImapConnection(account),
         ...(account.smtpHost ? [testSmtpConnection(account)] : []),
      ]),
   );
   return { success: results.every((result) => result.success), results };
}
