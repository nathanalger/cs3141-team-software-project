import { useEffect, useState } from 'react';
import {
   Box,
   Button,
   Divider,
   Typography,
   useColorScheme,
} from '@mui/joy';
import interRegular from '@fontsource/inter/files/inter-latin-400-normal.woff2?inline';
import type { StoredEmail } from '../../../types/email';
import { ArrowBack } from '@mui/icons-material';

const formatAddresses = (
   addresses: StoredEmail['message']['from'],
) =>
   addresses
      .map(({ name, address }) =>
         name ? `${name} <${address}>` : address,
      )
      .join(', ');

function formatFileSize(size: number): string {
   if (size < 1024) {
      return `${size} B`;
   }

   if (size < 1024 * 1024) {
      return `${(size / 1024).toFixed(1)} KB`;
   }

   return `${(size / (1024 * 1024)).toFixed(2)} MB`;
}

function normalizeContentId(contentId: string): string {
   let normalized = contentId
      .trim()
      .replace(/^cid:/i, '')
      .replace(/^<|>$/g, '');

   try {
      normalized = decodeURIComponent(normalized);
   } catch {
      // Keep the original value if it is not valid URL encoding.
   }

   return normalized.toLowerCase();
}

const EmailRenderer = ({
   email,
   onBack,
}: {
   email: StoredEmail;
   onBack: () => void;
}) => {
   const { message } = email;

   const { mode, systemMode } = useColorScheme();

   const colorScheme =
      mode === 'system' ? systemMode : mode;

   const [previewUrls, setPreviewUrls] = useState<
      Record<number, string>
   >({});

   const [attachmentError, setAttachmentError] =
      useState<string>();

   const [busyAttachmentID, setBusyAttachmentID] =
      useState<number>();

   const rootStyle = getComputedStyle(
      document.documentElement,
   );

   const backgroundColor =
      rootStyle
         .getPropertyValue('--joy-palette-background-surface')
         .trim() || '#ffffff';

   const textColor =
      rootStyle
         .getPropertyValue('--joy-palette-text-primary')
         .trim() || '#000000';

   const receivedDate =
      email.internalDate ?? message.date;

   const attachments = email.attachments ?? [];

   const [inlineHtml, setInlineHtml] = useState<{
      messageId: string;
      html: string;
   }>();

   useEffect(() => {
      let cancelled = false;

      const loadInlineImages = async () => {
         if (!message.html) {
            setInlineHtml(undefined);
            return;
         }

         const inlineAttachments = attachments.filter(
            (attachment) =>
               Boolean(attachment.contentId) &&
               attachment.contentType
                  .toLowerCase()
                  .startsWith('image/'),
         );

         console.log('[mail] Email HTML:', message.html);

         console.log('[mail] All attachments:', attachments);

         console.log('[mail] Inline image attachments:', inlineAttachments);

         if (inlineAttachments.length === 0) {
            setInlineHtml({
               messageId: message.id,
               html: message.html,
            });
            return;
         }

         const imageEntries = await Promise.all(
            inlineAttachments.map(async (attachment) => {
               try {
                  const dataUrl =
                     await window.desktop.getAttachmentPreview(
                        attachment.attachmentID,
                     );

                  return {
                     contentId: normalizeContentId(
                        attachment.contentId!,
                     ),
                     dataUrl,
                  };
               } catch (error) {
                  console.warn(
                     `[mail] Could not load inline image: ${attachment.fileName}`,
                     error,
                  );

                  return undefined;
               }
            }),
         );

         if (cancelled) return;

         const imageMap = new Map<string, string>();

         for (const entry of imageEntries) {
            if (entry) {
               imageMap.set(entry.contentId, entry.dataUrl);
            }
         }

         const updatedHtml = message.html.replace(
            /cid:([^"'()\s<>]+)/gi,
            (originalReference, contentId: string) => {
               const dataUrl = imageMap.get(
                  normalizeContentId(contentId),
               );

               return dataUrl ?? originalReference;
            },
         );

         console.log('[mail] Updated email HTML:', updatedHtml);

         setInlineHtml({
            messageId: message.id,
            html: updatedHtml,
         });
      };

      void loadInlineImages();

      return () => {
         cancelled = true;
      };
   }, [message.id, message.html, email.attachments]);

   const htmlBody =
      inlineHtml?.messageId === message.id
         ? inlineHtml.html
         : message.html;

   const htmlDocument = htmlBody
      ? `<!doctype html>
         <html>
         <head>
         <meta http-equiv="Content-Security-Policy"
            content="default-src 'none'; img-src data: https: http:; style-src 'unsafe-inline'; font-src data:"         <style>
            @font-face {
               font-family: Inter;
               src: url("${interRegular}") format("woff2");
               font-style: normal;
               font-weight: 400;
            }

            html, body {
               min-height: 100%;
            }

            body {
               background-color: ${backgroundColor};
               color: ${textColor};
               color-scheme: ${colorScheme ?? 'light'};
               font-family: Inter, sans-serif;
            }

            img {
               max-width: 100%;
               height: auto;
            }
         </style>
         </head>
         <body>${htmlBody}</body>
         </html>`
      : undefined;

   const previewAttachment = async (
      attachmentID: number,
   ) => {
      setAttachmentError(undefined);
      setBusyAttachmentID(attachmentID);

      try {
         const dataUrl =
            await window.desktop.getAttachmentPreview(
               attachmentID,
            );

         setPreviewUrls((previous) => ({
            ...previous,
            [attachmentID]: dataUrl,
         }));
      } catch (error) {
         setAttachmentError(
            error instanceof Error
               ? error.message
               : 'Unable to preview this attachment.',
         );
      } finally {
         setBusyAttachmentID(undefined);
      }
   };

   const openAttachment = async (
      attachmentID: number,
   ) => {
      setAttachmentError(undefined);
      setBusyAttachmentID(attachmentID);

      try {
         await window.desktop.openAttachment(
            attachmentID,
         );
      } catch (error) {
         setAttachmentError(
            error instanceof Error
               ? error.message
               : 'Unable to open this attachment.',
         );
      } finally {
         setBusyAttachmentID(undefined);
      }
   };

   const saveAttachment = async (
      attachmentID: number,
   ) => {
      setAttachmentError(undefined);
      setBusyAttachmentID(attachmentID);

      try {
         await window.desktop.saveAttachment(
            attachmentID,
         );
      } catch (error) {
         setAttachmentError(
            error instanceof Error
               ? error.message
               : 'Unable to save this attachment.',
         );
      } finally {
         setBusyAttachmentID(undefined);
      }
   };

   return (
      <Box
         sx={{
            display: 'flex',
            flexDirection: 'column',
            gap: 2,
            minWidth: 0,
         }}
      >
         <Button
            onClick={onBack}
            size="sm"
            sx={{ alignSelf: 'flex-start' }}
            variant="plain"
            startDecorator={<ArrowBack />}
         >
            Back to folder
         </Button>

         <Typography level="h2">
            {message.subject || '(No subject)'}
         </Typography>

         <Box
            sx={{
               display: 'flex',
               flexDirection: 'column',
               gap: 0.5,
            }}
         >
            <Typography>
               <strong>From:</strong>{' '}
               {formatAddresses(message.from)}
            </Typography>

            <Typography>
               <strong>To:</strong>{' '}
               {formatAddresses(message.to)}
            </Typography>

            {message.cc.length > 0 && (
               <Typography>
                  <strong>CC:</strong>{' '}
                  {formatAddresses(message.cc)}
               </Typography>
            )}

            {receivedDate && (
               <Typography>
                  <strong>Received:</strong>{' '}
                  {receivedDate.toLocaleString(undefined, {
                     dateStyle: 'medium',
                     timeStyle: 'short',
                  })}
               </Typography>
            )}
         </Box>

         <Divider />

         {/* Email attachments */}
         {attachments.length > 0 && (
            <Box
               sx={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 1.5,
               }}
            >
               <Typography level="title-md">
                  Attachments ({attachments.length})
               </Typography>

               {attachmentError && (
                  <Typography
                     color="danger"
                     level="body-sm"
                  >
                     {attachmentError}
                  </Typography>
               )}

               {attachments.map((attachment) => {
                  const isImage =
                     attachment.contentType
                        .toLowerCase()
                        .startsWith('image/');

                  const preview =
                     previewUrls[attachment.attachmentID];

                  const isBusy =
                     busyAttachmentID ===
                     attachment.attachmentID;

                  return (
                     <Box
                        key={attachment.attachmentID}
                        sx={{
                           display: 'flex',
                           flexDirection: 'column',
                           gap: 1,
                           p: 1.5,
                           border: '1px solid',
                           borderColor: 'divider',
                           borderRadius: 'sm',
                        }}
                     >
                        <Box
                           sx={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              flexWrap: 'wrap',
                              gap: 1,
                           }}
                        >
                           <Box sx={{ minWidth: 0 }}>
                              <Typography
                                 level="title-sm"
                                 sx={{
                                    overflowWrap: 'anywhere',
                                 }}
                              >
                                 {attachment.fileName}
                              </Typography>

                              <Typography
                                 level="body-xs"
                                 color="neutral"
                              >
                                 {attachment.contentType}
                                 {' · '}
                                 {formatFileSize(
                                    attachment.size,
                                 )}
                              </Typography>
                           </Box>

                           <Box
                              sx={{
                                 display: 'flex',
                                 gap: 0.75,
                                 flexWrap: 'wrap',
                              }}
                           >
                              {isImage && (
                                 <Button
                                    size="sm"
                                    variant="outlined"
                                    loading={isBusy}
                                    onClick={() =>
                                       void previewAttachment(
                                          attachment.attachmentID,
                                       )
                                    }
                                 >
                                    Preview
                                 </Button>
                              )}

                              <Button
                                 size="sm"
                                 variant="outlined"
                                 loading={isBusy}
                                 onClick={() =>
                                    void openAttachment(
                                       attachment.attachmentID,
                                    )
                                 }
                              >
                                 Open
                              </Button>

                              <Button
                                 size="sm"
                                 variant="solid"
                                 loading={isBusy}
                                 onClick={() =>
                                    void saveAttachment(
                                       attachment.attachmentID,
                                    )
                                 }
                              >
                                 Save
                              </Button>
                           </Box>
                        </Box>

                        {isImage && preview && (
                           <Box
                              component="img"
                              src={preview}
                              alt={attachment.fileName}
                              sx={{
                                 display: 'block',
                                 maxWidth: '100%',
                                 maxHeight: 500,
                                 objectFit: 'contain',
                                 alignSelf: 'flex-start',
                                 borderRadius: 'sm',
                              }}
                           />
                        )}
                     </Box>
                  );
               })}
            </Box>
         )}

         <Divider />

         {/* Email body */}
         {htmlDocument ? (
            <Box
               component="iframe"
               title={`Email body: ${
                  message.subject || 'No subject'
               }`}
               sandbox=""
               srcDoc={htmlDocument}
               sx={{
                  width: '100%',
                  minHeight: 400,
                  border: 'none',
               }}
            />
         ) : (
            <Typography
               sx={{
                  whiteSpace: 'pre-wrap',
                  overflowWrap: 'anywhere',
               }}
            >
               {message.text || 'This message has no body.'}
            </Typography>
         )}
      </Box>
   );
};

export default EmailRenderer;
