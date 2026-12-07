import { Trash2 } from 'lucide-react';
import { useState } from 'react';
import { ActionLabel, Button } from './button';
import { Modal } from './modal';

export function ConfirmButton({
  label,
  title,
  body,
  onConfirm,
  disabled,
  iconOnly,
  compact,
}: {
  label: string;
  title: string;
  body: string;
  onConfirm: () => Promise<unknown> | void;
  disabled?: boolean;
  iconOnly?: boolean;
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        variant="danger"
        size={iconOnly ? 'icon' : 'md'}
        className={compact ? 'min-h-8 h-8 px-2.5 text-xs' : undefined}
        disabled={disabled}
        aria-label={iconOnly ? label : undefined}
        title={iconOnly ? label : undefined}
        onClick={() => setOpen(true)}
      >
        <Trash2 className="h-4 w-4 shrink-0" aria-hidden="true" />
        {iconOnly ? null : label}
      </Button>
      <Modal open={open} onOpenChange={setOpen} title={title}>
        <p className="text-sm">{body}</p>
        <div className="mt-4 flex flex-wrap gap-2">
          <Button
            variant="danger"
            onClick={() => {
              setOpen(false);
              void onConfirm();
            }}
          >
            <ActionLabel kind="confirm" />
          </Button>
          <Button variant="secondary" onClick={() => setOpen(false)}>
            <ActionLabel kind="cancel" />
          </Button>
        </div>
      </Modal>
    </>
  );
}
