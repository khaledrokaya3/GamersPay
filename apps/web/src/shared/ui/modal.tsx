import * as Dialog from '@radix-ui/react-dialog';
import type { ReactNode } from 'react';

export function Modal({
  open,
  onOpenChange,
  title,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  children: ReactNode;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="modal-overlay fixed inset-0 z-40 bg-black/75 backdrop-blur-sm" />
        <Dialog.Content className="modal-sheet fixed inset-x-0 bottom-0 z-50 max-h-[90dvh] w-full min-w-0 overflow-y-auto rounded-t-3xl border border-slate-700/80 bg-[#0c1222]/95 p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] shadow-[0_0_50px_rgba(0,0,0,0.8)] backdrop-blur-xl focus:outline-none sm:inset-auto sm:left-1/2 sm:top-1/2 sm:w-full sm:max-w-md sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-3xl">
          <Dialog.Title className="mb-4 text-xl font-bold bg-gradient-to-r from-white to-slate-200 bg-clip-text text-transparent">
            {title}
          </Dialog.Title>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
