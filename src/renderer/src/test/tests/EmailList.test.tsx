import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import { generateSampleEmails } from '../../../../types/email';
import type { Account, MailboxInfo } from '../../../../shared/email';
import InboxPage from '../../pages/InboxPage';
import ComposePage from '../../pages/ComposePage';

const accounts: Account[] = [
   {
      accountID: 1,
      fName: 'Test',
      lName: 'User',
      displayName: 'Primary account',
      email: 'primary@example.com',
      imapHost: 'imap.example.com',
      imapPort: 993,
      imapSecurity: 'tls',
      imapUser: 'primary@example.com',
      smtpHost: 'smtp.example.com',
      smtpPort: 587,
      smtpSecurity: 'starttls',
      smtpUser: 'primary@example.com',
      isDefault: true,
   },
   {
      accountID: 2,
      fName: 'Second',
      lName: 'User',
      email: 'second@example.com',
      imapHost: 'imap.example.net',
      imapPort: 993,
      imapSecurity: 'tls',
      imapUser: 'second@example.com',
      smtpHost: 'smtp.example.net',
      smtpPort: 587,
      smtpSecurity: 'starttls',
      smtpUser: 'second@example.com',
      isDefault: false,
   },
];

const mailboxes: MailboxInfo[] = [
   { path: 'INBOX', name: 'INBOX', delimiter: '/', specialUse: '\\Inbox', flags: [] },
   { path: 'Sent', name: 'Sent', delimiter: '/', specialUse: '\\Sent', flags: [] },
   { path: 'Spam', name: 'Spam', delimiter: '/', specialUse: '\\Junk', flags: [] },
   { path: 'Trash', name: 'Trash', delimiter: '/', specialUse: '\\Trash', flags: [] },
];

type DesktopMocks = Partial<
   Record<'getAccounts' | 'listMailboxes' | 'getMailboxSyncState' | 'fetchEmails' | 'sendEmail', ReturnType<typeof vi.fn>>
>;

function installDesktop(overrides: DesktopMocks = {}) {
   const desktop = {
      getAccounts: vi.fn().mockResolvedValue(accounts),
      listMailboxes: vi.fn().mockResolvedValue(mailboxes),
      getMailboxSyncState: vi.fn().mockResolvedValue({
         uidValidity: 123,
         uidNext: 76,
         exists: 75,
         highestModseq: '75',
      }),
      fetchEmails: vi.fn().mockResolvedValue([]),
      sendEmail: vi.fn().mockResolvedValue({ messageId: '<sent@example.com>' }),
      ...overrides,
   };
   Object.defineProperty(window, 'desktop', { configurable: true, value: desktop });
   return desktop;
}

function renderMailPages() {
   return render(
      <MemoryRouter initialEntries={['/inbox']}>
         <Routes>
            <Route path="/inbox" element={<InboxPage />} />
            <Route path="/inbox/compose" element={<ComposePage />} />
         </Routes>
      </MemoryRouter>,
   );
}

function InboxWithLeaveButton() {
   const navigate = useNavigate();
   return (
      <>
         <button onClick={() => navigate('/away')}>Leave inbox</button>
         <InboxPage />
      </>
   );
}

function ReturnToInboxButton() {
   const navigate = useNavigate();
   return <button onClick={() => navigate('/inbox')}>Return to inbox</button>;
}

function renderInboxWithNavigation() {
   return render(
      <MemoryRouter initialEntries={['/inbox']}>
         <Routes>
            <Route path="/inbox" element={<InboxWithLeaveButton />} />
            <Route path="/away" element={<ReturnToInboxButton />} />
         </Routes>
      </MemoryRouter>,
   );
}

describe('InboxPage', () => {
   afterEach(() => {
      cleanup();
      Reflect.deleteProperty(window, 'desktop');
   });

   it('renders messages loaded from the selected account and folder', async () => {
      const emails = generateSampleEmails(1);
      const desktop = installDesktop({ fetchEmails: vi.fn().mockResolvedValue(emails) });

      renderMailPages();

      expect(await screen.findByText(emails[0].message.subject)).toBeTruthy();
      expect(desktop.fetchEmails).toHaveBeenCalledWith({ accountID: 1, mailbox: 'INBOX', limit: 25 });
      expect(desktop.listMailboxes).toHaveBeenCalledWith(1);
   });

   it('switches accounts and fetches the selected account mailbox', async () => {
      const desktop = installDesktop();

      renderMailPages();
      await screen.findByRole('button', { name: 'Inbox' });

      fireEvent.change(screen.getByRole('combobox', { name: 'Select email account' }), {
         target: { value: '2' },
      });

      await waitFor(() => {
         expect(desktop.listMailboxes).toHaveBeenCalledWith(2);
         expect(desktop.fetchEmails).toHaveBeenCalledWith({ accountID: 2, mailbox: 'INBOX', limit: 25 });
      });
   });

   it('switches between server-provided folders', async () => {
      const desktop = installDesktop();

      renderMailPages();
      await screen.findByRole('button', { name: 'Spam' });
      fireEvent.click(screen.getByRole('button', { name: 'Sent' }));

      await waitFor(() => {
         expect(desktop.fetchEmails).toHaveBeenCalledWith({ accountID: 1, mailbox: 'Sent', limit: 25 });
      });
   });

   it('prefetches two following pages and reuses cached pages when navigating back', async () => {
      const emails = generateSampleEmails(75).reverse();
      const fetchEmails = vi.fn(
         async (request: { limit?: number; beforeUID?: number }) =>
            emails
               .filter((email) => request.beforeUID === undefined || email.uid < request.beforeUID)
               .slice(0, request.limit ?? 25),
      );
      const desktop = installDesktop({ fetchEmails });

      renderMailPages();

      await waitFor(() => expect(fetchEmails).toHaveBeenCalledTimes(3));
      expect(fetchEmails).toHaveBeenNthCalledWith(1, { accountID: 1, mailbox: 'INBOX', limit: 25 });
      expect(fetchEmails).toHaveBeenNthCalledWith(2, {
         accountID: 1,
         mailbox: 'INBOX',
         limit: 25,
         beforeUID: 51,
      });
      expect(fetchEmails).toHaveBeenNthCalledWith(3, {
         accountID: 1,
         mailbox: 'INBOX',
         limit: 25,
         beforeUID: 26,
      });

      fireEvent.click(screen.getByRole('button', { name: 'Next' }));
      expect(await screen.findByText('Page 2')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Next' }));
      expect(await screen.findByText('Page 3')).toBeTruthy();
      await waitFor(() => expect(fetchEmails).toHaveBeenCalledTimes(4));
      fireEvent.click(screen.getByRole('button', { name: 'Previous' }));
      expect(await screen.findByText('Page 2')).toBeTruthy();
      expect(desktop.fetchEmails).toHaveBeenCalledTimes(4);
   });

   it('lets the user change the page size', async () => {
      const desktop = installDesktop();

      renderMailPages();
      await waitFor(() => {
         expect(desktop.fetchEmails).toHaveBeenCalledWith({ accountID: 1, mailbox: 'INBOX', limit: 25 });
      });
      await screen.findByRole('combobox', { name: 'Emails per page' });
      fireEvent.change(screen.getByRole('combobox', { name: 'Emails per page' }), {
         target: { value: '50' },
      });

      await waitFor(() => {
         expect(desktop.fetchEmails).toHaveBeenCalledWith({ accountID: 1, mailbox: 'INBOX', limit: 50 });
      });
      expect((screen.getByRole('combobox', { name: 'Emails per page' }) as HTMLSelectElement).value).toBe('50');
   });

   it('keeps loaded pages in memory when the inbox route unmounts', async () => {
      const emails = generateSampleEmails(75).reverse();
      const fetchEmails = vi.fn(
         async (request: { limit?: number; beforeUID?: number }) =>
            emails
               .filter((email) => request.beforeUID === undefined || email.uid < request.beforeUID)
               .slice(0, request.limit ?? 25),
      );
      const desktop = installDesktop({ fetchEmails });

      renderInboxWithNavigation();
      await waitFor(() => expect(fetchEmails).toHaveBeenCalledTimes(3));

      fireEvent.click(screen.getByRole('button', { name: 'Leave inbox' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Return to inbox' }));

      expect(await screen.findByText('Page 1')).toBeTruthy();
      expect(desktop.fetchEmails).toHaveBeenCalledTimes(3);
      expect(desktop.listMailboxes).toHaveBeenCalledTimes(1);
   });

   it('refreshes cached pages when IMAP state changes after the freshness window', async () => {
      const emails = generateSampleEmails(75).reverse();
      const fetchEmails = vi.fn(
         async (request: { limit?: number; beforeUID?: number }) =>
            emails
               .filter((email) => request.beforeUID === undefined || email.uid < request.beforeUID)
               .slice(0, request.limit ?? 25),
      );
      const getMailboxSyncState = vi
         .fn()
         .mockResolvedValueOnce({ uidValidity: 123, uidNext: 76, exists: 75, highestModseq: '75' })
         .mockResolvedValueOnce({ uidValidity: 123, uidNext: 77, exists: 76, highestModseq: '76' });
      installDesktop({ fetchEmails, getMailboxSyncState });
      const now = Date.now();
      const mockedNow = vi.spyOn(Date, 'now').mockReturnValue(now);

      renderMailPages();
      await waitFor(() => expect(fetchEmails).toHaveBeenCalledTimes(3));

      mockedNow.mockReturnValue(now + 60_001);
      await act(async () => {
         window.dispatchEvent(new Event('focus'));
         await Promise.resolve();
      });

      await waitFor(() => expect(getMailboxSyncState).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(fetchEmails).toHaveBeenCalledTimes(6));
      expect(fetchEmails).toHaveBeenNthCalledWith(4, { accountID: 1, mailbox: 'INBOX', limit: 25 });
   });
});
