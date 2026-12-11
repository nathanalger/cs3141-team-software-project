import { dialog, shell, type BrowserWindow } from 'electron';
import { copyFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { EmailDao, type EmailAttachmentLocation } from './dao/EmailDao';
import { readAttachment, resolveAttachmentPath } from './email-filesystem';

// Opening these hands the file to the OS to run, so they can only be saved.
const EXECUTABLE_EXTENSIONS = new Set([
   '.exe', '.msi', '.bat', '.cmd', '.com', '.scr', '.pif', '.ps1', '.vbs', '.vbe', '.js', '.jse',
   '.wsf', '.wsh', '.hta', '.lnk', '.reg', '.jar', '.app', '.sh', '.command', '.appimage', '.deb', '.rpm',
]);

function getLocation(attachmentID: number): EmailAttachmentLocation {
   if (!Number.isInteger(attachmentID) || attachmentID < 1) {
      throw new Error('A valid attachment ID is required.');
   }
   const location = new EmailDao().getAttachmentLocation(attachmentID);
   if (!location) throw new Error('The attachment could not be found.');
   return location;
}

/** Returns an image attachment as a data URL for previews and inline cid: images. */
export async function getAttachmentPreview(attachmentID: number): Promise<string> {
   const location = getLocation(attachmentID);
   const contentType = location.contentType.toLowerCase();
   if (!contentType.startsWith('image/')) throw new Error('Only image attachments can be previewed.');
   const content = await readAttachment(location.folderPath, location.attachmentPath);
   return `data:${contentType};base64,${content.toString('base64')}`;
}

/** Opens an attachment with the operating system's default app. */
export async function openAttachment(attachmentID: number): Promise<void> {
   const location = getLocation(attachmentID);
   if (EXECUTABLE_EXTENSIONS.has(extname(location.fileName).toLowerCase()) ||
      EXECUTABLE_EXTENSIONS.has(extname(location.attachmentPath).toLowerCase())) {
      throw new Error('This file type can run programs, so it can only be saved, not opened.');
   }
   const error = await shell.openPath(resolveAttachmentPath(location.folderPath, location.attachmentPath));
   if (error) throw new Error(error);
}

/** Asks where to save an attachment and copies it there. Resolves false if cancelled. */
export async function saveAttachment(win: BrowserWindow, attachmentID: number): Promise<boolean> {
   const location = getLocation(attachmentID);
   const { canceled, filePath } = await dialog.showSaveDialog(win, { defaultPath: location.fileName });
   if (canceled || !filePath) return false;
   await copyFile(resolveAttachmentPath(location.folderPath, location.attachmentPath), filePath);
   return true;
}
