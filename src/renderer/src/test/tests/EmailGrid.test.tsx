import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { generateSampleEmails } from '../../../../types/email';
import EmailGrid from '../../components/EmailGrid';

describe('EmailGrid', () => {
   afterEach(cleanup);

   it('renders each email and vertically centers its row content', () => {
      const messages = generateSampleEmails(3);
      render(<EmailGrid messages={messages} />);

      for (const email of messages) {
         const subject = screen.getByText(email.message.subject);
         const row = subject.closest('.MuiBox-root');

         expect(row).not.toBeNull();
         expect(window.getComputedStyle(row!).alignItems).toBe('center');
      }
   });

   it('shows no delete controls unless onDelete is given', () => {
      render(<EmailGrid messages={generateSampleEmails(2)} />);

      expect(screen.queryByRole('button', { name: /^Delete/ })).toBeNull();
   });

   it('deletes a single email from its row without opening it', () => {
      const messages = generateSampleEmails(2);
      const onClick = vi.fn();
      const onDelete = vi.fn();
      render(<EmailGrid messages={messages} onClick={onClick} onDelete={onDelete} />);

      fireEvent.click(screen.getByRole('button', { name: `Delete ${messages[1].message.subject}` }));

      expect(onDelete).toHaveBeenCalledWith([messages[1]]);
      expect(onClick).not.toHaveBeenCalled();
   });

   it('offers bulk delete for the selected emails only', () => {
      const messages = generateSampleEmails(3);
      const onDelete = vi.fn();
      render(<EmailGrid messages={messages} onDelete={onDelete} />);

      expect(screen.queryByRole('button', { name: 'Delete selected' })).toBeNull();
      const checkboxes = screen.getAllByRole('checkbox');
      fireEvent.click(checkboxes[0]);
      fireEvent.click(checkboxes[2]);
      fireEvent.click(screen.getByRole('button', { name: 'Delete selected' }));

      expect(onDelete).toHaveBeenCalledWith([messages[0], messages[2]]);
   });

   it('drops emails that are no longer listed from the selection', () => {
      const messages = generateSampleEmails(2);
      const { rerender } = render(<EmailGrid messages={messages} onDelete={vi.fn()} />);

      fireEvent.click(screen.getAllByRole('checkbox')[0]);
      expect(screen.getByText(/1 message\(s\) selected/)).toBeTruthy();

      rerender(<EmailGrid messages={messages.slice(1)} onDelete={vi.fn()} />);
      expect(screen.queryByText(/message\(s\) selected/)).toBeNull();
      expect(screen.queryByRole('button', { name: 'Delete selected' })).toBeNull();
   });
});
