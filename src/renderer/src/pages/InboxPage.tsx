import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Box, Button, CircularProgress, Typography } from '@mui/joy';
import { useNavigate } from 'react-router-dom';
import EmailGrid from '../components/EmailGrid';
import EmailRenderer from '../components/EmailRenderer';
import type { StoredEmail } from '../../../types/email';
import type { Account, FetchEmailsRequest, MailboxInfo } from '../../../shared/email';
import { useSettings } from '../hooks/useSettings';
import Section from '../components/Section';
import { getSettingKey } from '../../../types/settings';
import PageWrapper from '../architecture/PageWrapper';

const INBOX_FALLBACK: MailboxInfo = {
   path: 'INBOX',
   name: 'Inbox',
   delimiter: '/',
   specialUse: '\\Inbox',
   flags: [],
};

const SPECIAL_FOLDER_LABELS: Record<string, string> = {
   '\\inbox': 'Inbox',
   '\\sent': 'Sent',
   '\\drafts': 'Drafts',
   '\\junk': 'Spam',
   '\\trash': 'Trash',
   '\\archive': 'Archive',
   '\\all': 'All Mail',
   '\\flagged': 'Starred',
};

function mailboxLabel(mailbox: MailboxInfo): string {
   const specialUse = mailbox.specialUse?.toLowerCase();
   if (specialUse && SPECIAL_FOLDER_LABELS[specialUse]) return SPECIAL_FOLDER_LABELS[specialUse];
   const name = mailbox.name || mailbox.path;
   if (/^(spam|junk)$/i.test(name)) return 'Spam';
   if (/^sent(mail)?$/i.test(name)) return 'Sent';
   if (/^trash|deleted items$/i.test(name)) return 'Trash';
   if (/^drafts?$/i.test(name)) return 'Drafts';
   return name;
}

function mailboxOrder(mailbox: MailboxInfo): number {
   const label = mailboxLabel(mailbox).toLowerCase();
   const order = ['inbox', 'starred', 'sent', 'drafts', 'spam', 'trash', 'archive', 'all mail'];
   const index = order.indexOf(label);
   return index < 0 ? order.length : index;
}

function normalizeEmails(emails: StoredEmail[]): StoredEmail[] {
   return emails.map((email) => ({
      ...email,
      message: {
         ...email.message,
         ...(email.message.date
            ? { date: email.message.date instanceof Date ? email.message.date : new Date(email.message.date) }
            : {}),
      },
      flags: new Set(email.flags),
      ...(email.internalDate
         ? { internalDate: email.internalDate instanceof Date ? email.internalDate : new Date(email.internalDate) }
         : {}),
   }));
}

type EmailPageCache = {
   pages: Array<StoredEmail[] | undefined>;
   pending: Map<number, Promise<void>>;
};

type EmailPageRequest = {
   accountID: number;
   mailbox: string;
   pageSize: number;
};

type RendererCache = {
   emailPages: Map<string, EmailPageCache>;
   mailboxes: Map<number, MailboxInfo[]>;
   mailboxRequests: Map<number, Promise<MailboxInfo[]>>;
};

const rendererCaches = new WeakMap<Window['desktop'], RendererCache>();

function getRendererCache(): RendererCache {
   let cache = rendererCaches.get(window.desktop);
   if (!cache) {
      cache = { emailPages: new Map(), mailboxes: new Map(), mailboxRequests: new Map() };
      rendererCaches.set(window.desktop, cache);
   }
   return cache;
}

function normalizeMailboxes(mailboxes: MailboxInfo[]): MailboxInfo[] {
   const withInbox = mailboxes.some((mailbox) => mailbox.path.toUpperCase() === 'INBOX')
      ? mailboxes
      : [INBOX_FALLBACK, ...mailboxes];
   const visibleMailboxes = withInbox
      .filter((mailbox) => !mailbox.flags.some((flag) => flag.toLowerCase() === '\\noselect'))
      .sort((left, right) => mailboxOrder(left) - mailboxOrder(right) || left.name.localeCompare(right.name));
   return visibleMailboxes.length ? visibleMailboxes : [INBOX_FALLBACK];
}

function loadMailboxes(accountID: number): Promise<MailboxInfo[]> {
   const cache = getRendererCache();
   const cachedMailboxes = cache.mailboxes.get(accountID);
   if (cachedMailboxes) return Promise.resolve(cachedMailboxes);

   const pendingRequest = cache.mailboxRequests.get(accountID);
   if (pendingRequest) return pendingRequest;

   const request = window.desktop
      .listMailboxes(accountID)
      .then((mailboxes) => {
         const normalized = normalizeMailboxes(mailboxes);
         cache.mailboxes.set(accountID, normalized);
         return normalized;
      })
      .finally(() => {
         cache.mailboxRequests.delete(accountID);
      });
   cache.mailboxRequests.set(accountID, request);
   return request;
}

async function ensureEmailPage(cache: EmailPageCache, pageIndex: number, request: EmailPageRequest): Promise<void> {
   if (cache.pages[pageIndex] !== undefined) return;
   const pending = cache.pending.get(pageIndex);
   if (pending) return pending;

   const load = (async () => {
      if (pageIndex > 0) await ensureEmailPage(cache, pageIndex - 1, request);
      if (cache.pages[pageIndex] !== undefined) return;

      const previousPage = cache.pages[pageIndex - 1];
      if (pageIndex > 0 && (!previousPage || previousPage.length < request.pageSize)) {
         cache.pages[pageIndex] = [];
         return;
      }

      const beforeUID = pageIndex > 0 ? previousPage?.[previousPage.length - 1]?.uid : undefined;
      const fetched = await window.desktop.fetchEmails({
         accountID: request.accountID,
         mailbox: request.mailbox,
         limit: request.pageSize,
         ...(beforeUID !== undefined ? { beforeUID } : {}),
      } satisfies FetchEmailsRequest);
      cache.pages[pageIndex] = normalizeEmails(fetched);
   })();
   cache.pending.set(pageIndex, load);
   try {
      await load;
   } finally {
      if (cache.pending.get(pageIndex) === load) cache.pending.delete(pageIndex);
   }
}

function pageHasNext(cache: EmailPageCache, pageIndex: number, pageSize: number): boolean {
   const nextPage = cache.pages[pageIndex + 1];
   return nextPage === undefined ? (cache.pages[pageIndex]?.length ?? 0) === pageSize : nextPage.length > 0;
}

function errorText(cause: unknown, fallback: string): string {
   return cause instanceof Error ? cause.message : fallback;
}

const InboxPage = () => {
   const [accounts, setAccounts] = useState<Account[]>([]);
   const [accountsLoading, setAccountsLoading] = useState(true);
   const [selectedAccountID, setSelectedAccountID] = useState<number>();
   const [mailboxes, setMailboxes] = useState<MailboxInfo[]>([INBOX_FALLBACK]);
   const [mailboxesLoading, setMailboxesLoading] = useState(false);
   const [selectedMailbox, setSelectedMailbox] = useState('INBOX');
   const [messages, setMessages] = useState<StoredEmail[]>([]);
   const [openedEmail, setOpenedEmail] = useState<StoredEmail | undefined>(undefined);
   const [pageSize, setPageSize] = useState(25);
   const [pageIndex, setPageIndex] = useState(0);
   const [hasNextPage, setHasNextPage] = useState(false);
   const [loading, setLoading] = useState(false);
   const [refreshVersion, setRefreshVersion] = useState(0);
   const [, setCacheVersion] = useState(0);
   const [error, setError] = useState<string>();
   const fetchRequestID = useRef(0);
   const displayedPageIndex = useRef(0);
   const { values } = useSettings();
   const navigate = useNavigate();

   useEffect(() => {
      let active = true;
      window.desktop
         .getAccounts()
         .then((loadedAccounts) => {
            if (!active) return;
            setAccounts(loadedAccounts);
            const initialAccount = loadedAccounts.find((account) => account.isDefault) ?? loadedAccounts[0];
            setSelectedAccountID(initialAccount?.accountID);
            if (initialAccount) {
               const cachedMailboxes = getRendererCache().mailboxes.get(initialAccount.accountID);
               setMailboxes(cachedMailboxes ?? [INBOX_FALLBACK]);
               setMailboxesLoading(!cachedMailboxes);
               setLoading(true);
            }
         })
         .catch((cause: unknown) => {
            if (active) setError(errorText(cause, 'Unable to load email accounts.'));
         })
         .finally(() => {
            if (active) setAccountsLoading(false);
         });
      return () => {
         active = false;
      };
   }, []);

   useEffect(() => {
      if (selectedAccountID === undefined) return;

      let active = true;
      void loadMailboxes(selectedAccountID)
         .then((loadedMailboxes) => {
            if (active) setMailboxes(loadedMailboxes);
         })
         .catch((cause: unknown) => {
            if (active) {
               setMailboxes([INBOX_FALLBACK]);
               setError(errorText(cause, 'Unable to load folders for this account.'));
            }
         })
         .finally(() => {
            if (active) setMailboxesLoading(false);
         });
      return () => {
         active = false;
      };
   }, [selectedAccountID]);

   const cacheKey = selectedAccountID === undefined ? undefined : `${selectedAccountID}:${selectedMailbox}:${pageSize}`;

   const loadInbox = useCallback(() => {
      if (cacheKey) getRendererCache().emailPages.delete(cacheKey);
      setPageIndex(0);
      displayedPageIndex.current = 0;
      setHasNextPage(false);
      setMessages([]);
      setError(undefined);
      setLoading(true);
      setRefreshVersion((version) => version + 1);
   }, [cacheKey]);

   useEffect(() => {
      if (accountsLoading) return;
      const requestID = ++fetchRequestID.current;
      if (selectedAccountID === undefined || cacheKey === undefined) return;

      let cache = getRendererCache().emailPages.get(cacheKey);
      if (!cache) {
         cache = { pages: [], pending: new Map() };
         getRendererCache().emailPages.set(cacheKey, cache);
      }
      const activeCache = cache;
      const request = { accountID: selectedAccountID, mailbox: selectedMailbox, pageSize };
      void ensureEmailPage(activeCache, 0, request)
         .then(() => {
            if (requestID !== fetchRequestID.current) return;
            setMessages(activeCache.pages[0] ?? []);
            setHasNextPage(pageHasNext(activeCache, 0, pageSize));
            setCacheVersion((version) => version + 1);
            void ensureEmailPage(activeCache, 2, request)
               .then(() => {
                  if (requestID === fetchRequestID.current) {
                     setCacheVersion((version) => version + 1);
                     if (displayedPageIndex.current === 0) {
                        setHasNextPage(pageHasNext(activeCache, 0, pageSize));
                     }
                  }
               })
               .catch((cause: unknown) => {
                  if (requestID === fetchRequestID.current) {
                     setError(errorText(cause, `Unable to prefetch messages from ${selectedMailbox}.`));
                  }
               });
         })
         .catch((cause: unknown) => {
            if (requestID === fetchRequestID.current) {
               setError(errorText(cause, `Unable to fetch messages from ${selectedMailbox}.`));
            }
         })
         .finally(() => {
            if (requestID === fetchRequestID.current) setLoading(false);
         });
      return () => {
         if (fetchRequestID.current === requestID) fetchRequestID.current += 1;
      };
   }, [accountsLoading, cacheKey, pageSize, refreshVersion, selectedAccountID, selectedMailbox]);

   const goToPage = async (targetPage: number) => {
      if (selectedAccountID === undefined || cacheKey === undefined || targetPage < 0) return;
      const requestID = fetchRequestID.current;
      let cache = getRendererCache().emailPages.get(cacheKey);
      if (!cache) {
         cache = { pages: [], pending: new Map() };
         getRendererCache().emailPages.set(cacheKey, cache);
      }
      setLoading(true);
      setError(undefined);
      try {
         await ensureEmailPage(cache, targetPage, {
            accountID: selectedAccountID,
            mailbox: selectedMailbox,
            pageSize,
         });
         if (requestID !== fetchRequestID.current) return;
         const page = cache.pages[targetPage] ?? [];
         setCacheVersion((version) => version + 1);
         if (page.length > 0) {
            displayedPageIndex.current = targetPage;
            setPageIndex(targetPage);
            setMessages(page);
            setHasNextPage(pageHasNext(cache, targetPage, pageSize));
            void ensureEmailPage(cache, targetPage + 2, {
               accountID: selectedAccountID,
               mailbox: selectedMailbox,
               pageSize,
            })
               .then(() => {
                  if (requestID === fetchRequestID.current) {
                     setCacheVersion((version) => version + 1);
                     if (displayedPageIndex.current === targetPage) {
                        setHasNextPage(pageHasNext(cache, targetPage, pageSize));
                     }
                  }
               })
               .catch((cause: unknown) => {
                  if (requestID === fetchRequestID.current) {
                     setError(errorText(cause, `Unable to prefetch messages from ${selectedMailbox}.`));
                  }
               });
         } else {
            setHasNextPage(false);
         }
      } catch (cause) {
         if (requestID === fetchRequestID.current) {
            setError(errorText(cause, `Unable to fetch messages from ${selectedMailbox}.`));
         }
      } finally {
         if (requestID === fetchRequestID.current) setLoading(false);
      }
   };

   const selectAccount = (accountID: number) => {
      setSelectedAccountID(accountID);
      setSelectedMailbox('INBOX');
      const cachedMailboxes = getRendererCache().mailboxes.get(accountID);
      setMailboxes(cachedMailboxes ?? [INBOX_FALLBACK]);
      setMailboxesLoading(!cachedMailboxes);
      setOpenedEmail(undefined);
      setMessages([]);
      setError(undefined);
      setPageIndex(0);
      displayedPageIndex.current = 0;
      setHasNextPage(false);
      setLoading(true);
   };

   const selectMailbox = (mailbox: string) => {
      setSelectedMailbox(mailbox);
      setOpenedEmail(undefined);
      setMessages([]);
      setError(undefined);
      setPageIndex(0);
      displayedPageIndex.current = 0;
      setHasNextPage(false);
      setLoading(true);
   };

   const showPreview = values[getSettingKey('inbox', 'message-list', 'show-preview')] !== false;
   const showReceivedDate = values[getSettingKey('inbox', 'message-list', 'show-received-date')] !== false;
   const selectedAccount = accounts.find((account) => account.accountID === selectedAccountID);
   const selectedMailboxInfo = mailboxes.find((mailbox) => mailbox.path === selectedMailbox);

   return (
      <PageWrapper>
         <Section>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 2, flexWrap: 'wrap' }}>
               <Typography level="h2" sx={{ flex: 1, minWidth: '120px' }}>
                  Mail
               </Typography>
               <Typography level="body-sm">Account</Typography>
               <select
                  aria-label="Select email account"
                  value={selectedAccountID ?? ''}
                  disabled={accountsLoading || accounts.length === 0}
                  onChange={(event) => selectAccount(Number(event.target.value))}
                  style={{
                     minWidth: 220,
                     maxWidth: '100%',
                     padding: '8px 10px',
                     borderRadius: 8,
                     border: '1px solid var(--joy-palette-neutral-outlinedBorder)',
                     background: 'var(--joy-palette-background-surface)',
                     color: 'var(--joy-palette-text-primary)',
                  }}
               >
                  {accounts.map((account) => (
                     <option key={account.accountID} value={account.accountID}>
                        {account.displayName || account.email} {account.isDefault ? '(Default)' : ''}
                     </option>
                  ))}
               </select>
               <Button
                  onClick={() => navigate('/inbox/compose', { state: { accountID: selectedAccountID } })}
                  disabled={!selectedAccount || !selectedAccount.smtpHost}
               >
                  Compose
               </Button>
               <Button variant="outlined" onClick={loadInbox} loading={loading} disabled={!selectedAccount}>
                  Refresh
               </Button>
            </Box>

            {accounts.length === 0 && !accountsLoading && (
               <Alert color="warning" sx={{ mb: 2 }}>
                  No email accounts are configured. Add an account in Settings before using the inbox.
               </Alert>
            )}
            {error && (
               <Alert color="danger" sx={{ mb: 2 }}>
                  {error}
               </Alert>
            )}

            <Box sx={{ display: 'flex', minHeight: 420, gap: 2, alignItems: 'stretch' }}>
               {!openedEmail && (
                  <Box
                     component="nav"
                     aria-label="Email folders"
                     sx={{
                        width: { xs: 112, sm: 160, md: 190 },
                        flexShrink: 0,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 0.5,
                        borderRight: '1px solid',
                        borderColor: 'divider',
                        pr: 1,
                     }}
                  >
                     <Typography level="title-sm" sx={{ px: 1, pb: 0.5 }}>
                        Folders
                     </Typography>
                     {mailboxesLoading && <CircularProgress size="sm" sx={{ alignSelf: 'center', my: 1 }} />}
                     {mailboxes.map((mailbox) => (
                        <Button
                           key={mailbox.path}
                           size="sm"
                           variant={selectedMailbox === mailbox.path ? 'soft' : 'plain'}
                           color={selectedMailbox === mailbox.path ? 'primary' : 'neutral'}
                           onClick={() => selectMailbox(mailbox.path)}
                           sx={{ justifyContent: 'flex-start', overflow: 'hidden', textOverflow: 'ellipsis' }}
                        >
                           {mailboxLabel(mailbox)}
                        </Button>
                     ))}
                  </Box>
               )}

               <Box sx={{ flex: 1, minWidth: 0 }}>
                  {(accountsLoading || loading) && messages.length === 0 ? (
                     <Box sx={{ display: 'flex', justifyContent: 'center', p: 4 }}>
                        <CircularProgress />
                     </Box>
                  ) : openedEmail ? (
                     <EmailRenderer email={openedEmail} onBack={() => setOpenedEmail(undefined)} />
                  ) : (
                     <>
                        <Box
                           sx={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: 1,
                              mb: 1,
                              flexWrap: 'wrap',
                           }}
                        >
                           <Typography level="title-md" sx={{ flex: 1 }}>
                              {selectedMailboxInfo ? mailboxLabel(selectedMailboxInfo) : selectedMailbox}
                           </Typography>
                           <Typography level="body-sm">Emails per page</Typography>
                           <select
                              aria-label="Emails per page"
                              value={pageSize}
                              onChange={(event) => {
                                 setPageSize(Number(event.target.value));
                                 setPageIndex(0);
                                 displayedPageIndex.current = 0;
                                 setHasNextPage(false);
                                 setMessages([]);
                                 setLoading(true);
                                 setError(undefined);
                              }}
                              style={{
                                 padding: '6px 8px',
                                 borderRadius: 8,
                                 border: '1px solid var(--joy-palette-neutral-outlinedBorder)',
                                 background: 'var(--joy-palette-background-surface)',
                                 color: 'var(--joy-palette-text-primary)',
                              }}
                           >
                              {[10, 25, 50, 100].map((size) => (
                                 <option key={size} value={size}>
                                    {size}
                                 </option>
                              ))}
                           </select>
                        </Box>
                        <EmailGrid
                           key={`${selectedAccountID ?? 'none'}:${selectedMailbox}`}
                           messages={messages}
                           onClick={setOpenedEmail}
                           showPreview={showPreview}
                           showReceivedDate={showReceivedDate}
                        />
                        <Box sx={{ display: 'flex', justifyContent: 'center', alignItems: 'center', gap: 1, mt: 2 }}>
                           <Button
                              size="sm"
                              variant="outlined"
                              disabled={pageIndex === 0 || loading}
                              onClick={() => void goToPage(pageIndex - 1)}
                           >
                              Previous
                           </Button>
                           <Typography level="body-sm">Page {pageIndex + 1}</Typography>
                           <Button
                              size="sm"
                              variant="outlined"
                              disabled={!hasNextPage || loading}
                              onClick={() => void goToPage(pageIndex + 1)}
                           >
                              Next
                           </Button>
                        </Box>
                     </>
                  )}
               </Box>
            </Box>
         </Section>
      </PageWrapper>
   );
};

export default InboxPage;
