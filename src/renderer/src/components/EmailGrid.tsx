import { Box, Button, Checkbox, IconButton, Typography } from '@mui/joy';
import DeleteOutlined from '@mui/icons-material/DeleteOutlined';
import { type StoredEmail } from '../../../types/email';
import type { SxProps } from '@mui/joy/styles/types';
import { useState } from 'react';

const truncateSx = {
   whiteSpace: 'nowrap',
   overflow: 'hidden',
   textOverflow: 'ellipsis',
   minWidth: 0,
} as SxProps;

const EmailGrid = ({
   messages = [],
   onClick,
   showPreview = true,
   showReceivedDate = true,
   onDelete,
}: {
   messages?: StoredEmail[];
   onClick?: (storedEmail: StoredEmail) => void;
   onDelete?: (emails: StoredEmail[]) => void;
   showPreview?: boolean;
   showReceivedDate?: boolean;
}) => {
   const [selection, setSelection] = useState<number[]>([]);
   // Messages that are no longer listed (for example after a delete) drop out of the selection.
   const selectedMessages = selection.filter((uid) => messages.some((email) => email.uid === uid));
   const activeSelect = selectedMessages.length > 0;

   const toggleSelectedMessage = (uid: number) => {
      setSelection(
         selectedMessages.includes(uid)
            ? selectedMessages.filter((selectedUid) => selectedUid !== uid)
            : [...selectedMessages, uid],
      );
   };

   return (
      <Box
         sx={{
            width: '100%',
            display: 'flex',
            flexDirection: 'column',
         }}
      >
         <Box
            sx={{
               width: '100%',
               pb: 2,
               minHeight: 32,
               display: 'flex',
               alignItems: 'center',
               gap: 1,
               borderBottom: (t) => `1px solid ${t.palette.divider}`,
            }}
         >
            <Typography level="body-sm" sx={{ flex: 1 }}>
               Displaying {messages.length} emails. {activeSelect && `${selectedMessages.length} message(s) selected.`}
            </Typography>
            {onDelete && activeSelect && (
               <Button
                  size="sm"
                  color="danger"
                  variant="soft"
                  startDecorator={<DeleteOutlined />}
                  onClick={() => onDelete(messages.filter((email) => selectedMessages.includes(email.uid)))}
               >
                  Delete selected
               </Button>
            )}
         </Box>

         {messages.map((email, idx) => (
            <Box key={email.uid}>
               <Box
                  sx={{
                     borderBottom: idx == messages.length - 1 ? 'none' : (t) => `1px solid ${t.palette.divider}`,
                     height: 45,
                     width: '100%',
                     display: 'flex',
                     flexDirection: 'row',
                     alignItems: 'center',
                     cursor: 'pointer',
                     px: 1,
                     '&:hover': {
                        bgcolor: (t) => t.palette.background.popup,
                     },
                     '&:hover .email-row-delete, & .email-row-delete:focus-visible': {
                        opacity: 1,
                     },
                  }}
               >
                  <Box
                     sx={{
                        display: 'flex',
                        alignItems: 'center',
                        width: 45,
                        opacity: activeSelect ? '100%' : '65%',
                     }}
                  >
                     <Checkbox
                        checked={selectedMessages.includes(email.uid)}
                        onChange={() => toggleSelectedMessage(email.uid)}
                        sx={{
                           border: 'none',
                           bgcolor: 'transparent',
                        }}
                     />
                  </Box>

                  <Box
                     sx={{
                        display: 'flex',
                        flex: 1,
                        minWidth: 0,
                        userSelect: 'none',
                        height: '100%',
                        alignContent: 'center',
                        flexDirection: 'row',
                        alignItems: 'center',
                     }}
                     onClick={() => {
                        if (activeSelect) toggleSelectedMessage(email.uid);
                        else {
                           onClick?.(email);
                        }
                     }}
                  >
                     <Typography fontWeight={600} sx={{ flex: 1, ...truncateSx, mr: 1 }}>
                        {email.message.subject}
                     </Typography>

                     {showPreview && (
                        <Typography sx={{ flex: 5, ...truncateSx }}>{email.message.text}</Typography>
                     )}

                     {showReceivedDate && (
                        <Typography fontWeight={600} textAlign={'right'} sx={{ ...truncateSx, mx: 1 }}>
                           {(email.internalDate ?? email.message.date)?.toLocaleString(undefined, {
                              dateStyle: 'medium',
                              timeStyle: 'short',
                           })}
                        </Typography>
                     )}
                  </Box>

                  {onDelete && (
                     <IconButton
                        className="email-row-delete"
                        size="sm"
                        color="danger"
                        variant="plain"
                        aria-label={`Delete ${email.message.subject || 'email'}`}
                        onClick={() => onDelete([email])}
                        sx={{ opacity: 0 }}
                     >
                        <DeleteOutlined />
                     </IconButton>
                  )}
               </Box>
            </Box>
         ))}
         {
            messages.length == 0 && (
               <Box
                  sx={{
                     px: 2,
                     pt: 5,
                     pb: 4,
                     textAlign: 'center',
                  }}
               >
                  <Typography>This folder is empty!</Typography>
               </Box>
            )
         }
      </Box>
   );
};

export default EmailGrid;
