import { app } from 'electron'
import { mkdirSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'


//Root folder for all emails folders, accounts, and emails
let mailRoot: string | undefined

export function getMailRoot() {
   if (!mailRoot) throw new Error('Mail store not initialized; call init() first')
   return mailRoot
}

function resolveInMailRoot(relativePath: string) {
   return join(getMailRoot(), relativePath)
}


export function init() {
   const root = join(app.getPath('userData'), 'mail')

   try {
      mkdirSync(root, { recursive: true })
   } catch (error) {
      console.error('[mail] Failed to create mail root:', root, error)
      throw error
   }

   mailRoot = root
}

export async function writeEml(folderPath: string, uid: number, source: Buffer){
   const dir = resolveInMailRoot(folderPath)
   await mkdir(dir, { recursive: true })
   const fileName = `${uid}.eml`
   const tempPath = join(dir, `${fileName}.${randomUUID()}.tmp`)
   await writeFile(tempPath, source)
   await rename(tempPath, join(dir, fileName))
   return fileName
}

export function readEml(folderPath: string, fileName: string) {
   return readFile(join(resolveInMailRoot(folderPath), fileName))
}

export async function removeEml(folderPath: string, fileName: string) {
   await rm(join(resolveInMailRoot(folderPath), fileName), { force: true })
}

export async function removeFolderDir(folderPath: string) {
   await rm(resolveInMailRoot(folderPath), { recursive: true, force: true })
}

// Attachment names come from the sender, so strip anything that could escape the folder
// or is invalid on Windows before using one as a file name.
function safeAttachmentName(fileName: string) {
   const cleaned = basename(fileName.replace(/\\/g, '/'))
      .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
      .replace(/^[.\s]+|[.\s]+$/g, '')
      .slice(0, 150)
   return cleaned || 'attachment'
}

/** Writes one attachment and returns its path relative to the folder's directory. */
export async function writeAttachment(folderPath: string, uid: number, index: number, fileName: string, content: Buffer) {
   const relativePath = `attachments/${uid}/${index}-${safeAttachmentName(fileName)}`
   const target = join(resolveInMailRoot(folderPath), relativePath)
   await mkdir(dirname(target), { recursive: true })
   const tempPath = `${target}.${randomUUID()}.tmp`
   await writeFile(tempPath, content)
   await rename(tempPath, target)
   return relativePath
}

/** Removes every attachment stored for one message UID. */
export async function removeAttachments(folderPath: string, uid: number) {
   await rm(join(resolveInMailRoot(folderPath), 'attachments', String(uid)), { recursive: true, force: true })
}

/** Absolute path of a stored attachment, refusing anything outside the mail root. */
export function resolveAttachmentPath(folderPath: string, attachmentPath: string) {
   const root = resolve(getMailRoot())
   const target = resolve(root, folderPath, attachmentPath)
   const fromRoot = relative(root, target)
   if (!fromRoot || fromRoot.startsWith('..') || isAbsolute(fromRoot)) {
      throw new Error('The attachment path is outside the mail store.')
   }
   return target
}

export function readAttachment(folderPath: string, attachmentPath: string) {
   return readFile(resolveAttachmentPath(folderPath, attachmentPath))
}
