import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const electron = vi.hoisted(() => ({ getPath: vi.fn<() => string>() }))
vi.mock('electron', () => ({ app: { getPath: electron.getPath } }))

describe('email filesystem', () => {
   let userDataPath: string
   let filesystem: typeof import('../email-filesystem')

   beforeEach(async () => {
      userDataPath = await mkdtemp(join(tmpdir(), 'mail-filesystem-test-'))
      electron.getPath.mockReturnValue(userDataPath)
      vi.resetModules()
      filesystem = await import('../email-filesystem')
   })

   afterEach(async () => {
      await rm(userDataPath, { recursive: true, force: true })
   })

   it('requires initialization before resolving the mail root', async () => {
      expect(() => filesystem.getMailRoot()).toThrow('Mail store not initialized; call init() first')
   })

   it('initializes the mail root and writes/reads raw email bytes', async () => {
      filesystem.init()

      expect(filesystem.getMailRoot()).toBe(join(userDataPath, 'mail'))

      const source = Buffer.from('From: sender@example.com\r\n\r\nHello')
      const fileName = await filesystem.writeEml('1/2', 17, source)

      expect(fileName).toBe('17.eml')
      expect(await readFile(join(userDataPath, 'mail', '1', '2', fileName))).toEqual(source)
      await expect(filesystem.readEml('1/2', fileName)).resolves.toEqual(source)
   })

   it('replaces an existing UID atomically and removes individual and folder data idempotently', async () => {
      filesystem.init()
      const folder = '1/2'
      const first = Buffer.from('old message')
      const replacement = Buffer.from('updated message')

      await filesystem.writeEml(folder, 8, first)
      await filesystem.writeEml(folder, 8, replacement)
      expect(await filesystem.readEml(folder, '8.eml')).toEqual(replacement)

      await filesystem.removeEml(folder, '8.eml')
      await filesystem.removeEml(folder, '8.eml')
      await expect(filesystem.readEml(folder, '8.eml')).rejects.toMatchObject({ code: 'ENOENT' })

      await filesystem.writeEml(folder, 9, first)
      await filesystem.removeFolderDir(folder)
      await filesystem.removeFolderDir(folder)
      await expect(stat(join(userDataPath, 'mail', '1', '2'))).rejects.toMatchObject({ code: 'ENOENT' })
   })

   it('writes attachments under the folder with sender-supplied names made safe', async () => {
      filesystem.init()
      const content = Buffer.from('attachment bytes')

      const path = await filesystem.writeAttachment('1/2', 5, 0, '..\\..\\evil:name?.txt', content)

      expect(path).toBe('attachments/5/0-evil_name_.txt')
      expect(await readFile(join(userDataPath, 'mail', '1', '2', 'attachments', '5', '0-evil_name_.txt'))).toEqual(content)
      await expect(filesystem.readAttachment('1/2', path)).resolves.toEqual(content)
      expect(await filesystem.writeAttachment('1/2', 5, 1, '...', content)).toBe('attachments/5/1-attachment')
   })

   it('removes all attachments for one UID and ignores UIDs without any', async () => {
      filesystem.init()
      await filesystem.writeAttachment('1/2', 5, 0, 'a.txt', Buffer.from('a'))
      await filesystem.writeAttachment('1/2', 6, 0, 'b.txt', Buffer.from('b'))

      await filesystem.removeAttachments('1/2', 5)
      await filesystem.removeAttachments('1/2', 99)

      await expect(stat(join(userDataPath, 'mail', '1', '2', 'attachments', '5'))).rejects.toMatchObject({ code: 'ENOENT' })
      await expect(filesystem.readAttachment('1/2', 'attachments/6/0-b.txt')).resolves.toEqual(Buffer.from('b'))
   })

   it('refuses attachment paths that resolve outside the mail root', () => {
      filesystem.init()

      expect(() => filesystem.resolveAttachmentPath('1/2', '../../../outside.txt')).toThrow('outside the mail store')
      expect(filesystem.resolveAttachmentPath('1/2', 'attachments/5/0-a.txt'))
         .toBe(join(userDataPath, 'mail', '1', '2', 'attachments', '5', '0-a.txt'))
   })
})
