
import type { EmailMessage } from '../../types/email';
import { BaseDao } from './BaseDao';

const ADDRESS_KINDS = ['from', 'to', 'cc', 'bcc', 'replyTo'] as const;

export type NewEmail = {
   folderID: number;
   uid: number;
   fileName: string;
   message: EmailMessage;
   flags: Set<string>;
   size?: number;
   snippet?: string;
   hasAttach: boolean;
   attachments?: {
      fileName: string;
      contentType: string;
      size: number;
      contentId?: string;
      pathOnDisk: string;
   }[];
};

export type EmailRow = {
   emailID: number;
   uid: number;
   fileName: string;
   size: number | null;
   isRead: number;
   isFlagged: number;
   isAnswered: number;
   hasAttach: number;
};

export type EmailAttachmentRow = {
   attachmentID: number;
   fileName: string;
   contentType: string;
   size: number;
   contentId: string | null;
};

export type EmailAttachmentLocation = {
   folderPath: string;
   attachmentPath: string;
   fileName: string;
   contentType: string;
   size: number;
};

export class EmailDao extends BaseDao {
   constructor() {
      super();
   }

   storedUids(folderID: number, fromUID: number): Set<number> {
      const rows = this.db
         .prepare(
            'SELECT uid FROM Emails WHERE folderID = ? AND uid >= ? AND fileName IS NOT NULL',
         )
         .all(folderID, fromUID) as {
            uid: number;
            fileName: string;
            isRead: number;
            isFlagged: number;
            isAnswered: number;
         }[];

      return new Set(rows.map((row) => row.uid));
   }

   insert(email: NewEmail): void {
      const { message } = email;

      this.transaction(() => {
         const result = this.db
            .prepare(`
               INSERT OR IGNORE INTO Emails (
                  folderID, uid, messageID, inReplyTo, subject, fromAddr,
                  toAddrs, sentAt, snippet, size, hasAttach, isRead,
                  isFlagged, isAnswered, fileName
               ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `)
            .run(
               email.folderID,
               email.uid,
               message.messageId ?? null,
               message.inReplyTo ?? null,
               message.subject,
               message.from[0]?.address ?? null,
               message.to.map((to) => to.address).join(', '),
               message.date?.toISOString() ?? null,
               email.snippet ?? null,
               email.size ?? null,
               email.hasAttach ? 1 : 0,
               email.flags.has('\\Seen') ? 1 : 0,
               email.flags.has('\\Flagged') ? 1 : 0,
               email.flags.has('\\Answered') ? 1 : 0,
               email.fileName,
            );

         if (result.changes === 0) return;

         const emailID = Number(result.lastInsertRowid);

         const insertAddress = this.db.prepare(
            `INSERT INTO EmailAddresses
               (emailID, kind, position, name, address)
             VALUES (?, ?, ?, ?, ?)`,
         );

         for (const kind of ADDRESS_KINDS) {
            message[kind].forEach((address, position) => {
               insertAddress.run(
                  emailID,
                  kind,
                  position,
                  address.name ?? null,
                  address.address,
               );
            });
         }

         const insertAttachment = this.db.prepare(
            `INSERT INTO EmailAttachments
               (emailID, fileName, contentType, size, contentId, pathOnDisk)
             VALUES (?, ?, ?, ?, ?, ?)`,
         );

         for (const attachment of email.attachments ?? []) {
            insertAttachment.run(
               emailID,
               attachment.fileName,
               attachment.contentType,
               attachment.size,
               attachment.contentId ?? null,
               attachment.pathOnDisk,
            );
         }
      });
   }

   /**
    * Retrieve attachment metadata for one email.
    * Filesystem paths are deliberately not returned to the renderer.
    */
   listAttachments(emailID: number): EmailAttachmentRow[] {
      return this.db
         .prepare(`
            SELECT attachmentID, fileName, contentType, size, contentId
            FROM EmailAttachments
            WHERE emailID = ?
            ORDER BY attachmentID
         `)
         .all(emailID) as EmailAttachmentRow[];
   }

   /**
    * Resolve an attachment ID to its stored folder and relative attachment path.
    * This method is intended for use by the Electron main process only.
    */
   getAttachmentLocation(
      attachmentID: number,
   ): EmailAttachmentLocation | undefined {
      return this.db
         .prepare(`
            SELECT
               f.pathOnDisk AS folderPath,
               a.pathOnDisk AS attachmentPath,
               a.fileName,
               a.contentType,
               a.size
            FROM EmailAttachments a
            INNER JOIN Emails e ON e.emailID = a.emailID
            INNER JOIN EmailFolders f ON f.folderID = e.folderID
            WHERE a.attachmentID = ?
         `)
         .get(attachmentID) as EmailAttachmentLocation | undefined;
   }

   /**
    * Add attachments to an email that was downloaded before attachment
    * extraction was implemented.
    */
   addAttachments(
      emailID: number,
      attachments: {
         fileName: string;
         contentType: string;
         size: number;
         contentId?: string;
         pathOnDisk: string;
      }[],
   ): void {
      if (attachments.length === 0) return;

      this.transaction(() => {
         const insertAttachment = this.db.prepare(`
            INSERT INTO EmailAttachments
               (emailID, fileName, contentType, size, contentId, pathOnDisk)
            VALUES (?, ?, ?, ?, ?, ?)
         `);

         for (const attachment of attachments) {
            insertAttachment.run(
               emailID,
               attachment.fileName,
               attachment.contentType,
               attachment.size,
               attachment.contentId ?? null,
               attachment.pathOnDisk,
            );
         }

         this.db
            .prepare('UPDATE Emails SET hasAttach = 1 WHERE emailID = ?')
            .run(emailID);
      });
   }

   // Reconciles local rows against the server's full UID -> flags map.
   // Returns the fileNames of deleted rows so the caller can remove them.
   syncFolderState(
      folderID: number,
      serverFlags: Map<number, Set<string>>,
   ): string[] {
      return this.transaction(() => {
         const local = this.db
            .prepare(`
               SELECT uid, fileName, isRead, isFlagged, isAnswered
               FROM Emails
               WHERE folderID = ?
            `)
            .all(folderID) as Omit<EmailRow, 'emailID' | 'size'>[];

         const remove = this.db.prepare(
            'DELETE FROM Emails WHERE folderID = ? AND uid = ?',
         );

         const update = this.db.prepare(`
            UPDATE Emails
            SET isRead = ?, isFlagged = ?, isAnswered = ?
            WHERE folderID = ? AND uid = ?
         `);

         const removedFiles: string[] = [];

         for (const row of local) {
            const flags = serverFlags.get(row.uid);

            if (!flags) {
               remove.run(folderID, row.uid);
               if (row.fileName) removedFiles.push(row.fileName);
               continue;
            }

            const isRead = flags.has('\\Seen') ? 1 : 0;
            const isFlagged = flags.has('\\Flagged') ? 1 : 0;
            const isAnswered = flags.has('\\Answered') ? 1 : 0;

            if (
               isRead !== row.isRead ||
               isFlagged !== row.isFlagged ||
               isAnswered !== row.isAnswered
            ) {
               update.run(
                  isRead,
                  isFlagged,
                  isAnswered,
                  folderID,
                  row.uid,
               );
            }
         }

         return removedFiles;
      });
   }

   /** Deletes the given UIDs from a folder and returns the fileNames of the removed rows. */
   deleteByUids(folderID: number, uids: number[]): string[] {
      return this.transaction(() => {
         const find = this.db.prepare('SELECT fileName FROM Emails WHERE folderID = ? AND uid = ?');
         const remove = this.db.prepare('DELETE FROM Emails WHERE folderID = ? AND uid = ?');
         const removedFiles: string[] = [];
         for (const uid of uids) {
            const row = find.get(folderID, uid) as { fileName: string | null } | undefined;
            if (!row) continue;
            remove.run(folderID, uid);
            if (row.fileName) removedFiles.push(row.fileName);
         }
         return removedFiles;
      });
   }

   listByFolder(
      folderID: number,
      limit: number,
      beforeUID?: number,
   ): EmailRow[] {
      return this.db
         .prepare(`
            SELECT
               emailID, uid, fileName, size,
               isRead, isFlagged, isAnswered, hasAttach
            FROM Emails
            WHERE folderID = ?
               AND fileName IS NOT NULL
               AND uid < ?
            ORDER BY uid DESC
            LIMIT ?
         `)
         .all(
            folderID,
            beforeUID ?? Number.MAX_SAFE_INTEGER,
            limit,
         ) as EmailRow[];
   }
}
